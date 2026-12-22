import {createHash} from "crypto";
import {readFileSync} from "fs";
import {join} from "path";
import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {TIME_ZONE} from "./events-slack";

/**
 * Keeps F3 Nation's database in step with Boise's backblasts.
 *
 * Every hour this reads the last month of backblasts and double downs from
 * the stats server and saves each new or edited one onto the F3 Nation
 * event for its AO and day, creating the event when Nation has none.
 *
 * Nation itself is the record of what has been synced: every event this
 * writes carries the Boise backblast id and a fingerprint of what was saved
 * in its meta, so a run needs no ledger and a rerun changes nothing.
 *
 * Who is who comes from nation-seed.json (Boise name -> Nation user id, as
 * the December 2026 import left it) plus what later runs learn, which is
 * kept in Firestore at nationSync/learned. A man on the Slack roster that
 * Nation doesn't know yet is found by his email or created with it. A name
 * with no Slack account is left off the attendance and reported in
 * nationSync/status, because a typo there would make a second account that
 * only a Nation admin can remove; the PAX count stays what Boise recorded.
 *
 * NATION_API_KEY (Secret Manager) is the Nation API key with admin on the
 * four Boise regions:
 *   firebase functions:secrets:set NATION_API_KEY --project f3-boise
 */

export const NATION_SECRET = "NATION_API_KEY";
const NATION = "https://api.f3nation.com/v1";
const STINGER = "https://f3-scraper-rs.fly.dev";
export const SYNC_COLLECTION = "nationSync";
/** How far back a late or edited backblast is still picked up. */
const WINDOW_DAYS = 30;
/** Write-ups this recent are re-read every run, to catch a quick edit. */
const RECHECK_DAYS = 3;
const WORKERS = 4;
const RUCK_EVENT_TYPE = 3;
/** Other spellings of an AO, squashed, to the seed's. */
const AO_ALIASES: Record<string, string> = {
  libertypark: "otblibertypark",
  gordonharrispark: "otbgordonharrispark",
  ruckershipcanyon: "otbruckershipcanyon",
  otbemmettgemisland: "emmettgemisland",
  cynthiamann: "ironmann",
  otbcynthiamann: "ironmann",
};
const RETIRED = /\b(old|decommissioned|deactivated)\b/i;
const NOT_A_MAN = new RegExp(
  "deactivat|decommission|\\bold\\b|calendar|onedrive|sharepoint|" +
  "channel tools|commz|\\bbot\\b|zoom|google|slack|\\bRC\\b", "i");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

interface SeedAo {
  id: number;
  regionId: number;
  name: string;
}

interface Seed {
  aos: Record<string, SeedAo>;
  users: Record<string, number>;
}

