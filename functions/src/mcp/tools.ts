import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {applyBackblastEdit, STINGER_AO} from "../backblast-edit";
import {boiseDay, EVENTS_COLLECTION, StoredEvent} from "../events-slack";
import {nameKey} from "../invites";
import {
  Backblast, backblasts, findPax, read, roster, RosterPax, send,
} from "./stinger";
import {Principal, ToolDef, ToolError} from "./types";

/**
 * What a connected AI can ask of F3 Boise. Every man who is in gets the read
 * tools; the write tools are for admins, and only when he allowed "make
 * changes" on the consent page. Reads come from the stats server on Fly, the
 * same numbers as f3boise.com; writes go back to it, the way the app does.
 */

type Args = {[key: string]: unknown};

const MAX_NAME = 40;
const MAX_MEN = 400;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LONG_TEXT = 600;

// ---------------------------------------------------------------- arguments

/**
 * @param {Args} args The tool's arguments
 * @param {string} key Which one
 * @return {string|undefined} The trimmed string, or undefined when absent
 */
function optString(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new ToolError(`${key} must be text.`);
  return value.trim();
}

/**
 * @param {Args} args The tool's arguments
 * @param {string} key Which one
 * @return {string} The trimmed string
 */
function reqString(args: Args, key: string): string {
  const value = optString(args, key);
  if (!value) throw new ToolError(`${key} is required.`);
  return value;
}

/**
 * @param {Args} args The tool's arguments
 * @param {string} key Which one
 * @param {number} fallback Used when absent
 * @param {number} max The most allowed
 * @return {number} A whole number from 1 to max
 */
function limitArg(args: Args, key: string, fallback: number, max: number):
    number {
  const value = args[key];
  const n = typeof value === "number" ? value : parseInt(String(value), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), max);
}

/**
 * @param {Args} args The tool's arguments
 * @param {string} key Which one
 * @return {string|undefined} A YYYY-MM-DD day, or undefined when absent
 */
function optDay(args: Args, key: string): string | undefined {
  const value = optString(args, key);
  if (value === undefined) return undefined;
  if (!DAY.test(value) || Number.isNaN(Date.parse(value + "T00:00:00Z"))) {
    throw new ToolError(`${key} must be a day like 2026-12-23.`);
  }
  return value;
}

/**
 * @param {Args} args The tool's arguments
 * @param {string} key Which one
 * @return {string[]|undefined} A list of names, lowercased once each
 */
function optNames(args: Args, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > MAX_MEN) {
    throw new ToolError(`${key} must be a list of F3 names.`);
  }
  const seen = new Set<string>();
  for (const raw of value) {
    const name = String(raw ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!name) continue;
    if (name.length > MAX_NAME) {
      throw new ToolError(`"${name.slice(0, 20)}…" is too long for a name.`);
    }
    seen.add(name);
  }
  return [...seen];
}

/**
 * @param {string} text Anything
 * @param {number} max The most to keep
 * @return {string|null} The text, cut short with an ellipsis, or null
 */
function clip(text: string | null | undefined, max = LONG_TEXT):
    string | null {
  if (!text) return null;
  return text.length > max ? text.slice(0, max) + "…" : text;
}

// --------------------------------------------------------------------- AOs

/**
 * Work out which AO a man means by what he typed: "Camel's Back",
 * "camels-back" and "CamelsBack" are one.
 * @param {string} input What was typed
 * @return {{display: string, slug: string}} The AO as the stats server
 *     spells it, and the name Slack channels carry
 */
function resolveAo(input: string): {display: string; slug: string} {
  const key = nameKey(input.replace(/^ao-/i, ""));
  for (const [display, slug] of Object.entries(STINGER_AO)) {
    if (nameKey(display) === key || nameKey(slug) === key) {
      return {display, slug};
    }
  }
  throw new ToolError(
    `"${input}" isn't an AO I know. Use list_workouts to see them.`);
}

/**
 * @param {Backblast} bb A backblast
 * @param {boolean} withPax Whether to name every man who was there
 * @return {object} The backblast as an AI should see it
 */
function summarize(bb: Backblast, withPax: boolean): object {
  return {
    id: bb.id,
    ao: bb.ao,
    date: bb.date,
    qs: bb.qs,
    paxCount: bb.pax.length,
    ...(withPax ? {pax: bb.pax} : {}),
    fngs: bb.fngs?.length ? bb.fngs : undefined,
    title: bb.title ?? null,
    moleskine: withPax ? bb.moleskine ?? null : clip(bb.moleskine),
  };
}

