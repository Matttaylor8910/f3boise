import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {BOOTSTRAP_ADMIN, fail, rolesOf} from "./invites";
import {
  NATION_SECRET, SYNC_COLLECTION, runNationSyncOne,
} from "./nation-sync";

/**
 * An admin corrects a backblast: who led, who was there, and the day.
 *
 * The change is saved to the stats server first, which is what f3boise.com
 * reads, then pushed to the backblast's F3 Nation event.
 *
 * The stats server has two ways in. Its update-by-id route (PUT
 * /back_blasts/single/{id}) can move a backblast to another day and needs
 * the server's own key, kept in the STINGER_BOISE_KEY secret:
 *
 *   firebase functions:secrets:set STINGER_BOISE_KEY --project f3-boise
 *
 * Without the key only the men can change, through the older route that
 * replaces the backblast for an AO, day and type with what it is sent, and
 * posts to Slack only when it finds none to replace. So that path refuses
 * anything it can't be sure names exactly one existing backblast.
 *
 * Every edit is kept in the backblastEdits collection, before and after.
 */

const STINGER = "https://f3-scraper-rs.fly.dev";
export const STINGER_SECRET = "STINGER_BOISE_KEY";
/** What the secret holds until the real key is set. */
const NO_KEY = "unset";
/** The first day a backblast could be from. */
const EARLIEST = "2021-01-01";
const EDITS_COLLECTION = "backblastEdits";
const MAX_NAME = 40;
const MAX_PAX = 400;

/** The stats server's AO names, and the channel name it parses each from. */
export const STINGER_AO: Record<string, string> = {
  Backyard: "backyard", Bellagio: "bellagio", BlackCanyon: "black-canyon",
  BlackDiamond: "black-diamond", BlackOps: "black-ops", Bleach: "bleach",
  CamelsBack: "camels-back", Coop: "coop", DarkStride: "dark-stride",
  DuckHunt: "duck-hunt", EmmettGemIsland: "otb-emmett-gem-island",
  FirstF: "1st-f", Gem: "gem", GooseDynasty: "goose-dynasty",
  Interceptor: "interceptor", IronMountain: "iron-mountain",
  Liberty: "liberty", OldGlory: "old-glory",
  OtbGordonHarrisPark: "otb-gordon-harris-park",
  OtbLibertyPark: "otb-liberty-park",
  OtbRuckershipCanyon: "otb-ruckership-canyon", Rafo: "rafo", Rebel: "rebel",
  Rise: "rise", RuckershipEast: "ruckership-east",
  RuckershipWest: "ruckership-west", Sentinels: "sentinels",
  SundayRuck: "sunday-ruck", TheEdge: "the-edge", Tower: "tower",
  WarHorse: "warhorse",
};

export interface EditRequest {
  id?: string;
  qs?: string[];
  pax?: string[];
  /** YYYY-MM-DD, when the day is being corrected too. */
  date?: string;
}

interface StoredBackblast {
  id: string;
  ao: string;
  bb_type: string;
  date: string;
  qs: string[];
  pax: string[];
  fngs?: string[];
  title?: string | null;
  moleskine?: string | null;
}

export interface EditResult {
  qs: string[];
  pax: string[];
  date: string;
  /** saved, created, unchanged, skipped or failed. */
  nation: string;
  /** Why Nation was skipped or failed, when it was. */
  nationNote: string;
  /** Names Nation has no account for, left off its attendance. */
  unmatched: string[];
}

/**
 * Read JSON from the stats server.
 * @param {string} path The path, starting with a slash
 * @return {Promise<unknown>} The parsed answer
 */
async function stinger(path: string): Promise<unknown> {
  const response = await fetch(STINGER + path);
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
}

/**
 * Names as the stats server keeps them: lowercase, single-spaced, once each.
 * @param {unknown} names What the caller sent
 * @param {string} what "Q" or "PAX", for the error
 * @return {string[]} The cleaned names
 */
