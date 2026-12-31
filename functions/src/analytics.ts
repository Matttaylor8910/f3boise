import * as admin from "firebase-admin";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import * as functionsV1 from "firebase-functions/v1";
import {promises as dnsPromises} from "node:dns";

/**
 * The app's own usage analytics, added up.
 *
 * The app drops small batches of page views and clicks into
 * `analyticsBatches`. Each one is folded here into:
 *
 *  - `analyticsDaily/{YYYY-MM-DD}`: the day's totals, in Boise time. The
 *    admin dashboard draws everything but its people table from these, so a
 *    90-day view is 90 small reads however busy the app was.
 *  - `analyticsMonthly/{YYYY-MM}`: the same for the calendar month, so a
 *    year is twelve reads.
 *  - `visitors/{vid}` under each of those: that a device was seen in that
 *    day or month, so it is counted once.
 *  - `analyticsUsers/{vid}`: one device's running totals, and where it is
 *    right now for the live view. `analyticsHello` adds where it calls
 *    from and whether it looks like a man or a program.
 *
 * The shapes are mirrored in the app at
 * src/app/services/analytics.types.ts: change both together.
 */
const BATCHES = "analyticsBatches";
const DAILY = "analyticsDaily";
const MONTHLY = "analyticsMonthly";
const USERS = "analyticsUsers";
const TIME_ZONE = "America/Boise";
const CLICK_SEPARATOR = " \u203a ";
/** Past this many kinds of click in a day, new ones are filed as "Other". */
const MAX_CLICK_KEYS = 600;
/** A device's day-by-day views are kept this far back. */
const MAX_USER_DAYS = 400;
/** An event dated further than this from now is dated now instead. */
const MAX_CLOCK_DRIFT_MS = 36 * 60 * 60 * 1000;

type Tally = {[key: string]: number};

interface CleanEvent {
  t: number;
  /** A ping only says he is still there; it is never counted. */
  k: "view" | "click" | "ping";
  p: string;
  /** The address itself, on views and pings. */
  u: string;
  l: string;
}

interface CleanDevice {
  type: string;
  os: string;
  browser: string;
  screen: string;
  size: string;
  app: string;
  theme: string;
}

/**
 * A short, single-line string fit to be a map key, or the fallback.
 * @param {unknown} value What the app sent
 * @param {number} max The most characters to keep
 * @param {string} fallback What to use when it is missing or empty
 * @return {string} The cleaned string
 */
function word(value: unknown, max: number, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/\s+/g, " ").trim().slice(0, max);
  // Firestore reserves field names that look like __this__
  if (!cleaned || /^__.*__$/.test(cleaned)) return fallback;
  return cleaned;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Where a moment falls on the Boise calendar and clock.
 * @param {number} ms The moment, in ms since the epoch
 * @return {object} day "2026-12-30", month "2026-12", hour "0" to "23",
 *     and cell "weekday-hour" with 0 for Sunday
 */
function boiseTime(ms: number):
    {day: string; month: string; hour: string; cell: string} {
  const date = new Date(ms);
  const day = date.toLocaleDateString("en-CA", {timeZone: TIME_ZONE});
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE, hour: "numeric", hourCycle: "h23", weekday: "short",
  }).formatToParts(date);
  const part = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  const hour = String(Number(part("hour")));
  const weekday = Math.max(0, WEEKDAYS.indexOf(part("weekday")));
  return {day, month: day.slice(0, 7), hour, cell: `${weekday}-${hour}`};
}

/**
 * Add one to a key of a tally.
 * @param {Tally} tally The tally to add to
 * @param {string} key Which count
 */
function bump(tally: Tally, key: string): void {
  tally[key] = (tally[key] ?? 0) + 1;
}

/**
 * A tally as Firestore increments, for a merge that adds to what is there.
 * @param {Tally} tally Counts by key
 * @return {object} The same keys, each an increment
 */
