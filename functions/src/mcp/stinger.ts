import * as functionsV1 from "firebase-functions/v1";
import {nameKey} from "../invites";
import {ToolError} from "./types";

/**
 * The stats server on Fly: the f3-scraper-rs API that holds every backblast,
 * the roster and the Q line-up. Reads are open; the one route that moves a
 * backblast's day wants the key in STINGER_BOISE_KEY.
 */
export const STINGER = "https://f3-scraper-rs.fly.dev";

/** Reads are reused this long, so a chatty model doesn't hammer Fly. */
const TTL_MS = 2 * 60 * 1000;

interface Cached {
  at: number;
  value: Promise<unknown>;
}
const cache = new Map<string, Cached>();

/**
 * GET JSON from the stats server, reusing a recent answer.
 * @param {string} path The path and query, starting with a slash
 * @param {number} ttlMs How long an answer stays good
 * @return {Promise<T>} The parsed answer
 */
export function read<T>(path: string, ttlMs = TTL_MS): Promise<T> {
  const held = cache.get(path);
  if (held && Date.now() - held.at < ttlMs) return held.value as Promise<T>;
  const value = fetch(STINGER + path).then(async (response) => {
    if (!response.ok) {
      throw new ToolError(
        `The stats server answered ${response.status} for ${path}.`);
    }
    return response.json();
  });
  value.catch(() => cache.delete(path));
  cache.set(path, {at: Date.now(), value});
  return value as Promise<T>;
}

/** Forget what was read, so the next read sees a change just made. */
export function forget(): void {
  cache.clear();
}

export interface RosterPax {
  id: string;
  name: string;
  email?: string;
  img_url?: string;
  parent?: {type: string; name: string; slackId?: string} | null;
}

export interface Backblast {
  id: string;
  ao: string;
  qs: string[];
  pax: string[];
  fngs?: string[];
  date: string;
  bb_type: string;
  title?: string | null;
  moleskine?: string | null;
}

/** @return {Promise<RosterPax[]>} Every man Slack knows */
export function roster(): Promise<RosterPax[]> {
  return read<RosterPax[]>("/pax/all");
}

/** @return {Promise<Backblast[]>} Every backblast ever posted */
export function backblasts(): Promise<Backblast[]> {
  return read<Backblast[]>("/back_blasts/all");
}

/**
 * The roster man for a name, or null when it names none or several.
 * @param {string} name An F3 name as typed
 * @return {Promise<RosterPax|null>} The man
 */
export async function findPax(name: string): Promise<RosterPax | null> {
  const key = nameKey(name);
  if (!key) return null;
  const hits = (await roster()).filter((p) => nameKey(p.name) === key);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Write to the stats server and read its answer.
 * @param {string} method POST or PUT
 * @param {string} path The path, starting with a slash
 * @param {unknown} body The JSON to send
 * @param {string} key The server's key, for the routes that want one
 * @return {Promise<object>} The status, and the server's own words
 */
export async function send(
  method: "POST" | "PUT", path: string, body: unknown, key?: string,
): Promise<{ok: boolean; status: number; message: string; id?: string}> {
  const response = await fetch(STINGER + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(key ? {"X-F3Boise-Key": key} : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let answer: {success?: boolean; message?: string; id?: string} = {};
  try {
    answer = JSON.parse(text);
  } catch {
    // not JSON: an error page, or plain words
  }
  if (!response.ok) {
    functionsV1.logger.warn(`[mcp] ${method} ${path} ${response.status}`, text);
  }
  forget();
  return {
    ok: response.ok && answer.success !== false,
    status: response.status,
    message: String(answer.message ?? text.slice(0, 200)),
    id: answer.id,
  };
}