interface Row {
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

interface RosterPax {
  id: string;
  name: string;
  email?: string | null;
}

interface NationEvent {
  id: number;
  bb: string | null;
  active: boolean;
  meta: Record<string, Json>;
  name: string;
}

interface Problem {
  date: string;
  ao: string;
  title: string;
  why: string;
}

export interface SyncOptions {
  apiKey: string;
  /** False reads everything and reports what it would do. */
  apply: boolean;
  /** Name -> Nation id pairs earlier runs worked out. */
  learned: Record<string, number>;
  log: (message: string) => void;
}

export interface SyncResult {
  from: string;
  to: string;
  inWindow: number;
  counts: Record<string, number>;
  usersLinked: number;
  usersCreated: number;
  /** Pairs this run worked out, to be kept for the next one. */
  learned: Record<string, number>;
  /** Names left off attendance, with how many times each came up. */
  unmatched: Record<string, number>;
  problems: Problem[];
}

/**
 * "Mr. Feeny", "mr-feeny" and "MrFeeny" are one man.
 * @param {string} name A name as a backblast spells it
 * @return {string} The name reduced to lowercase letters and digits
 */
export function nameKey(name: string): string {
  return (name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * A calendar day in Boise, as 'YYYY-MM-DD'.
 * @param {number} offset Days from today; negative for the past
 * @return {string} That day
 */
function boiseDay(offset: number): string {
  const now = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat("en-CA", {timeZone: TIME_ZONE}).format(now);
}

/**
 * A short fingerprint of a value.
 * @param {unknown} value Anything JSON can hold
 * @return {string} The first 16 hex digits of its SHA-1
 */
function fingerprint(value: unknown): string {
  return createHash("sha1").update(JSON.stringify(value)).digest("hex")
    .slice(0, 16);
}

/**
 * The weekday of a 'YYYY-MM-DD' day, as Nation spells it.
 * @param {string} date The day
 * @return {string} 'monday' through 'sunday'
 */
function weekday(date: string): string {
  return new Intl.DateTimeFormat("en-US", {weekday: "long", timeZone: "UTC"})
    .format(new Date(date + "T12:00:00Z")).toLowerCase();
}

/**
 * Read JSON from the stats server.
 * @param {string} path The path, starting with a slash
 * @return {Promise<Json>} The parsed answer
 */
async function stinger(path: string): Promise<Json> {
  const response = await fetch(STINGER + path);
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
}

/**
 * Run tasks a few at a time.
 * @param {Array<Function>} tasks The work, one function each
 * @param {number} width How many run at once
 * @return {Promise<void>}
 */
async function pool(
  tasks: Array<() => Promise<void>>, width: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) await tasks[next++]();
  };
  await Promise.all(Array.from({length: width}, worker));
}

/** One run of the sync. */
class Sync {
  private seed: Seed = JSON.parse(
    readFileSync(join(__dirname, "..", "nation-seed.json"), "utf8"));
  private users: Record<string, number>;
  private lookups = new Map<string, Promise<number | null>>();
  private roster: Promise<RosterPax[]> | null = null;
  private series = new Map<number, Promise<Json[]>>();
  private index = new Map<string, NationEvent[]>();
  private result: SyncResult;

  /**
   * @param {SyncOptions} options The key, whether to write, and what
   *     earlier runs learned
   */
  constructor(private options: SyncOptions) {
    this.users = {...this.seed.users, ...options.learned};
    this.result = {
      from: boiseDay(-WINDOW_DAYS), to: boiseDay(0), inWindow: 0, counts: {},
      usersLinked: 0, usersCreated: 0, learned: {}, unmatched: {},
      problems: [],
    };
  }