/**
 * @param {Backblast[]} all Every backblast
 * @param {Args} args The filters: ao, from, to
 * @return {Backblast[]} Those that match, newest first
 */
function filterBackblasts(all: Backblast[], args: Args): Backblast[] {
  const ao = optString(args, "ao");
  const display = ao ? resolveAo(ao).display : "";
  const from = optDay(args, "from");
  const to = optDay(args, "to");
  const pax = optString(args, "pax");
  const q = optString(args, "q");
  const paxKey = pax ? nameKey(pax) : "";
  const qKey = q ? nameKey(q) : "";
  return all
    .filter((b) => (!display || b.ao === display) &&
      (!from || b.date >= from) && (!to || b.date <= to) &&
      (!paxKey || b.pax.some((n) => nameKey(n) === paxKey)) &&
      (!qKey || b.qs.some((n) => nameKey(n) === qKey)))
    .sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * @param {T[]} rows Anything
 * @param {Function} key How to name the group a row falls in
 * @return {Map<string, number>} How many rows fall in each group
 */
function countBy<T>(rows: T[], key: (row: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return counts;
}

// ---------------------------------------------------------------- read tools

const whoami: ToolDef = {
  name: "whoami",
  scope: "read",
  description: "Who this connection acts as: the man's F3 name, whether he " +
    "is an admin, and whether he allowed this connection to make changes.",
  inputSchema: {type: "object", properties: {}},
  async run(_args, who) {
    return {
      name: who.name,
      admin: who.isAdmin,
      canMakeChanges: who.scopes.includes("write") && who.isAdmin,
      app: who.clientName,
    };
  },
};

const listWorkouts: ToolDef = {
  name: "list_workouts",
  scope: "read",
  description: "Every F3 Boise AO (workout location): when it meets, where, " +
    "the kind of workout, average attendance, and tomorrow's Q. Start here " +
    "to learn the AO names other tools take.",
  inputSchema: {
    type: "object",
    properties: {
      query: {type: "string", description: "Part of an AO's name or address."},
    },
  },
  async run(args) {
    const query = optString(args, "query")?.toLowerCase();
    const all = await read<Array<Record<string, unknown>>>("/region/workouts");
    const rows = all.filter((w) => !query ||
      `${w["name"]} ${w["address"]}`.toLowerCase().includes(query));
    return {
      count: rows.length,
      workouts: rows.map((w) => ({
        id: w["id"],
        name: w["name"],
        type: w["workout_type"],
        address: w["address"],
        map: w["map_location_url"],
        averagePax: w["avg_pax_count"],
        meets: w["workout_dates"],
        tomorrowsQ: w["tomorrows_q"],
      })),
    };
  },
};

const searchPax: ToolDef = {
  name: "search_pax",
  scope: "read",
  description: "Find men by F3 name. Returns each man's name and who " +
    "brought him out. Emails and phone numbers are never returned.",
  inputSchema: {
    type: "object",
    properties: {
      query: {type: "string", description: "Part of an F3 name."},
      limit: {type: "number", description: "Default 25, at most 100."},
    },
    required: ["query"],
  },
  async run(args) {
    const query = nameKey(reqString(args, "query"));
    const limit = limitArg(args, "limit", 25, 100);
    const hits = (await roster())
      .filter((p) => nameKey(p.name).includes(query));
    return {
      count: hits.length,
      pax: hits.slice(0, limit).map((p) => ({
        name: p.name,
        broughtOutBy: p.parent?.name || p.parent?.type || null,
      })),
    };
  },
};

const getPax: ToolDef = {
  name: "get_pax",
  scope: "read",
  description: "One man's record: first post, how many times he has posted " +
    "and Q'd, where he posts most, his latest beatdowns, who brought him " +
    "out and the men he brought out.",
  inputSchema: {
    type: "object",
    properties: {
      name: {type: "string", description: "His F3 name."},
      recent: {type: "number", description: "Latest beatdowns. Default 10."},
    },
    required: ["name"],
  },
  async run(args) {
    const man = await findPax(reqString(args, "name"));
    if (!man) {
      throw new ToolError(
        "No single man has that name. Try search_pax to find it.");
    }
    const stats = await read<{
      q_count: number; post_count: number; first_post: string;
      bd_list: Array<{
        id: string; title: string; ao: string; q: string[]; pax: string[];
        date: string;
      }>;
      dd_list: unknown[];
    }>(`/pax/stats/${encodeURIComponent(man.name.toLowerCase())}`);
    const byAo = countBy(stats.bd_list, (b) => b.ao);
    const tree = await read<Record<string, {
      pax_name: string; parent?: {name?: string} | null;
    }>>("/pax/tree");
    const key = nameKey(man.name);
    const brought = Object.values(tree)
      .filter((n) => nameKey(n.parent?.name ?? "") === key)
      .map((n) => n.pax_name);
    const recent = [...stats.bd_list]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, limitArg(args, "recent", 10, 50));
    return {
      name: man.name,
      firstPost: stats.first_post,
      posts: stats.post_count,
      qs: stats.q_count,
      doubleDowns: stats.dd_list.length,
      broughtOutBy: man.parent?.name || man.parent?.type || null,
      broughtOut: brought,
      topAos: [...byAo.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([ao, posts]) => ({ao, posts})),
      recent: recent.map((b) => ({
        id: b.id, date: b.date, ao: b.ao, title: b.title,
        qs: b.q, paxCount: b.pax.length,
      })),
    };
  },
};

const listBackblasts: ToolDef = {
  name: "list_backblasts",
  scope: "read",
  description: "Backblasts (the write-ups of a beatdown), newest first. " +
    "Filter by AO, a date range, a man who posted, or a man who Q'd. " +
    "Names of everyone who was there come back only with includePax.",
  inputSchema: {
    type: "object",
    properties: {
      ao: {type: "string", description: "An AO, e.g. bleach or camels-back."},
      from: {type: "string", description: "First day, YYYY-MM-DD."},
      to: {type: "string", description: "Last day, YYYY-MM-DD."},
      pax: {type: "string", description: "A man who was there."},
      q: {type: "string", description: "A man who was the Q."},
      includePax: {type: "boolean", description: "Name every man there."},
      limit: {type: "number", description: "Default 25, at most 200."},
    },
  },
  async run(args) {
    const rows = filterBackblasts(await backblasts(), args);
    return {
      count: rows.length,
      backblasts: rows.slice(0, limitArg(args, "limit", 25, 200))
        .map((b) => summarize(b, args["includePax"] === true)),
    };
  },
};

const getBackblast: ToolDef = {
  name: "get_backblast",
  scope: "read",
  description: "One backblast in full: the Q, every man there, FNGs, title " +
    "and the whole moleskine. Take the id from list_backblasts.",
  inputSchema: {
    type: "object",
    properties: {id: {type: "string", description: "The backblast's id."}},
    required: ["id"],
  },
  async run(args) {
    const id = reqString(args, "id").toLowerCase();
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ToolError("That isn't an id.");
    const bb = await read<Backblast>(`/back_blasts/single/${id}`);
    return summarize(bb, true);
  },
};

const leaderboard: ToolDef = {
  name: "leaderboard",
  scope: "read",
  description: "Who has posted or Q'd the most, optionally for one AO and " +
    "a date range. Counts come from backblasts.",
  inputSchema: {
    type: "object",
    properties: {
      metric: {type: "string", enum: ["posts", "qs"], description:
        "posts (default) counts every beatdown he was at; qs counts leading."},
      ao: {type: "string"},
      from: {type: "string", description: "First day, YYYY-MM-DD."},
      to: {type: "string", description: "Last day, YYYY-MM-DD."},
      limit: {type: "number", description: "Default 10, at most 50."},
    },
  },
  async run(args) {
    const rows = filterBackblasts(await backblasts(), args);
    const metric = optString(args, "metric") === "qs" ? "qs" : "posts";
    const counts = new Map<string, number>();
    for (const bb of rows) {
      for (const name of metric === "qs" ? bb.qs : bb.pax) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])
      .slice(0, limitArg(args, "limit", 10, 50));
    return {
      metric,
      beatdowns: rows.length,
      leaders: top.map(([name, count], i) => ({rank: i + 1, name, count})),
    };
  },
};