function increments(tally: Tally): {[key: string]: unknown} {
  const out: {[key: string]: unknown} = {};
  for (const [key, count] of Object.entries(tally)) {
    out[key] = FieldValue.increment(count);
  }
  return out;
}

/**
 * Note that a device was seen in a day or a month, and say what that adds
 * to its counts: a visitor the first time, and a known one the first time
 * its PAX is named.
 * @param {FirebaseFirestore.DocumentReference} period The day or month
 * @param {string} vid The device's id
 * @param {string} name The PAX's name, or ""
 * @return {Promise<{isNew: boolean, nowKnown: boolean}>} What changed
 */
async function markVisitor(
  period: FirebaseFirestore.DocumentReference, vid: string, name: string,
): Promise<{isNew: boolean; nowKnown: boolean}> {
  const db = admin.firestore();
  const ref = period.collection("visitors").doc(vid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, {name, at: FieldValue.serverTimestamp()});
      return {isNew: true, nowKnown: !!name};
    }
    if (name && !snap.get("name")) {
      tx.update(ref, {name});
      return {isNew: false, nowKnown: true};
    }
    return {isNew: false, nowKnown: false};
  });
}

/**
 * Fold a batch's views and clicks into one day's or one month's totals.
 * @param {FirebaseFirestore.DocumentReference} ref The day or the month
 * @param {object} label Its own name for itself: {day} or {month}
 * @param {CleanEvent[]} events The batch's views and clicks inside it
 * @param {object} batch Who sent it and from what
 */
async function addToPeriod(
  ref: FirebaseFirestore.DocumentReference,
  label: {[key: string]: string},
  events: CleanEvent[],
  batch: {vid: string; name: string; dev: CleanDevice; startsSession: boolean},
): Promise<void> {
  const pages: Tally = {};
  const hours: Tally = {};
  const grid: Tally = {};
  const clicksBy: Tally = {};
  let views = 0;
  let clicks = 0;

  const clickEvents = events.filter((event) => event.k === "click");
  // only a day with clicks needs to know how many kinds it already has
  let known: Set<string> | undefined;
  if (clickEvents.length > 0) {
    const existing = (await ref.get()).get("clicksBy") as Tally | undefined;
    known = new Set(Object.keys(existing ?? {}));
  }

  for (const event of events) {
    if (event.k === "view") {
      views++;
      const when = boiseTime(event.t);
      bump(pages, event.p);
      bump(hours, when.hour);
      bump(grid, when.cell);
      continue;
    }
    clicks++;
    let key = `${event.p}${CLICK_SEPARATOR}${event.l}`;
    if (known && !known.has(key) && known.size >= MAX_CLICK_KEYS) {
      key = `${event.p}${CLICK_SEPARATOR}Other`;
    }
    known?.add(key);
    bump(clicksBy, key);
  }

  const visitor = await markVisitor(ref, batch.vid, batch.name);
  const inc = FieldValue.increment;
  const update: {[key: string]: unknown} = {
    ...label,
    updatedAt: FieldValue.serverTimestamp(),
    views: inc(views),
    clicks: inc(clicks),
    sessions: inc(batch.startsSession ? 1 : 0),
    visitors: inc(visitor.isNew ? 1 : 0),
    known: inc(visitor.nowKnown ? 1 : 0),
  };
  // an empty map in a merge would wipe the tally, so only the ones with
  // something to add go in
  if (views > 0) {
    update.pages = increments(pages);
    update.hours = increments(hours);
    update.grid = increments(grid);
  }
  if (clicks > 0) update.clicksBy = increments(clicksBy);
  if (visitor.isNew) {
    // what people use is counted a device a day, not a view at a time
    update.device = {[batch.dev.type]: inc(1)};
    update.os = {[batch.dev.os]: inc(1)};
    update.browser = {[batch.dev.browser]: inc(1)};
    update.screen = {[batch.dev.screen]: inc(1)};
    update.app = {[batch.dev.app]: inc(1)};
    update.theme = {[batch.dev.theme]: inc(1)};
  }
  await ref.set(update, {merge: true});
}