  /**
   * Call the Nation API, waiting out a rate limit.
   * @param {string} method GET, POST and so on
   * @param {string} path The path under /v1
   * @param {Record<string, Json>} query Query values; a list repeats its key
   * @param {Json} body The JSON body, if any
   * @return {Promise<{status: number, body: Json}>} What came back
   */
  private async nation(
    method: string, path: string, query: Record<string, Json> = {},
    body?: Json): Promise<{status: number; body: Json}> {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        search.append(key, String(item));
      }
    }
    const text = search.toString();
    const url = NATION + path + (text ? "?" + text : "");
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await fetch(url, {
        method,
        headers: {
          "Authorization": "Bearer " + this.options.apiKey,
          "client": "f3boise",
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 429) {
        await new Promise((done) => setTimeout(done, 2000 * (attempt + 1)));
        continue;
      }
      const raw = await response.text();
      let parsed: Json = raw;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        // an error page; keep the text
      }
      return {status: response.status, body: parsed};
    }
    return {status: 429, body: "rate limited"};
  }

  /**
   * Note something that went wrong with one backblast.
   * @param {Row} row The backblast
   * @param {string} why What happened
   */
  private problem(row: Row, why: string): void {
    if (this.result.problems.length < 50) {
      this.result.problems.push({
        date: row.date, ao: row.ao, title: (row.title ?? "").slice(0, 60), why,
      });
    }
  }

  /**
   * Count an outcome.
   * @param {string} outcome What happened to a backblast
   */
  private count(outcome: string): void {
    this.result.counts[outcome] = (this.result.counts[outcome] ?? 0) + 1;
  }

  /**
   * Remember who a name is, for this run and the next.
   * @param {string} key The name's key
   * @param {number} id His Nation user id
   * @return {number} The same id
   */
  private learn(key: string, id: number): number {
    this.users[key] = id;
    this.result.learned[key] = id;
    return id;
  }

  /**
   * Work out who a name the seed doesn't know is, from the Slack roster:
   * his existing Nation account by email, or a new one made with it.
   * @param {string} key The name's key
   * @param {number} regionId The region he just posted in
   * @return {Promise<number|null>} His Nation id, or null if still unknown
   */
  private async lookUp(key: string, regionId: number): Promise<number | null> {
    this.roster ??= stinger("/pax/all");
    const matches = (await this.roster).filter((p) => nameKey(p.name) === key);
    if (matches.length !== 1) return null;
    const pax = matches[0];
    if (RETIRED.test(pax.name)) {
      // "Decommissioned Peaches" is Peaches
      const current = this.users[nameKey(pax.name.replace(RETIRED, ""))];
      return current ? this.learn(key, current) : null;
    }
    const email = (pax.email ?? "").trim().toLowerCase();
    if (NOT_A_MAN.test(pax.name) || !email) return null;

    const found = await this.nation(
      "GET", "/user/email/" + encodeURIComponent(email));
    if (found.status === 200 && found.body?.user?.id) {
      this.result.usersLinked++;
      return this.learn(key, found.body.user.id);
    }
    // only a clear "no such user" is grounds to make one
    const missing = found.status === 404 ||
      (found.status === 200 && !found.body?.user);
    if (!missing || !this.options.apply) return null;
    const made = await this.nation("POST", "/user", {}, {
      f3Name: pax.name.trim(), email, homeRegionId: regionId, roles: [],
    });
    if (made.status !== 200 || !made.body?.id) {
      this.options.log(`could not create ${pax.name}: ${made.status} ` +
        JSON.stringify(made.body).slice(0, 200));
      return null;
    }
    this.result.usersCreated++;
    return this.learn(key, made.body.id);
  }

  /**
   * A name's Nation user id.
   * @param {string} name The name as the backblast spells it
   * @param {number} regionId The region of the backblast's AO
   * @return {Promise<number|null>} His id, or null when nobody is sure
   */
  private async resolve(
    name: string, regionId: number): Promise<number | null> {
    const key = nameKey(name);
    if (!key) return null;
    if (this.users[key]) return this.users[key];
    let lookup = this.lookups.get(key);
    if (!lookup) {
      lookup = this.lookUp(key, regionId).catch((error) => {
        this.options.log(`lookup of ${name} failed: ${error}`);
        return null;
      });
      this.lookups.set(key, lookup);
    }
    return lookup;
  }

  /**
   * The Nation AO for any spelling of a Boise AO's name.
   * @param {string} name "war horse", "WarHorse", "warhorse"
   * @return {{key: string, ao: SeedAo}|null} The seed's name for it and the
   *     AO, or null when it isn't a Boise AO
   */
  aoFor(name: string): {key: string; ao: SeedAo} | null {
    const squashed = nameKey(name);
    const wanted = AO_ALIASES[squashed] ?? squashed;
    for (const [key, ao] of Object.entries(this.seed.aos)) {
      if (nameKey(key) === wanted) return {key, ao};
    }
    return null;
  }

  /**
   * Call the Nation API from outside a sync.
   * @param {string} method GET, POST and so on
   * @param {string} path The path under /v1
   * @param {Record<string, Json>} query Query values
   * @param {Json} body The JSON body, if any
   * @return {Promise<{status: number, body: Json}>} What came back
   */
  call(
    method: string, path: string, query: Record<string, Json> = {},
    body?: Json): Promise<{status: number; body: Json}> {
    return this.nation(method, path, query, body);
  }

  /**
   * A man's Nation user id, found or made from his Slack roster email.
   * @param {string} name His F3 name
   * @param {number} regionId The region to call home if he is new
   * @return {Promise<number|null>} His id, or null when nobody is sure
   */
  userId(name: string, regionId: number): Promise<number | null> {
    return this.resolve(name, regionId);
  }

  /**
   * Name to Nation id pairs worked out since this began.
   * @return {Record<string, number>} The pairs
   */
  learnedNow(): Record<string, number> {
    return this.result.learned;
  }

  /**
   * Nation's dated events for one region over the window, into the index.
   * @param {number} regionId The region
   * @return {Promise<void>}
   */
  private async loadEvents(regionId: number): Promise<void> {
    for (let page = 0; ; page++) {
      const answer = await this.nation("GET", "/event-instance", {
        regionOrgId: regionId, startDate: this.result.from,
        startDateTo: this.result.to, pageSize: 100, pageIndex: page,
        statuses: ["active", "inactive"],
      });
      const rows: Json[] | undefined = answer.body?.eventInstances;
      if (answer.status !== 200 || !Array.isArray(rows)) {
        throw new Error(`Could not list Nation events for ${regionId}: ` +
          `${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`);
      }
      for (const e of rows) {
        const key = `${e.orgId}|${e.startDate}`;
        const list = this.index.get(key) ?? [];
        list.push({
          id: e.id, bb: e.meta?.f3boise_bb_id ?? null,
          active: e.isActive !== false, meta: e.meta ?? {}, name: e.name,
        });
        this.index.set(key, list);
      }
      if (rows.length < 100) return;
    }
  }

  /**
   * The body of a new dated event for a backblast Nation has no event for,
   * tied to the AO's series for that weekday when it has one.
   * @param {Row} row The backblast
   * @param {SeedAo} ao Its AO
   * @return {Promise<Json>} The event to create
   */
  private async newEvent(row: Row, ao: SeedAo): Promise<Json> {
    let all = this.series.get(ao.regionId);
    if (!all) {
      all = this.nation(
        "GET", "/event", {regionIds: [ao.regionId], pageSize: 100})
        .then((answer) => answer.body?.events ?? []);
      this.series.set(ao.regionId, all);
    }
    const mine = (await all).filter((e) =>
      (e.parents ?? []).some((p: Json) => p.parentId === ao.id));
    const sameDay = mine.find((e) => e.dayOfWeek === weekday(row.date));
    const like = sameDay ?? mine[0];
    const body: Json = {
      orgId: ao.id, startDate: row.date, name: ao.name,
      meta: {source: "f3boise_sync", f3boise_bb_id: row.id},
    };
    if (sameDay) {
      body.seriesId = sameDay.id;
      body.startTime = sameDay.startTime;
      body.endTime = sameDay.endTime;
    }
    if (like?.locationId) body.locationId = like.locationId;
    let types: number[] =
      (like?.eventTypes ?? []).map((t: Json) => t.eventTypeId);
    if (!types.length && /ruck/i.test(ao.name)) types = [RUCK_EVENT_TYPE];
    if (types.length) body.eventTypeIds = types;
    return body;
  }

  /**
   * Bring one backblast's Nation event up to date.
   * @param {Row} row The backblast as the list has it
   * @return {Promise<string>} What happened, for the tally
   */
  private async one(row: Row): Promise<string> {
    const ao = this.seed.aos[row.ao];
    if (!ao) {
      this.problem(row, `No Nation AO is on file for ${row.ao}`);
      return "skipped";
    }
    // the stats server lists names in a different order every time it is
    // asked; sort them so the same backblast always looks the same
    row = {...row, qs: [...row.qs].sort(), pax: [...row.pax].sort()};
    const names = [...new Set([...row.qs, ...row.pax].map(nameKey))]
      .filter(Boolean);
    const ids = new Map<string, number>();
    for (const name of [...row.qs, ...row.pax]) {
      const id = await this.resolve(name, ao.regionId);
      if (id) ids.set(nameKey(name), id);
    }
    const qs = [...new Set(
      row.qs.map((q) => ids.get(nameKey(q))).filter(Boolean))] as number[];
    if (!qs.length) {
      this.problem(row, "No Q with a Nation account " +
        `(${row.qs.join(", ") || "none named"})`);
      return "skipped";
    }
    const unmatched = names.filter((n) => !ids.has(n));
    // reported every run, saved or not, until someone says who they are
    for (const name of unmatched) {
      this.result.unmatched[name] = (this.result.unmatched[name] ?? 0) + 1;
    }
    const everyone = [...new Set(names.map((n) => ids.get(n)).filter(Boolean))];
    const pax = (everyone as number[]).filter((id) => !qs.includes(id));

    const events = this.index.get(`${ao.id}|${row.date}`) ?? [];
    let event = events.find((e) => e.bb === row.id) ??
      events.filter((e) => !e.bb && e.active).sort((a, b) => a.id - b.id)[0];
    if (event) event.bb = row.id; // claimed, before the day's double down looks

    const rowPrint = fingerprint([
      row.ao, row.date, row.bb_type, row.title ?? "", row.qs, row.pax,
      qs, pax, unmatched,
    ]);
    const settled = row.date < boiseDay(-RECHECK_DAYS);
    if (event && settled && event.meta.f3boise_row === rowPrint) {
      return "unchanged";
    }
    // a dry run doesn't read write-ups it has nothing to compare with
    if (!this.options.apply && !event?.meta.f3boise_hash) {
      return event ? "would_save" : "would_create";
    }

    let full: Row;
    try {
      full = await stinger("/back_blasts/single/" + row.id);
    } catch (error) {
      // better late than saved without its write-up
      this.problem(row, `Could not read the write-up: ${error}`);
      return "failed";
    }
    // the list leaves FNGs out; only the full record names them
    const fngs = [...(full.fngs ?? [])].sort();
    const title = (full.title ?? "").trim().slice(0, 200);
    const core = {
      orgId: ao.id, startDate: row.date,
      name: title || event?.name || ao.name,
      backblast: full.moleskine || full.title || "",
      paxCount: new Set([...names, ...fngs.map(nameKey)]).size,
      fngCount: fngs.length,
      qUserId: qs[0], coQUserIds: qs.slice(1), paxUserIds: pax,
    };
    const print = fingerprint([core, unmatched]);
    // same content under an out-of-date list fingerprint is saved once
    // more, so later runs can skip it without reading its write-up
    const current = event?.meta.f3boise_hash === print;
    if (current && (event?.meta.f3boise_row === rowPrint || settled === false ||
        !this.options.apply)) {
      return "unchanged";
    }
    if (!this.options.apply) return event ? "would_save" : "would_create";

    let created = false;
    if (!event) {
      const made = await this.nation(
        "POST", "/event-instance", {}, await this.newEvent(row, ao));
      if (made.status !== 200 || !made.body?.id) {
        this.problem(row, `Could not create the event: ${made.status} ` +
          JSON.stringify(made.body).slice(0, 160));
        return "failed";
      }
      event = {
        id: made.body.id, bb: row.id, active: true, name: ao.name,
        meta: {source: "f3boise_sync", f3boise_bb_id: row.id},
      };
      events.push(event);
      this.index.set(`${ao.id}|${row.date}`, events);
      created = true;
    }
    const meta: Record<string, Json> = {
      source: "f3boise_sync", ...event.meta, f3boise_bb_id: row.id,
      f3boise_bb_type: row.bb_type, f3boise_row: rowPrint,
      f3boise_hash: print,
    };
    if (unmatched.length) meta.f3boise_unmatched_pax = unmatched;
    else delete meta.f3boise_unmatched_pax;
    const saved = await this.nation("POST", "/event-instance/backblast", {}, {
      ...core, eventInstanceId: event.id, backblastRich: [],
      backblastTs: null, meta,
    });
    if (saved.status !== 200) {
      this.problem(row, `Nation refused the save: ${saved.status} ` +
        JSON.stringify(saved.body).slice(0, 200));
      return "failed";
    }
    event.meta = meta;
    return created ? "created" : "saved";
  }

  /**
   * Sync a single backblast, whatever its date.
   * @param {string} id The Boise backblast id
   * @param {string} movedFrom The day it was on before, when its date changed
   * @return {Promise<SyncResult>} What was done
   */
  async runOne(id: string, movedFrom?: string): Promise<SyncResult> {
    const row: Row = await stinger("/back_blasts/single/" + id);
    if (!row?.id) throw new Error(`No backblast ${id}`);
    const was = movedFrom ?? row.date;
    const moved = was !== row.date;
    this.result.from = was < row.date ? was : row.date;
    this.result.to = was > row.date ? was : row.date;
    this.result.inWindow = 1;
    const ao = this.seed.aos[row.ao];
    if (ao) await this.loadEvents(ao.regionId);
    // Its date was corrected: the event it was saved to is still on the old
    // day. Bring that one along, so the save moves it and no second event
    // is made for the same beatdown.
    if (ao && moved) {
      const oldKey = `${ao.id}|${movedFrom}`;
      const newKey = `${ao.id}|${row.date}`;
      const old = this.index.get(oldKey) ?? [];
      const mine = old.find((e) => e.bb === row.id);
      const there = this.index.get(newKey) ?? [];
      if (mine && !there.some((e) => e.bb === row.id)) {
        this.index.set(oldKey, old.filter((e) => e !== mine));
        this.index.set(newKey, [...there, mine]);
      }
    }
    this.count(await this.one(row));
    return this.result;
  }

  /**
   * Sync everything in the window.
   * @return {Promise<SyncResult>} What was done
   */
  async run(): Promise<SyncResult> {
    const {from, to} = this.result;
    const [backblasts, doubleDowns]: Row[][] = await Promise.all([
      stinger("/back_blasts/all"), stinger("/double_downs/all"),
    ]);
    if (!Array.isArray(backblasts) || !backblasts.length) {
      throw new Error("The stats server returned no backblasts");
    }
    const seen = new Set<string>();
    const rows = [...backblasts, ...(doubleDowns ?? [])].filter((r) => {
      if (r.date < from || r.date > to || seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });
    this.result.inWindow = rows.length;

    const regions = new Set<number>();
    for (const row of rows) {
      const ao = this.seed.aos[row.ao];
      if (ao) regions.add(ao.regionId);
    }
    await Promise.all([...regions].map((id) => this.loadEvents(id)));

    // An AO's day stays with one worker, its backblast ahead of its double
    // down, so the regular event goes to the regular workout.
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const key = `${row.ao}|${row.date}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const tasks = [...groups.values()].map((group) => async () => {
      const last = (r: Row) => Number(r.bb_type === "DoubleDown");
      group.sort((a, b) => last(a) - last(b));
      for (const row of group) {
        try {
          this.count(await this.one(row));
        } catch (error) {
          this.problem(row, String(error));
          this.count("failed");
        }
      }
    });
    await pool(tasks, WORKERS);
    return this.result;
  }
}

/** The Nation API and the Boise to Nation maps, for one-off writes. */
export type NationSession = Pick<
  Sync, "aoFor" | "call" | "userId" | "learnedNow">;

/**
 * Open the Nation API with the seed's AO and user maps loaded.
 * @param {SyncOptions} options The key, whether to write, and what earlier
 *     runs learned
 * @return {NationSession} The session
 */
export function nationSession(options: SyncOptions): NationSession {
  return new Sync(options);
}

/**
 * Bring one backblast's F3 Nation event up to date, however old it is.
 * @param {SyncOptions} options The key, whether to write, and what earlier
 *     runs learned
 * @param {string} id The Boise backblast id
 * @param {string} movedFrom The day it was on before, when its date changed
 * @return {Promise<SyncResult>} What was done
 */
export function runNationSyncOne(
  options: SyncOptions, id: string, movedFrom?: string): Promise<SyncResult> {
  return new Sync(options).runOne(id, movedFrom);
}

/**
 * Sync the last month of Boise backblasts into F3 Nation.
 * @param {SyncOptions} options The key, whether to write, and what earlier
 *     runs learned
 * @return {Promise<SyncResult>} What was done
 */
export function runNationSync(options: SyncOptions): Promise<SyncResult> {
  return new Sync(options).run();
}

/** Every hour, so a morning's backblast is in Nation by the next one. */
export const syncNationBackblasts = functionsV1
  .runWith({secrets: [NATION_SECRET], timeoutSeconds: 540, memory: "512MB"})
  .pubsub.schedule("every 60 minutes")
  .timeZone(TIME_ZONE)
  .onRun(async () => {
    const apiKey = process.env[NATION_SECRET];
    if (!apiKey) throw new Error(`${NATION_SECRET} is not set`);
    const sync = admin.firestore().collection(SYNC_COLLECTION);
    const learned = (await sync.doc("learned").get()).data()?.["users"] ?? {};
    const result = await runNationSync({
      apiKey, apply: true, learned,
      log: (message) => functionsV1.logger.info(message),
    });
    if (Object.keys(result.learned).length) {
      await sync.doc("learned").set({users: result.learned}, {merge: true});
    }
    const summary: Partial<SyncResult> = {...result};
    delete summary.learned;
    await sync.doc("status").set({
      ...summary, ranAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    functionsV1.logger.info("nationSync", result.counts, {
      users: {linked: result.usersLinked, created: result.usersCreated},
      unmatched: Object.keys(result.unmatched).length,
      problems: result.problems.length,
    });
  });