const attendance: ToolDef = {
  name: "attendance_summary",
  scope: "read",
  description: "Beatdowns and attendance, grouped by AO or by month: how " +
    "many beatdowns, total posts, average men per beatdown.",
  inputSchema: {
    type: "object",
    properties: {
      groupBy: {type: "string", enum: ["ao", "month"], description:
        "ao (default) or month."},
      ao: {type: "string"},
      from: {type: "string", description: "First day, YYYY-MM-DD."},
      to: {type: "string", description: "Last day, YYYY-MM-DD."},
    },
  },
  async run(args) {
    const rows = filterBackblasts(await backblasts(), args);
    const byMonth = optString(args, "groupBy") === "month";
    const groups = new Map<string, {beatdowns: number; posts: number}>();
    for (const bb of rows) {
      const key = byMonth ? bb.date.slice(0, 7) : bb.ao;
      const group = groups.get(key) ?? {beatdowns: 0, posts: 0};
      group.beatdowns++;
      group.posts += bb.pax.length;
      groups.set(key, group);
    }
    return {
      beatdowns: rows.length,
      groups: [...groups.entries()]
        .sort((a, b) => byMonth ? b[0].localeCompare(a[0]) :
          b[1].beatdowns - a[1].beatdowns)
        .map(([key, g]) => ({
          [byMonth ? "month" : "ao"]: key,
          beatdowns: g.beatdowns,
          posts: g.posts,
          averagePax: Math.round(g.posts / g.beatdowns * 10) / 10,
        })),
    };
  },
};

