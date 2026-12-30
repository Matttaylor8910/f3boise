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
}

/** The separator between the route and the label in a `clicksBy` key. */
export const CLICK_SEPARATOR = ' › ';
