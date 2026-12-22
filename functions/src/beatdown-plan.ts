import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {STINGER_AO} from "./backblast-edit";
import {TIME_ZONE} from "./events-slack";
import {fail} from "./invites";
import {
  NATION_SECRET, NationSession, SYNC_COLLECTION, nameKey, nationSession,
} from "./nation-sync";

/**
 * A signed-in man commits to a beatdown from the app: an HC, or the Q.
 *
 * Slack is still where Boise plans its mornings, so every change goes there
 * first, through the stats server: the Q onto the line up the Q sheet reads,
 * an HC onto the preblast's message. Only when Slack took it is the same
 * commitment written to the beatdown's F3 Nation event. Nation failing never
 * undoes what Slack already shows; the answer says how each side went.
 *
 * Slack knows a man by his Slack account, so one without an account on the
 * roster can't do this yet. An HC needs a preblast to hang on, as in Slack.
 */

const STINGER = "https://f3-scraper-rs.fly.dev";
const PLANS_COLLECTION = "beatdownPlans";
/** The line up's and preblasts' name for each AO. */
const SLACK_AO: Record<string, string> = {...STINGER_AO, IronMann: "iron-mann"};
/** A Q can be taken this far ahead. */
const MAX_DAYS_AHEAD = 120;
const PREBLAST_TTL_MS = 60 * 1000;
const ROSTER_TTL_MS = 5 * 60 * 1000;
/**
 * The stats server rewrites a preblast's Slack message to list its HCs, and
 * that rewrite leaves out the preblast's picture. Until it keeps pictures,
 * a preblast with one takes its HCs in Slack only.
 */
const HC_ON_PICTURE_PREBLASTS = false;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Action = "hc" | "unhc" | "takeQ" | "dropQ" | "closeAo";
const ACTIONS: Action[] = ["hc", "unhc", "takeQ", "dropQ", "closeAo"];

interface PlanRequest {
  /** The AO, in any of the app's spellings: "war horse". */
  ao?: string;
  /** YYYY-MM-DD */
  date?: string;
  action?: Action;
  /** The beatdown's start as "HH:mm:ss", when the AO has two that day. */
  start?: string;
}

export interface PlanResult {
  /** saved, skipped or failed. */
  nation: string;
  /** Why Nation was skipped or failed, when it was. */
  nationNote: string;
}

interface RosterPax {
  id: string;
  name: string;
  email?: string | null;
}

interface Preblast {
  id: string;
  ao: string;
  date: string;
  ts: string;
  pictures: boolean;
}

let roster: {at: number; men: Promise<RosterPax[]>} | undefined;
let preblasts: {at: number; rows: Promise<Preblast[]>} | undefined;

/**
 * A calendar day in Boise, as 'YYYY-MM-DD'.
 * @param {number} offset Days from today
 * @return {string} That day
 */