const qLineUp: ToolDef = {
  name: "q_line_up",
  scope: "read",
  description: "Who has the Q at which AO on which day, and which slots " +
    "are open or closed. Defaults to the next two weeks.",
  inputSchema: {
    type: "object",
    properties: {
      from: {type: "string", description: "First day. Default today."},
      to: {type: "string", description: "Last day. Default 14 days out."},
      ao: {type: "string"},
      openOnly: {type: "boolean", description: "Only slots with no Q."},
    },
  },
  async run(args) {
    const from = optDay(args, "from") ?? boiseDay(0);
    const to = optDay(args, "to") ?? boiseDay(14);
    const ao = optString(args, "ao");
    const slug = ao ? resolveAo(ao).slug : "";
    const slots = await read<Array<{
      ao: string; date: string; closed: boolean; text: string | null;
      qs: string[] | null;
    }>>(`/q_line_up/list?start=${from}&end=${to}`);
    const rows = slots
      .filter((s) => !slug || nameKey(s.ao) === nameKey(slug))
      .filter((s) => args["openOnly"] !== true || (!s.closed && !s.qs?.length))
      .sort((a, b) => a.date.localeCompare(b.date) || a.ao.localeCompare(b.ao));
    return {
      from, to, count: rows.length,
      slots: rows.map((s) => ({
        ao: s.ao, date: s.date, qs: s.qs ?? [], closed: s.closed,
        open: !s.closed && !s.qs?.length,
      })),
    };
  },
};

const listEvents: ToolDef = {
  name: "list_events",
  scope: "read",
  description: "Region events beyond the daily beatdowns: convergences, " +
    "socials, service days. Defaults to today and later.",
  inputSchema: {
    type: "object",
    properties: {
      from: {type: "string", description: "First day. Default today."},
      to: {type: "string", description: "Last day."},
      limit: {type: "number", description: "Default 25, at most 100."},
    },
  },
  async run(args) {
    const from = optDay(args, "from") ?? boiseDay(0);
    const to = optDay(args, "to");
    let query = admin.firestore().collection(EVENTS_COLLECTION)
      .where("start", ">=", from);
    if (to) query = query.where("start", "<=", to + "T23:59");
    const snap = await query.orderBy("start", "asc")
      .limit(limitArg(args, "limit", 25, 100)).get();
    return {
      count: snap.size,
      events: snap.docs.map((doc) => {
        const e = doc.data() as StoredEvent;
        return {
          id: doc.id, title: e.title, start: e.start, end: e.end,
          allDay: e.allDay === true, location: e.location,
          description: clip(e.description),
        };
      }),
    };
  },
};

// --------------------------------------------------------------- write tools

/**
 * @param {Principal} who The man making the change
 * @param {string} tool Which tool
 * @param {Args} args What he asked for
 * @param {object} outcome What happened
 * @return {Promise<void>}
 */