/**
 * Fold a batch into its device's running totals.
 * @param {CleanEvent[]} events Every event in the batch
 * @param {object} batch Who sent it and from what
 */
async function addToUser(
  events: CleanEvent[],
  batch: {
    vid: string; uid: string; name: string; src: string; dev: CleanDevice;
    startsSession: boolean;
  },
): Promise<void> {
  const db = admin.firestore();
  const ref = db.collection(USERS).doc(batch.vid);
  const days: Tally = {};
  const pages: Tally = {};
  let views = 0;
  let clicks = 0;
  let lastPage = "";
  let lastPath = "";
  let lastAction = "";
  let lastActionAt = 0;
  for (const event of events) {
    if (event.k === "click") {
      clicks++;
      lastAction = event.l;
      lastActionAt = event.t;
      continue;
    }
    // a view or a ping: either way, this is where he is
    lastPage = event.p;
    lastPath = event.u;
    if (event.k === "ping") continue;
    views++;
    bump(days, boiseTime(event.t).day);
    bump(pages, event.p);
  }
  const first = Math.min(...events.map((event) => event.t));
  const last = Math.max(...events.map((event) => event.t));
  const inc = FieldValue.increment;

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const dayUpdates: {[key: string]: unknown} = increments(days);
    // let the oldest days go once there are more than we will ever chart
    const kept = Object.keys((snap.get("days") as Tally | undefined) ?? {})
      .sort();
    for (const old of kept.slice(0, Math.max(0, kept.length - MAX_USER_DAYS))) {
      if (!(old in days)) {
        dayUpdates[old] = FieldValue.delete();
      }
    }
    const update: {[key: string]: unknown} = {
      vid: batch.vid,
      firstSeen: Math.min(first, snap.get("firstSeen") ?? first),
      lastSeen: Math.max(last, snap.get("lastSeen") ?? last),
      views: inc(views),
      clicks: inc(clicks),
      sessions: inc(batch.startsSession ? 1 : 0),
      dev: batch.dev,
    };
    // an empty map in a merge would wipe the tally
    if (Object.keys(dayUpdates).length > 0) update.days = dayUpdates;
    if (views > 0) update.pages = increments(pages);
    if (lastPage) {
      update.lastPage = lastPage;
      update.lastPath = lastPath || lastPage;
    }
    if (lastAction) {
      update.lastAction = lastAction;
      update.lastActionAt = lastActionAt;
    }
    // a name is kept once learned: signing out doesn't make him a stranger
    if (batch.uid) update.uid = batch.uid;
    if (batch.name) {
      update.name = batch.name;
      update.src = batch.src;
    }
    tx.set(ref, update, {merge: true});
  });
}

/**
 * Adds each batch the app drops off into the day's totals, the month's and
 * the device's own. A handful of reads and writes, whatever the batch holds;
 * a batch that is only a heartbeat touches the device's document alone.
 */