function boiseDay(offset: number): string {
  const day = new Date(Date.now() + offset * 86400000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(day);
}

/**
 * Split CSV text into rows of fields, quoted fields and all.
 * @param {string} text The file
 * @return {Array<Array<string>>} Its rows
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== "\"") {
        field += c;
      } else if (text[i + 1] === "\"") {
        field += "\"";
        i++;
      } else {
        quoted = false;
      }
    } else if (c === "\"") {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (c !== "\r") {
      field += c;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * The Slack roster, reused for a few minutes.
 * @return {Promise<RosterPax[]>} Every man on it
 */
function loadRoster(): Promise<RosterPax[]> {
  if (!roster || Date.now() - roster.at > ROSTER_TTL_MS) {
    const men = fetch(STINGER + "/pax/all").then((response) => {
      if (!response.ok) throw new Error(`roster answered ${response.status}`);
      return response.json() as Promise<RosterPax[]>;
    });
    men.catch(() => roster = undefined);
    roster = {at: Date.now(), men};
  }
  return roster.men;
}

/**
 * Preblasts posted to Slack for today onward, reused for a minute. The
 * stats server only offers them as one file of every preblast ever.
 * @return {Promise<Preblast[]>} The upcoming ones
 */
function loadPreblasts(): Promise<Preblast[]> {
  if (!preblasts || Date.now() - preblasts.at > PREBLAST_TTL_MS) {
    const rows = fetch(STINGER + "/pre_blasts/download-csv")
      .then((response) => {
        if (!response.ok) {
          throw new Error(`preblasts answered ${response.status}`);
        }
        return response.text();
      })
      .then((text) => {
        const [head, ...lines] = parseCsv(text);
        const at = (name: string) => head.indexOf(name);
        const [id, ao, date, ts, img] =
          [at("id"), at("ao"), at("date"), at("ts"), at("img_ids")];
        if ([id, ao, date, ts].some((column) => column < 0)) {
          throw new Error("the preblast file changed shape");
        }
        const from = boiseDay(0);
        return lines
          .filter((line) => line[date] >= from && line[ts])
          .map((line) => ({
            id: line[id], ao: line[ao], date: line[date], ts: line[ts],
            pictures: img >= 0 && !!line[img]?.trim(),
          }));
      });
    rows.catch(() => preblasts = undefined);
    preblasts = {at: Date.now(), rows};
  }
  return preblasts.rows;
}

/**
 * The preblast an HC from the app can go on: the newest one posted for that
 * AO and day.
 * @param {string} slackAo The AO as preblasts name it
 * @param {string} date YYYY-MM-DD
 * @return {Promise<Preblast|undefined>} The preblast, if one is up
 */
async function preblastFor(
  slackAo: string, date: string): Promise<Preblast | undefined> {
  const matches = (await loadPreblasts())
    .filter((p) => p.ao === slackAo && p.date === date)
    .sort((a, b) => Number(b.ts) - Number(a.ts));
  return matches[0];
}

/**
 * Whether the app takes HCs for a preblast.
 * @param {Preblast} preblast The preblast
 * @return {boolean} True when it does
 */
function takesHcs(preblast: Preblast): boolean {
  return HC_ON_PICTURE_PREBLASTS || !preblast.pictures;
}

/**
 * Write to the stats server and read its answer.
 * @param {string} path The path, starting with a slash
 * @param {Json} body The JSON to post
 * @return {Promise<{ok: boolean, message: string}>} Whether it took, and
 *     its own words
 */
async function post(
  path: string, body: Json): Promise<{ok: boolean; message: string}> {
  const response = await fetch(STINGER + path, {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let answer: Json = null;
  try {
    answer = JSON.parse(text);
  } catch {
    // an error page; the status says enough
  }
  return {
    ok: response.ok && answer?.success === true,
    message: String(answer?.message ?? text.slice(0, 200)),
  };
}

/**
 * The roster man behind a signed-in account: by his confirmed email, or by
 * the name an admin's invite tied to his phone.
 * @param {object} caller The signed-in account
 * @return {Promise<RosterPax>} The man
 */
async function rosterMan(
  caller: NonNullable<functionsV1.https.CallableContext["auth"]>,
): Promise<RosterPax> {
  const men = await loadRoster();
  const email = caller.token.email_verified === true ?
    (caller.token.email ?? "").toLowerCase().trim() : "";
  let man = email ?
    men.find((p) => (p.email ?? "").toLowerCase().trim() === email) :
    undefined;
  if (!man && caller.token["member"] === true && caller.token["pax"]) {
    const key = nameKey(String(caller.token["pax"]));
    const named = men.filter((p) => nameKey(p.name) === key);
    if (named.length === 1) man = named[0];
  }
  if (!man?.id) {
    fail(
      "failed-precondition",
      "Slack goes by Slack accounts, and yours isn't matched to one yet.");
  }
  return man;
}

/**
 * Put the same commitment on the beatdown's F3 Nation event.
 * @param {NationSession} nation The Nation API
 * @param {{id: number, regionId: number}} ao The Nation AO
 * @param {RosterPax} man Who is committing
 * @param {string} date YYYY-MM-DD
 * @param {Action} action What he did
 * @param {string} start The beatdown's start as "HH:mm:ss", if known
 * @return {Promise<PlanResult>} How it went
 */
async function writeNation(
  nation: NationSession, ao: {id: number; regionId: number}, man: RosterPax,
  date: string, action: Action, start: string): Promise<PlanResult> {
  const listed = await nation.call("GET", "/event-instance", {
    regionOrgId: ao.regionId, startDate: date, startDateTo: date,
    pageSize: 100, statuses: ["active"],
  });
  const events: Json[] = (listed.body?.eventInstances ?? [])
    .filter((e: Json) => e.orgId === ao.id && e.startDate === date)
    .sort((a: Json, b: Json) => a.id - b.id);
  if (listed.status !== 200) {
    return {nation: "failed", nationNote: `events answered ${listed.status}`};
  }
  const hhmm = start.replace(/:/g, "").slice(0, 4);
  const event = events.find((e) => hhmm && e.startTime === hhmm) ?? events[0];
  if (!event) {
    return {nation: "skipped", nationNote: "no Nation event that day"};
  }
  const userId = await nation.userId(man.name, ao.regionId);
  if (!userId) {
    return {nation: "skipped", nationNote: "no Nation account matched"};
  }

  const pair = {eventInstanceId: event.id, userId};
  let answer: {status: number; body: Json};
  if (action === "hc") {
    answer = await nation.call(
      "POST", "/attendance", {}, {...pair, attendanceType: "pax"});
  } else if (action === "unhc") {
    answer = await nation.call(
      "DELETE", `/attendance/event-instance/${event.id}/user/${userId}`);
  } else if (action === "takeQ") {
    answer = await nation.call("POST", "/attendance/take-q", {}, pair);
  } else {
    // dropQ, and closeAo: closing the day takes its Q off too
    // Nation keeps a man who gives his Q back as planning to post; the line
    // up drops him altogether, so take him off here too
    await nation.call("DELETE", "/attendance/remove-q", {}, pair);
    answer = await nation.call(
      "DELETE", `/attendance/event-instance/${event.id}/user/${userId}`);
  }
  if (answer.status === 200) return {nation: "saved", nationNote: ""};
  const said = JSON.stringify(answer.body ?? "").slice(0, 200);
  // doing it twice, or undoing what isn't there, leaves Nation right
  if (/already|not found|no planned/i.test(said)) {
    return {nation: "saved", nationNote: said};
  }
  return {nation: "failed", nationNote: `${answer.status} ${said}`};
}

/** Which of these days' beatdowns have a preblast the app can HC on. */
export const beatdownPreblasts = functionsV1
  .runWith({timeoutSeconds: 30, memory: "512MB"})
  .https.onCall(async (data: {dates?: string[]}) => {
    const dates = new Set((Array.isArray(data?.dates) ? data.dates : [])
      .slice(0, 4).map(String));
    const open = (await loadPreblasts())
      .filter((p) => dates.has(p.date) && takesHcs(p))
      .map((p) => {
        const seed = Object.keys(SLACK_AO).find((k) => SLACK_AO[k] === p.ao);
        return `${p.date}|${nameKey(seed ?? p.ao)}`;
      });
    return {open: [...new Set(open)]};
  });

export const beatdownPlan = functionsV1
  .runWith({secrets: [NATION_SECRET], timeoutSeconds: 60, memory: "512MB"})
  .https.onCall(async (data: PlanRequest, context): Promise<PlanResult> => {
    const caller = context.auth;
    if (!caller) fail("unauthenticated", "Sign in first.");
    const action = data?.action as Action;
    const date = String(data?.date ?? "");
    const start = String(data?.start ?? "");
    if (!ACTIONS.includes(action)) fail("invalid-argument", "Do what?");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < boiseDay(0) ||
        date > boiseDay(MAX_DAYS_AHEAD)) {
      fail("invalid-argument", "That day isn't open for sign-ups.");
    }

    // HCs from the app are a preview: only for the men with the `hc` flag
    // (featureFlags/hc/members/<uid>, as scripts/feature-flag.js writes it)
    if (action === "hc" || action === "unhc") {
      const allowed = await admin.firestore()
        .doc(`featureFlags/hc/members/${caller.uid}`).get();
      if (!allowed.exists) {
        fail("permission-denied", "HCs from the app aren't open yet.");
      }
    }

    const apiKey = process.env[NATION_SECRET] ?? "";
    const sync = admin.firestore().collection(SYNC_COLLECTION);
    const [learned, man] = await Promise.all([
      sync.doc("learned").get().then((doc) => doc.data()?.["users"] ?? {}),
      rosterMan(caller),
    ]);
    const nation = nationSession({
      apiKey, apply: true, learned,
      log: (message) => functionsV1.logger.info(message),
    });
    const found = nation.aoFor(String(data?.ao ?? ""));
    const slackAo = found ? SLACK_AO[found.key] : undefined;
    if (!found || !slackAo) fail("not-found", "That AO isn't on the Q sheet.");

    // Slack first: it is what the workout sees, and it settles who was first
    if (action === "takeQ") {
      const took = await post("/q_line_up/from-external", {
        ao_name: slackAo, date, q_slack_id: man.id, closed: false,
        clear: false,
      });
      if (!took.ok) {
        fail(
          /taken/i.test(took.message) ? "already-exists" : "unavailable",
          /taken/i.test(took.message) ?
            "Someone just took that Q." : took.message);
      }
    } else if (action === "dropQ" || action === "closeAo") {
      const response = await fetch(
        `${STINGER}/q_line_up/list?start=${date}&end=${date}`);
      const slots: Json[] = response.ok ? await response.json() : [];
      const slot = slots.find((s) => s.ao === slackAo && s.date === date);
      const mine = (slot?.qs ?? []).some(
        (q: string) => nameKey(q) === nameKey(man.name));
      if (!mine) {
        fail(
          "permission-denied",
          action === "closeAo" ?
            "Only the Q that day can close it." :
            "That Q isn't yours to give back.");
      }
      const cleared = await post("/q_line_up/from-external", {
        ao_name: slackAo, date, q_slack_id: null, closed: false, clear: true,
      });
      if (!cleared.ok) fail("unavailable", cleared.message);
      if (action === "closeAo") {
        // his name comes off first, so a slot is never both his and closed
        const closed = await post("/q_line_up/from-external", {
          ao_name: slackAo, date, q_slack_id: null, closed: true,
          clear: false,
        });
        if (!closed.ok) {
          fail(
            "unavailable",
            `Your name is off, but it didn't close: ${closed.message}`);
        }
      }
    } else {
      const preblast = await preblastFor(slackAo, date);
      if (!preblast) {
        fail(
          "failed-precondition",
          "No preblast is up yet. HC once the Q posts it.");
      }
      if (!takesHcs(preblast)) {
        fail("failed-precondition", "HC on this one in Slack for now.");
      }
      const saved = await post(`/pre_blasts/${preblast.id}/hc`, {
        slack_user_id: man.id, action: action === "hc" ? "add" : "remove",
      });
      if (!saved.ok) fail("unavailable", saved.message);
    }

    let result: PlanResult;
    try {
      result = apiKey ?
        await writeNation(nation, found.ao, man, date, action, start) :
        {nation: "skipped", nationNote: "no Nation key"};
    } catch (error) {
      result = {nation: "failed", nationNote: String(error).slice(0, 200)};
    }

    const newlyLearned = nation.learnedNow();
    await Promise.all([
      Object.keys(newlyLearned).length ?
        sync.doc("learned").set({users: newlyLearned}, {merge: true}) :
        Promise.resolve(),
      admin.firestore().collection(PLANS_COLLECTION).add({
        uid: caller.uid, pax: man.name, ao: found.key, date, action,
        ...result, at: admin.firestore.FieldValue.serverTimestamp(),
      }),
    ]).catch((error) => functionsV1.logger.warn("plan not logged", error));
    if (result.nation !== "saved") {
      functionsV1.logger.warn("beatdownPlan nation", {
        pax: man.name, ao: found.key, date, action, ...result,
      });
    }
    return result;
  });

/** For checking the pieces from a script, without a signed-in caller. */
export const internals = {writeNation, loadPreblasts, takesHcs, preblastFor};