async function audit(
  who: Principal, tool: string, args: Args, outcome: object): Promise<void> {
  try {
    await admin.firestore().collection("mcpAudit").add({
      uid: who.uid, name: who.name, app: who.clientName, tool, args, outcome,
      at: admin.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    functionsV1.logger.error("[mcp] couldn't write the audit trail", e);
  }
}

/**
 * Names to what the stats server takes: a Slack id where the roster has one
 * man by that name, else the name itself.
 * @param {string[]} names F3 names, lowercased
 * @return {Promise<{ids: string[], loose: string[]}>} Those with an id, and
 *     those without
 */
async function slackIds(
  names: string[]): Promise<{ids: string[]; loose: string[]}> {
  const men = await roster();
  const byName = new Map<string, RosterPax[]>();
  for (const p of men) {
    const key = p.name.trim().toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), p]);
  }
  const ids: string[] = [];
  const loose: string[] = [];
  for (const name of names) {
    const hits = byName.get(name) ?? [];
    if (hits.length === 1) ids.push(hits[0].id); else loose.push(name);
  }
  return {ids, loose};
}

/**
 * @param {Principal} who The man making the change
 * @return {string} Why he can't, or "" when he can
 */
function readOnlyReason(who: Principal): string {
  if (!who.isAdmin) return "Only an admin can make changes.";
  if (!who.scopes.includes("write")) {
    return "This connection was set up read-only. Reconnect and tick " +
      "\"Make changes\" to use this.";
  }
  return "";
}

const updateBackblast: ToolDef = {
  name: "update_backblast",
  scope: "write",
  description: "Correct a backblast: who Q'd, who was there, or the day " +
    "it happened. Saves to the stats server (what f3boise.com reads) then " +
    "pushes to F3 Nation. Anything you leave out stays as it was. Every " +
    "change is recorded. Confirm with the man before calling.",
  inputSchema: {
    type: "object",
    properties: {
      id: {type: "string", description: "The backblast's id."},
      qs: {type: "array", items: {type: "string"}, description:
        "The Q or Qs, by F3 name. Replaces the list."},
      pax: {type: "array", items: {type: "string"}, description:
        "Everyone who was there, by F3 name. Replaces the list."},
      date: {type: "string", description: "Move it to this day, YYYY-MM-DD."},
    },
    required: ["id"],
  },
  async run(args, who) {
    const id = reqString(args, "id").toLowerCase();
    const before = await read<Backblast>(`/back_blasts/single/${id}`, 0)
      .catch(() => null);
    if (!before?.id) throw new ToolError("No backblast has that id.");
    try {
      const result = await applyBackblastEdit({
        id,
        qs: optNames(args, "qs") ?? before.qs,
        pax: optNames(args, "pax") ?? before.pax,
        date: optDay(args, "date") ?? before.date,
      }, {uid: who.uid, name: who.name, via: "mcp"});
      await audit(who, "update_backblast", args, result);
      return result;
    } catch (e) {
      if (e instanceof functionsV1.https.HttpsError) {
        throw new ToolError(e.message);
      }
      throw e;
    }
  },
};