export const rollUpAnalytics = functionsV1.firestore
  .document(`${BATCHES}/{batchId}`)
  .onCreate(async (snap) => {
    const data = snap.data() ?? {};
    const vid = word(data.vid, 40);
    if (!vid || !Array.isArray(data.ev)) return;

    const now = Date.now();
    const events: CleanEvent[] = [];
    for (const raw of data.ev.slice(0, 60)) {
      if (!raw || !["view", "click", "ping"].includes(raw.k)) continue;
      const page = word(raw.p, 80);
      const label = word(raw.l, 48);
      if (!page || (raw.k === "click" && !label)) continue;
      const t = typeof raw.t === "number" &&
          Math.abs(raw.t - now) < MAX_CLOCK_DRIFT_MS ? raw.t : now;
      events.push({t, k: raw.k, p: page, u: word(raw.u, 120), l: label});
    }
    if (events.length === 0) return;
    events.sort((a, b) => a.t - b.t);

    const rawDev = (data.dev ?? {}) as {[key: string]: unknown};
    const dev: CleanDevice = {
      type: word(rawDev.type, 12, "desktop"),
      os: word(rawDev.os, 20, "Other"),
      browser: word(rawDev.browser, 24, "Other"),
      screen: word(rawDev.screen, 16, "Unknown"),
      size: word(rawDev.size, 12),
      app: word(rawDev.app, 16, "browser"),
      theme: word(rawDev.theme, 8, "light"),
    };
    const batch = {
      vid,
      uid: word(data.uid, 128),
      name: word(data.name, 60),
      src: data.src === "auth" ? "auth" : "chosen",
      dev,
      startsSession: data.first === true,
    };

    // a batch sent just after midnight can hold two days, even two months
    const counted = events.filter((event) => event.k !== "ping");
    const db = admin.firestore();
    const byDay = new Map<string, CleanEvent[]>();
    const byMonth = new Map<string, CleanEvent[]>();
    for (const event of counted) {
      const {day, month} = boiseTime(event.t);
      byDay.set(day, [...(byDay.get(day) ?? []), event]);
      byMonth.set(month, [...(byMonth.get(month) ?? []), event]);
    }
    // the visit belongs to the day, and the month, it began in
    const began = counted.length > 0 ? boiseTime(counted[0].t) : undefined;
    for (const [day, dayEvents] of byDay) {
      await addToPeriod(db.collection(DAILY).doc(day), {day}, dayEvents, {
        ...batch,
        startsSession: batch.startsSession && day === began?.day,
      });
    }
    for (const [month, monthEvents] of byMonth) {
      await addToPeriod(
        db.collection(MONTHLY).doc(month), {month}, monthEvents, {
          ...batch,
          startsSession: batch.startsSession && month === began?.month,
        });
    }
    await addToUser(events, batch);
  });

/**
 * Batches are only needed until they are added up. Each carries the date
 * it may go (`exp`, 90 days on); this clears the ones past it, nightly.
 */
export const pruneAnalyticsBatches = functionsV1
  .runWith({timeoutSeconds: 300})
  .pubsub.schedule("every day 03:30")
  .timeZone(TIME_ZONE)
  .onRun(async () => {
    const db = admin.firestore();
    const now = Timestamp.now();
    let removed = 0;
    // 400 at a time, the size of one write; a few thousand a night at most
    for (let pass = 0; pass < 25; pass++) {
      const due = await db.collection(BATCHES)
        .where("exp", "<", now).limit(400).get();
      if (due.empty) break;
      const writer = db.batch();
      due.docs.forEach((doc) => writer.delete(doc.ref));
      await writer.commit();
      removed += due.size;
    }
    if (removed > 0) {
      functionsV1.logger.info(`Removed ${removed} old analytics batches`);
    }
  });

// ── Where a device is, and whether anyone is at it ──────────────────────

/** What the browser says about itself, as the app sends it. */
interface CleanSignals {
  /** The whole user agent. */
  ua: string;
  /** `navigator.webdriver`: the browser is being driven by a program. */
  wd: boolean;
  langs: string;
  /** The device's time zone, "America/Boise". */
  tz: string;
  cores: number;
  plugins: number;
  /** What draws its graphics: "ANGLE (Apple, Apple M2...)". */
  gl: string;
  /** The whole screen, and the browser window: "1920x1080". */
  screen: string;
  outer: string;
  /** The site it came from, "google.com". */
  ref: string;
  app: string;
}

type Verdict = "bot" | "likely" | "human" | "unsure";