function cleanNames(names: unknown, what: string): string[] {
  if (!Array.isArray(names) || names.length > MAX_PAX) {
    fail("invalid-argument", `Send the ${what} list.`);
  }
  const seen = new Set<string>();
  for (const raw of names) {
    const name = String(raw ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!name) continue;
    if (name.length > MAX_NAME) {
      fail("invalid-argument", `"${name.slice(0, 20)}…" is too long a name.`);
    }
    seen.add(name);
  }
  return [...seen];
}

/**
 * Whether two lists name the same men.
 * @param {string[]} a One list
 * @param {string[]} b The other
 * @return {boolean} True when they match, order and case aside
 */
function sameMen(a: string[], b: string[]): boolean {
  const left = new Set(a.map((n) => n.toLowerCase()));
  const right = new Set(b.map((n) => n.toLowerCase()));
  return left.size === right.size && [...left].every((n) => right.has(n));
}

export const editBackblastPax = functionsV1
  .runWith({
    secrets: [NATION_SECRET, STINGER_SECRET], timeoutSeconds: 120,
    memory: "512MB",
  })
  .https.onCall(async (data: EditRequest, context): Promise<EditResult> => {
    const caller = context.auth;
    if (!caller) fail("unauthenticated", "Sign in first.");
    const callerEmail = caller.token.email_verified === true ?
      (caller.token.email ?? "").toLowerCase().trim() : "";
    const isAdmin = callerEmail === BOOTSTRAP_ADMIN ||
      (await rolesOf(caller.uid)).includes("admin");
    if (!isAdmin) {
      fail("permission-denied", "Only an admin can edit a backblast.");
    }
    return applyBackblastEdit(data, {
      uid: caller.uid,
      name: String(caller.token["pax"] ?? callerEmail),
      via: "app",
    });
  });

/**
 * Save an edit to a backblast, then push it to Nation. The caller has
 * already been checked to be an admin: this only does the work.
 * @param {EditRequest} data What to change
 * @param {object} by Who is changing it, and through what
 * @return {Promise<EditResult>} The backblast now, and how Nation took it
 */