const createBackblast: ToolDef = {
  name: "create_backblast",
  scope: "write",
  description: "Post a new backblast. This POSTS TO SLACK as a real " +
    "backblast, so only do it when the man has said exactly what happened. " +
    "Every Q must be a man on the Slack roster. Refuses when that AO " +
    "already has a backblast that day: use update_backblast instead. " +
    "F3 Nation picks it up on its next hourly sync.",
  inputSchema: {
    type: "object",
    properties: {
      ao: {type: "string", description: "The AO, e.g. bleach."},
      date: {type: "string", description: "The day, YYYY-MM-DD, not future."},
      qs: {type: "array", items: {type: "string"}, description:
        "The Q or Qs, by F3 name."},
      pax: {type: "array", items: {type: "string"}, description:
        "Everyone else who was there, by F3 name. Qs are added for you."},
      fngs: {type: "array", items: {type: "string"}, description:
        "FNGs by the name they were given."},
      title: {type: "string"},
      moleskine: {type: "string", description: "The write-up."},
    },
    required: ["ao", "date", "qs"],
  },
  async run(args, who) {
    const ao = resolveAo(reqString(args, "ao"));
    const date = optDay(args, "date");
    if (!date) throw new ToolError("date is required.");
    const today = boiseDay(0);
    if (date > today || date < "2021-01-01") {
      throw new ToolError("Pick a day that has already happened.");
    }
    const qs = optNames(args, "qs") ?? [];
    if (!qs.length) throw new ToolError("A backblast needs a Q.");
    const fngs = optNames(args, "fngs") ?? [];
    const pax = [...new Set([
      ...(optNames(args, "pax") ?? []), ...qs, ...fngs])];

    const twin = (await read<Backblast[]>("/back_blasts/all", 0)).find(
      (b) => b.ao === ao.display && b.date === date);
    if (twin) {
      throw new ToolError(
        `${ao.display} already has a backblast on ${date} (id ${twin.id}). ` +
        "Use update_backblast to change it.");
    }

    const q = await slackIds(qs);
    if (q.loose.length) {
      throw new ToolError(
        `${q.loose.join(", ")} isn't on the Slack roster, and a Q has to ` +
        "be. Check the spelling with search_pax.");
    }
    const others = await slackIds(
      pax.filter((n) => !qs.includes(n) && !fngs.includes(n)));
    const answer = await send("POST", "/back_blasts/from-external", {
      aoName: "ao-" + ao.slug,
      date,
      qSlackIds: q.ids,
      qNamesWithoutSlack: [],
      paxSlackIds: others.ids,
      paxNamesWithoutSlack: others.loose,
      fngNames: fngs,
      title: optString(args, "title") ?? null,
      moleskine: optString(args, "moleskine") ?? null,
      bbType: "backblast",
    });
    await audit(who, "create_backblast", args, answer);
    if (!answer.ok) {
      throw new ToolError(`The stats server refused it: ${answer.message}`);
    }
    return {created: true, id: answer.id, ao: ao.display, date, qs, pax};
  },
};

const createPreblast: ToolDef = {
  name: "create_preblast",
  scope: "write",
  description: "Post a preblast for an upcoming beatdown. This POSTS TO " +
    "SLACK, so only do it when the man has said what to post. Confirm " +
    "the AO, day, time and Q before calling.",
  inputSchema: {
    type: "object",
    properties: {
      ao: {type: "string", description: "The AO, e.g. bleach."},
      title: {type: "string"},
      date: {type: "string", description: "The day, YYYY-MM-DD."},
      time: {type: "string", description: "Start time, 24-hour HH:MM."},
      qs: {type: "array", items: {type: "string"}, description:
        "The Q or Qs, by F3 name."},
      why: {type: "string", description: "The why."},
      equipment: {type: "array", items: {type: "string"}},
      fngMessage: {type: "string"},
      description: {type: "string", description: "What to expect."},
      locationUrl: {type: "string", description: "A Google Maps link."},
    },
    required: ["ao", "title", "date", "time", "qs"],
  },
  async run(args, who) {
    const ao = resolveAo(reqString(args, "ao"));
    const date = optDay(args, "date");
    if (!date) throw new ToolError("date is required.");
    const time = reqString(args, "time");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new ToolError("time must be 24-hour HH:MM, like 05:15.");
    }
    if (date < boiseDay(0)) {
      throw new ToolError("A preblast is for a beatdown still to come.");
    }
    const qs = optNames(args, "qs") ?? [];
    if (!qs.length) throw new ToolError("A preblast needs a Q.");
    const q = await slackIds(qs);
    const equipment = args["equipment"];
    if (equipment !== undefined && (!Array.isArray(equipment) ||
        !equipment.every((e) => typeof e === "string"))) {
      throw new ToolError("equipment must be a list of text.");
    }
    const answer = await send("POST", "/pre_blasts/from-external", {
      ao_name: "ao-" + ao.slug,
      title: reqString(args, "title"),
      date,
      time,
      q_slack_ids: q.ids,
      q_names_without_slack: q.loose,
      why: optString(args, "why") ?? null,
      equipment: equipment ?? [],
      fng_message: optString(args, "fngMessage") ?? null,
      description: optString(args, "description") ?? null,
      location_url: optString(args, "locationUrl") ?? null,
    });
    await audit(who, "create_preblast", args, answer);
    if (!answer.ok) {
      throw new ToolError(`The stats server refused it: ${answer.message}`);
    }
    return {posted: true, id: answer.id, ao: ao.display, date, time, qs};
  },
};