/** A user agent that owns up to being a program. */
const BOT_UA = new RegExp([
  "[\\w-]*bot\\b", "crawl", "spider", "slurp", "headless", "lighthouse",
  "pagespeed", "phantomjs", "puppeteer", "playwright", "selenium",
  "facebookexternalhit", "prerender", "scrapy", "python-requests",
  "bytespider", "gptbot", "oai-searchbot", "chatgpt-user", "claudebot",
  "claude-user", "perplexity", "ccbot", "amazonbot", "applebot",
  "google-extended", "googleother", "google-inspectiontool", "bingpreview",
  "duckduckbot", "yandex", "baiduspider", "petalbot", "semrush", "ahrefs",
  "mj12bot", "dotbot", "dataforseo",
].join("|"), "i");

/** Reverse-DNS names that only a search engine's or an AI's crawler has. */
const CRAWLER_HOSTS = [
  "googlebot.com", "search.msn.com", "applebot.apple.com", "crawl.yahoo.net",
  "yandex.com", "yandex.net", "yandex.ru", "crawl.baidu.com",
  "petalsearch.com", "semrush.com", "ahrefs.com", "ahrefs.net",
  "gptbot.openai.com", "crawl.amazonbot.amazon",
];

/** Reverse-DNS names of rented servers: nobody's phone or home. */
const DATA_CENTER_HOSTS = [
  "amazonaws.com", "googleusercontent.com", "cloudapp.azure.com",
  "digitalocean.com", "linode.com", "linodeusercontent.com", "vultr.com",
  "vultrusercontent.com", "ovh.net", "ovh.ca", "ovh.us", "your-server.de",
  "hetzner.com", "hetzner.de", "contaboserver.net", "scaleway.com",
  "poneytelecom.eu", "leaseweb.com", "oraclecloud.com", "oraclevcn.com",
  "datapacket.com", "m247.com", "hostwindsdns.com", "colocrossing.com",
  "choopa.net", "servers.com", "alibabacloud.com", "tencentcloud.com",
];

/**
 * Whether a host name is one of these, or under one.
 * @param {string} host "crawl-66-249-66-1.googlebot.com"
 * @param {string[]} domains The names to look for
 * @return {boolean} True for a match
 */