export async function applyBackblastEdit(
  data: EditRequest, by: {uid: string; name: string; via: string},
): Promise<EditResult> {
  const id = String(data?.id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    fail("invalid-argument", "Which backblast?");
  }
  const qs = cleanNames(data?.qs, "Q");
  if (!qs.length) fail("invalid-argument", "A backblast needs a Q.");
  // a Q is at his own beatdown
  const pax = [...new Set([...cleanNames(data?.pax, "PAX"), ...qs])];

  const before = await stinger("/back_blasts/single/" + id)
    .catch(() => null) as StoredBackblast | null;
  if (!before?.id) fail("not-found", "That backblast is gone.");
  if (before.bb_type !== "BackBlast") {
    fail("failed-precondition", "Double downs can't be edited here yet.");
  }
  const aoName = STINGER_AO[before.ao];
  if (!aoName) {
    fail("failed-precondition", `${before.ao} can't be edited here yet.`);
  }
  const date = String(data?.date ?? before.date);
  const today = new Date().toLocaleDateString(
    "en-CA", {timeZone: "America/Boise"});
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      Number.isNaN(Date.parse(date + "T00:00:00Z")) ||
      date < EARLIEST || date > today) {
    fail("invalid-argument", "Pick a day that has already happened.");
  }
  const moved = date !== before.date;
  if (!moved && sameMen(before.qs, qs) && sameMen(before.pax, pax)) {
    fail("failed-precondition", "Nothing changed.");
  }

  const secret = (process.env[STINGER_SECRET] ?? "").trim();
  const key = secret && secret !== NO_KEY ? secret : "";
  if (moved && !key) {
    fail(
      "failed-precondition",
      "The day can't be changed yet: the stats server's key isn't set up.");
  }

  if (!key) {
    // The older save finds its backblast by AO, day and type. Two that
    // share all three could not be told apart, and none at all would post
    // a new one.
    const all = await stinger("/back_blasts/all") as StoredBackblast[];
    const twins = all.filter((b) => b.ao === before.ao &&
      b.date === before.date && b.bb_type === before.bb_type);
    if (twins.length !== 1 || twins[0].id !== id) {
      fail(
        "failed-precondition",
        `${before.ao} has ${twins.length} backblasts on ${before.date}, ` +
        "so this one can't be edited safely.");
    }
  }

  const roster =
    await stinger("/pax/all") as Array<{id: string; name: string}>;
  const slackIds = new Map<string, string[]>();
  for (const p of roster) {
    const key = p.name.trim().toLowerCase();
    slackIds.set(key, [...(slackIds.get(key) ?? []), p.id]);
  }
  const slackId = (name: string): string | null => {
    const ids = slackIds.get(name) ?? [];
    return ids.length === 1 ? ids[0] : null;
  };
  // FNGs stay FNGs for as long as they stay on the list
  const fngs = (before.fngs ?? []).filter(
    (f) => pax.includes(f.trim().toLowerCase()));
  const fngKeys = new Set(fngs.map((f) => f.trim().toLowerCase()));
  const others = pax.filter((n) => !qs.includes(n) && !fngKeys.has(n));

  // with the key the save names its backblast by id, and can move its day
  const response = await fetch(STINGER + (key ?
    "/back_blasts/single/" + id : "/back_blasts/from-external"), {
    method: key ? "PUT" : "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? {"X-F3Boise-Key": key} : {}),
    },
    body: JSON.stringify({
      aoName: "ao-" + aoName,
      date,
      // a Q with no Slack account goes in by name; the server keeps an id
      // it doesn't know as the name itself
      qSlackIds: qs.map((n) => slackId(n) ?? n),
      qNamesWithoutSlack: [],
      paxSlackIds: others.map(slackId).filter(Boolean),
      paxNamesWithoutSlack: others.filter((n) => !slackId(n)),
      fngNames: fngs,
      title: before.title ?? null,
      moleskine: before.moleskine ?? null,
      bbType: "backblast",
    }),
  });
  const answer = await response.json().catch(() => null) as
    {id?: string; success?: boolean; message?: string} | null;
  if (response.status === 409) {
    fail(
      "already-exists",
      `${before.ao} already has a backblast on ${date}.`);
  }
  if (response.status === 401) {
    functionsV1.logger.error("The stats server refused its key");
    fail(
      "failed-precondition",
      "The stats server didn't accept its key, so nothing was saved.");
  }
  if (!response.ok || !answer?.success || answer.id !== id) {
    functionsV1.logger.error("Backblast edit refused", {
      id, status: response.status, answer,
    });
    fail(
      "internal",
      "The stats server didn't take the change" +
      (answer?.message ? `: ${answer.message}` : "."));
  }

  const after = await stinger("/back_blasts/single/" + id) as StoredBackblast;
  await admin.firestore().collection(EDITS_COLLECTION).add({
    id, ao: before.ao, date: after.date, by: by.uid,
    byName: by.name, via: by.via,
    before: {qs: before.qs, pax: before.pax, date: before.date},
    after: {qs: after.qs, pax: after.pax, date: after.date},
    at: admin.firestore.FieldValue.serverTimestamp(),
  });

  // Nation next. A failure here is not the caller's to fix, and the
  // hourly sync tries again for anything from the last month.
  let nation = "failed";
  let nationNote = "";
  let unmatched: string[] = [];
  try {
    const sync = admin.firestore().collection(SYNC_COLLECTION);
    const learned =
      (await sync.doc("learned").get()).data()?.["users"] ?? {};
    const result = await runNationSyncOne({
      apiKey: process.env[NATION_SECRET] ?? "", apply: true, learned,
      log: (message) => functionsV1.logger.info(message),
    }, id, moved ? before.date : undefined);
    if (Object.keys(result.learned).length) {
      await sync.doc("learned").set({users: result.learned}, {merge: true});
    }
    nation = Object.keys(result.counts)[0] ?? "failed";
    nationNote = result.problems[0]?.why ?? "";
    unmatched = Object.keys(result.unmatched);
  } catch (error) {
    nationNote = String(error);
    functionsV1.logger.error("Nation update after an edit failed", error);
  }

  functionsV1.logger.info(
    `Backblast ${id} edited`, {by: by.uid, via: by.via, nation, nationNote});
  return {
    qs: after.qs, pax: after.pax, date: after.date, nation, nationNote,
    unmatched,
  };
}
