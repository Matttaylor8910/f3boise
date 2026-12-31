/**
 * The shapes of the app's own usage analytics, shared by the tracker that
 * writes them and the admin dashboard that reads them. The Cloud Function in
 * functions/src/analytics.ts keeps its own copy: change both together.
 *
 * Three collections:
 *
 *  - `analyticsBatches/{id}`: what a device did over a few seconds, written
 *    by the app. Create-only; nobody reads these but the function.
 *  - `analyticsDaily/{YYYY-MM-DD}`: one day (Boise time) added up. The
 *    dashboard's charts read a handful of these and nothing else.
 *  - `analyticsMonthly/{YYYY-MM}`: one month added up the same way, so a
 *    year is twelve reads.
 *  - `analyticsUsers/{visitorId}`: one device's running totals and where it
 *    is right now, for the people table and the live view.
 *
 * Batches go straight to Firestore, so the server never sees who sent them.
 * Once a visit the app also calls the `analyticsHello` function, which can:
 * it notes the device's address, roughly where that is, and whether the
 * browser looks driven by a man or a program.
 */

export const ANALYTICS_BATCHES = 'analyticsBatches';
export const ANALYTICS_DAILY = 'analyticsDaily';
export const ANALYTICS_MONTHLY = 'analyticsMonthly';
export const ANALYTICS_USERS = 'analyticsUsers';
/** A device heard from within this long counts as in the app right now. */
export const LIVE_WINDOW_MS = 5 * 60 * 1000;
export const ANALYTICS_VERSION = 1;

export type DeviceType = 'phone'|'tablet'|'desktop';
/** How the app is being run. */
export type AppMode = 'browser'|'installed'|'ios-app'|'android-app';

/** What we can tell about the device, each a short word fit for a tally. */
export interface AnalyticsDevice {
  type: DeviceType;
  /** "iOS", "Android", "macOS", "Windows", "Linux", "ChromeOS", "Other" */
  os: string;
  /** "Safari", "Chrome", "Firefox", "Edge", "Samsung Internet", "Other" */
  browser: string;
  /** Viewport width band: "Under 400", "400-599", "600-899", "900-1279", "1280+" */
  screen: string;
  /** The exact viewport, "390x844", kept on the batch and the user only. */
  size: string;
  app: AppMode;
  theme: 'light'|'dark';
}

export interface AnalyticsEvent {
  /** When, in ms since the epoch, by the device's clock. */
  t: number;
  /**
   * A page was opened, something on it was clicked, or (ping) he is still
   * there: sent once a minute while the app is in use, and never counted.
   */
  k: 'view'|'click'|'ping';
  /** The route as configured, "/pax/:name": what the totals are kept by. */
  p: string;
  /** The address itself, "/pax/stickshift". Views only. */
  u?: string;
  /** What was clicked: "Open challenge", "Link: /pax/:name". Clicks only. */
  l?: string;
}

/** One write from the app: a few seconds of one device's events. */
export interface AnalyticsBatch {
  v: number;
  /** A random id kept on the device: the same until its storage is cleared. */
  vid: string;
  /** A random id for this visit; a new one after 30 quiet minutes. */
  sid: string;
  /** The first batch of the visit, so visits can be counted. */
  first: boolean;
  /** The Firebase user, when signed in. Rules check it is the writer's own. */
  uid?: string;
  /** The PAX's F3 name, when known. */
  name?: string;
  /** How we know the name: really signed in, or self-chosen on the device. */
  src?: 'auth'|'chosen';
  dev: AnalyticsDevice;
  ev: AnalyticsEvent[];
}

/**
 * What a browser says about itself, sent once a visit to the
 * `analyticsHello` function, which weighs it: a program driving a browser
 * gives itself away here far more often than in its user agent's OS.
 */
export interface AnalyticsSignals {
  /** The whole user agent. */
  ua: string;
  /** `navigator.webdriver`: a program is driving the browser. */
  wd: boolean;
  /** "en-US,en" */
  langs: string;
  /** The device's own time zone, "America/Boise". */
  tz: string;
  cores: number;
  plugins: number;
  /** What draws its graphics: "ANGLE (Apple, Apple M2...)". */
  gl: string;
  /** The whole screen, and the browser's window: "1920x1080". */
  screen: string;
  outer: string;
  /** The site it came from, "google.com". */
  ref: string;
  app: AppMode;
}

/** Where a device called from, as the server saw it. */
export interface AnalyticsNet {
  ip: string;
  /** The address's own name, "crawl-66-249-66-1.googlebot.com", if any. */
  host: string;
  /** "US" */
  country: string;
  /** "ID" */
  region: string;
  /** "Boise" */
  city: string;
  /** ms since the epoch */
  at: number;
}

/** A man, a program, probably a program, or nothing to go on yet. */
export type BotVerdict = 'bot'|'likely'|'human'|'unsure';

export interface AnalyticsBot {
  verdict: BotVerdict;
  /** What it rests on, in plain words. */
  why: string[];
}

/** A tally by some short key. */
export type Tally = {[key: string]: number};

/** One day, added up. Every count is for that Boise calendar day. */
export interface AnalyticsDay {
  /** "2026-12-30" */
  day: string;
  views: number;
  clicks: number;
  /** Visits: a stretch of use with no gap over 30 minutes. */
  sessions: number;
  /** Distinct devices seen that day. */
  visitors: number;
  /** Of those, the ones whose PAX is known. */
  known: number;
  /** Views by configured route, "/pax/:name". */
  pages: Tally;
  /** Clicks by "route › label". */
  clicksBy: Tally;
  /** Views by hour of the day, "0" to "23". */
  hours: Tally;
  /** Views by weekday and hour, "0-6" for Sunday at 6am to "6-23". */
  grid: Tally;
  /** The five below count each device once a day, not each view. */
  device: Tally;
  os: Tally;
  browser: Tally;
  screen: Tally;
  app: Tally;
  theme: Tally;
}

/** One calendar month, added up: a day's shape under a "2026-12" id. */
export type AnalyticsMonth = Omit<AnalyticsDay, 'day'>&{month: string};

/** One device's running totals. A PAX on two devices is two of these. */
export interface AnalyticsUser {
  vid: string;
  uid?: string;
  name?: string;
  src?: 'auth'|'chosen';
  /** ms since the epoch */
  firstSeen: number;
  lastSeen: number;
  /** The route he was last on, "/pax/:name". */
  lastPage: string;
  /** The address he was last on, "/pax/stickshift". */
  lastPath?: string;
  /** The last thing he clicked, and when (ms). */
  lastAction?: string;
  lastActionAt?: number;
  views: number;
  clicks: number;
  sessions: number;
  dev: AnalyticsDevice;
  /** Views by day, "2026-12-30": 14. */
  days: Tally;
  /** Views by configured route, all time. */
  pages: Tally;
  /** The three below come from `analyticsHello`, once it has called. */
  net?: AnalyticsNet;
  sig?: AnalyticsSignals;
  bot?: AnalyticsBot;
  /** It has been tapped, typed at or had a mouse moved over it. */
  touched?: boolean;
}

/** The separator between the route and the label in a `clicksBy` key. */
export const CLICK_SEPARATOR = ' › ';