function hostIn(host: string, domains: string[]): boolean {
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * Weigh what a browser says about itself and where it calls from, and say
 * whether a man or a program is at it. Exported for its own sake: nothing
 * here reads or writes anything.
 * @param {CleanSignals} sig What the browser reported
 * @param {object} seen What else is known: its host name, whether it is
 *     signed in and whether it has ever been touched
 * @return {object} The verdict and, in plain words, what it rests on
 */
export function judgeDevice(
  sig: CleanSignals,
  seen: {host: string; signedIn: boolean; touched: boolean},
): {verdict: Verdict; why: string[]} {
  const sure: string[] = [];
  const signs: string[] = [];
  const host = seen.host.toLowerCase();

  const named = sig.ua.match(BOT_UA)?.[0];
  if (named) sure.push(`Calls itself a program ("${named}")`);
  if (sig.wd) sure.push("The browser says a program is driving it");
  if (host && hostIn(host, CRAWLER_HOSTS)) {
    sure.push(`Comes from a crawler's network (${host})`);
  }

  if (host && hostIn(host, DATA_CENTER_HOSTS)) {
    signs.push(`Comes from a data center (${host})`);
  }
  if (/swiftshader|llvmpipe|softpipe|software/i.test(sig.gl)) {
    signs.push("No graphics card, as on a server");
  }
  if (["UTC", "Etc/UTC", "Etc/GMT", "GMT"].includes(sig.tz)) {
    signs.push("Its clock is set to UTC, as servers' are");
  }
  if (!sig.langs) signs.push("Has no language set");
  const web = sig.app === "browser" || sig.app === "installed";
  if (web && (sig.outer === "0x0" || sig.screen === "0x0")) {
    signs.push("Has no window or no screen");
  }

  if (sure.length > 0) return {verdict: "bot", why: [...sure, ...signs]};
  if (seen.signedIn) return {verdict: "human", why: ["Signed in"]};
  if (signs.length >= 2 || (signs.length === 1 && !seen.touched)) {
    return {verdict: "likely", why: signs};
  }
  if (seen.touched) {
    return {
      verdict: "human",
      why: ["Has moved a mouse, tapped or typed", ...signs],
    };
  }
  return {verdict: "unsure", why: signs};
}

/**
 * The first value of a header, trimmed, or "".
 * @param {object} headers The request's headers
 * @param {string} name Which one, lower case
 * @param {number} max The most characters to keep
 * @return {string} Its value
 */
function header(
  headers: {[name: string]: string | string[] | undefined},
  name: string, max: number,
): string {
  const value = headers[name];
  const first = Array.isArray(value) ? value[0] : value;
  return word(first, max);
}

/**
 * The host name an address answers to, or "" if it has none or is slow.
 * @param {string} ip The address
 * @return {Promise<string>} "crawl-66-249-66-1.googlebot.com"
 */
async function hostOf(ip: string): Promise<string> {
  if (!ip) return "";
  const slow = new Promise<string[]>((resolve) =>
    setTimeout(() => resolve([]), 1500));
  try {
    const names = await Promise.race([dnsPromises.reverse(ip), slow]);
    return word(names[0], 120).toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Called by the app once a visit, and again the first time it is touched:
 * the only time the server hears from the device itself rather than through
 * Firestore, so the only place its address can be read. Notes on the
 * device's document where it called from, what its browser says about
 * itself, and whether that adds up to a man or a program.
 */
export const analyticsHello = functionsV1.https.onCall(
  async (data, context) => {
    const vid = word(data?.vid, 40);
    if (!vid || !/^[\w-]+$/.test(vid)) return {ok: false};
    const raw = (data?.sig ?? {}) as {[key: string]: unknown};
    const sig: CleanSignals = {
      ua: word(raw.ua, 300),
      wd: raw.wd === true,
      langs: word(raw.langs, 60),
      tz: word(raw.tz, 40),
      cores: typeof raw.cores === "number" ? raw.cores : 0,
      plugins: typeof raw.plugins === "number" ? raw.plugins : 0,
      gl: word(raw.gl, 120),
      screen: word(raw.screen, 12),
      outer: word(raw.outer, 12),
      ref: word(raw.ref, 80),
      app: word(raw.app, 16, "browser"),
    };

    // Google's front end names the caller and roughly where he is; these
    // can't be set from outside, unlike x-forwarded-for's first entries
    const headers = context.rawRequest.headers;
    const forwarded = header(headers, "x-forwarded-for", 200).split(",");
    const ip = header(headers, "x-appengine-user-ip", 45) ||
        word(forwarded[0], 45) || word(context.rawRequest.ip, 45);
    const unknown = (value: string) =>
      !value || value === "?" || value === "ZZ" ? "" : value;
    const country = unknown(header(headers, "x-appengine-country", 2));
    const region =
        unknown(header(headers, "x-appengine-region", 8)).toUpperCase();
    const city = unknown(header(headers, "x-appengine-city", 60))
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

    const ref = admin.firestore().collection(USERS).doc(vid);
    const had = await ref.get();
    const before = had.get("net") as {ip?: string; host?: string} | undefined;
    // the name is only looked up when the address is new
    const host = before?.ip === ip && typeof before.host === "string" ?
      before.host : await hostOf(ip);
    const touched = data?.touched === true || had.get("touched") === true;
    const bot = judgeDevice(sig, {
      host,
      signedIn: !!context.auth || had.get("src") === "auth",
      touched,
    });

    await ref.set({
      vid,
      net: {ip, host, country, region, city, at: Date.now()},
      sig,
      bot,
      touched,
    }, {merge: true});
    return {ok: true};
  });
