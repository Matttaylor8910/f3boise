import {gzipSync} from "zlib";
import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {TIME_ZONE} from "./events-slack";

/**
 * A daily copy of what the site reads from the stats server, kept in
 * Firestore so the site still has numbers when that server is down.
 *
 * Each dataset is stored whole, gzipped, in a few large docs rather than one
 * doc per beatdown: a visitor falling back reads a handful of docs instead
 * of ten thousand, and edits to old backblasts are picked up, which a
 * "new since last sync" copy would miss because the server has no such
 * filter.
 */

const API = "https://f3-scraper-rs.fly.dev";
export const SNAPSHOT_COLLECTION = "apiSnapshots";
/** Firestore caps a doc at 1 MiB; leave room for the field overhead. */
const CHUNK_BYTES = 900 * 1024;
/** A copy this much smaller than the last one is treated as a bad read. */
const MIN_KEEP_RATIO = 0.5;

interface Dataset {
  id: string;
  path: string;
  transform?: (data: unknown) => unknown;
}

/**
 * The roster without emails, for the copy anyone can read.
 * @param {unknown} data The roster as the server returns it
 * @return {unknown} The same roster with each email removed
 */
function withoutEmails(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  return data.map((pax) => {
    const copy = {...pax};
    delete copy.email;
    return copy;
  });
}

const DATASETS: Dataset[] = [
  {id: "backblasts", path: "/back_blasts/all"},
  {id: "doubleDowns", path: "/double_downs/all"},
  {id: "pax", path: "/pax/all", transform: withoutEmails},
  {id: "paxRoster", path: "/pax/all"},
  {id: "paxTree", path: "/pax/tree"},
  {id: "workouts", path: "/region/workouts"},
];

/**
 * How many records a dataset holds, whether it's a list or a keyed object.
 * @param {unknown} data The parsed dataset
 * @return {number} The record count, or -1 when it's neither
 */
function countOf(data: unknown): number {
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === "object") return Object.keys(data).length;
  return -1;
}

/**
 * Copy one dataset from the server into Firestore, replacing the last copy.
 * Leaves the last copy alone when the server's answer looks wrong.
 * @param {Dataset} dataset Which dataset to copy
 * @return {Promise<string>} What happened, for the log
 */
async function syncDataset(dataset: Dataset): Promise<string> {
  const response = await fetch(API + dataset.path);
  if (!response.ok) {
    throw new Error(`${dataset.path} answered ${response.status}`);
  }
  const raw: unknown = await response.json();
  const data = dataset.transform ? dataset.transform(raw) : raw;
  const count = countOf(data);
  if (count <= 0) throw new Error(`${dataset.path} came back empty`);

  const db = admin.firestore();
  const metaRef = db.collection(SNAPSHOT_COLLECTION).doc(dataset.id);
  const previous = (await metaRef.get()).data();
  const previousCount: number = previous?.["count"] ?? 0;
  if (count < previousCount * MIN_KEEP_RATIO) {
    throw new Error(
      `${dataset.path} shrank from ${previousCount} to ${count}; kept old`);
  }

  const zipped = gzipSync(Buffer.from(JSON.stringify(data)));
  const chunks = Math.ceil(zipped.length / CHUNK_BYTES);
  const previousChunks: number = previous?.["chunks"] ?? 0;

  const batch = db.batch();
  for (let i = 0; i < chunks; i++) {
    batch.set(metaRef.collection("chunks").doc(String(i)), {
      data: zipped.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES),
    });
  }
  for (let i = chunks; i < previousChunks; i++) {
    batch.delete(metaRef.collection("chunks").doc(String(i)));
  }
  batch.set(metaRef, {
    syncedAt: admin.firestore.FieldValue.serverTimestamp(),
    chunks,
    bytes: zipped.length,
    count,
  });
  await batch.commit();
  return `${dataset.id}: ${count} records, ${zipped.length} bytes`;
}

/**
 * Copy every dataset. One failing doesn't stop the others.
 * @return {Promise<void>}
 */
async function syncAll(): Promise<void> {
  const results = await Promise.allSettled(DATASETS.map(syncDataset));
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      console.log("apiSnapshot", result.value);
    } else {
      console.error("apiSnapshot", DATASETS[i].id, "failed:", result.reason);
    }
  });
  if (results.every((result) => result.status === "rejected")) {
    throw new Error("No dataset could be copied");
  }
}

/** Every day at noon Boise time, after the morning's backblasts are in. */
export const syncApiSnapshot = functionsV1
  .runWith({timeoutSeconds: 300, memory: "512MB"})
  .pubsub.schedule("every day 12:00")
  .timeZone(TIME_ZONE)
  .onRun(async () => {
    await syncAll();
  });