const setQ: ToolDef = {
  name: "set_q",
  scope: "write",
  description: "Change the Q line-up: put a man down as the Q for an AO on " +
    "a day, take the Q off, or close that day's beatdown. Putting a man " +
    "down fails when someone already has the slot: clear it first.",
  inputSchema: {
    type: "object",
    properties: {
      ao: {type: "string"},
      date: {type: "string", description: "The day, YYYY-MM-DD."},
      action: {type: "string", enum: ["set", "clear", "close"], description:
        "set puts q on the line-up; clear empties the slot; close marks " +
        "that day's beatdown as not happening."},
      q: {type: "string", description: "His F3 name. Needed for set."},
    },
    required: ["ao", "date", "action"],
  },
  async run(args, who) {
    const ao = resolveAo(reqString(args, "ao"));
    const date = optDay(args, "date");
    if (!date) throw new ToolError("date is required.");
    const action = reqString(args, "action");
    const post = (body: object) => send("POST", "/q_line_up/from-external", {
      ao_name: ao.slug, date, ...body,
    });
    let answer;
    if (action === "set") {
      const name = reqString(args, "q");
      const man = await findPax(name);
      if (!man) {
        throw new ToolError(
          `No single man on the roster is named "${name}".`);
      }
      answer = await post({q_slack_id: man.id, closed: false, clear: false});
    } else if (action === "clear") {
      answer = await post({q_slack_id: null, closed: false, clear: true});
    } else if (action === "close") {
      // His name comes off first, so a slot is never both a man's and closed
      const cleared = await post(
        {q_slack_id: null, closed: false, clear: true});
      answer = cleared.ok ?
        await post({q_slack_id: null, closed: true, clear: false}) : cleared;
    } else {
      throw new ToolError("action must be set, clear or close.");
    }
    await audit(who, "set_q", args, answer);
    if (!answer.ok) {
      throw new ToolError(`The line-up refused it: ${answer.message}`);
    }
    return {done: true, ao: ao.display, date, action};
  },
};

const setPaxParent: ToolDef = {
  name: "set_pax_parent",
  scope: "write",
  description: "Record who brought a man out to F3, for the family tree. " +
    "`by` is a man's F3 name, or one of: at_bd (EH'ed at a beatdown), " +
    "dr_eh (Dr. EH), moved (moved here), online.",
  inputSchema: {
    type: "object",
    properties: {
      name: {type: "string", description: "The man's F3 name."},
      by: {type: "string", description: "Who brought him out."},
    },
    required: ["name", "by"],
  },
  async run(args, who) {
    const man = await findPax(reqString(args, "name"));
    if (!man) throw new ToolError("No single man on the roster has that name.");
    const by = reqString(args, "by");
    const origins: Record<string, string> = {
      at_bd: "atBd", dr_eh: "drEh", moved: "moved", online: "online",
    };
    let parent: object;
    if (origins[by.toLowerCase()]) {
      parent = {type: origins[by.toLowerCase()], name: "", slackId: ""};
    } else {
      const sponsor = await findPax(by);
      if (!sponsor) {
        throw new ToolError(`No single man on the roster is named "${by}".`);
      }
      if (sponsor.id === man.id) {
        throw new ToolError("A man can't bring himself out.");
      }
      parent = {type: "pax", name: sponsor.name, slackId: sponsor.id};
    }
    const answer = await send("POST", "/pax/set-pax-parent", {
      pax_name: man.name, slack_id: man.id, parent,
    });
    await audit(who, "set_pax_parent", args, answer);
    if (!answer.ok) {
      throw new ToolError(`The stats server refused it: ${answer.message}`);
    }
    return {done: true, name: man.name, broughtOutBy: by};
  },
};

const ALL_TOOLS: ToolDef[] = [
  whoami, listWorkouts, searchPax, getPax, listBackblasts, getBackblast,
  leaderboard, attendance, qLineUp, listEvents,
  updateBackblast, createBackblast, createPreblast, setQ, setPaxParent,
];

/**
 * @return {ToolDef[]} Every tool there is
 */
export function allTools(): ToolDef[] {
  return ALL_TOOLS;
}

/**
 * The tools this man's connection can use: the write tools only for an admin
 * who allowed them.
 * @param {Principal} who The man
 * @return {ToolDef[]} The tools to list and to run
 */
export function toolsFor(who: Principal): ToolDef[] {
  return ALL_TOOLS.filter((t) => t.scope === "read" || !readOnlyReason(who));
}

/**
 * @param {Principal} who The man
 * @return {string} Why he has no write tools, or "" when he has them
 */
export function whyReadOnly(who: Principal): string {
  return readOnlyReason(who);
}
