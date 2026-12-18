import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import {boiseDay, EVENTS_COLLECTION, SITE, StoredEvent, TIME_ZONE}
  from "./events-slack";

/**
 * The region's events as a calendar feed a PAX subscribes to once, so they
 * show up in his own calendar and stay current. Hosting serves it at
 * f3boise.com/events.ics (see the rewrite in firebase.json).
 *
 * The old Google Calendar could be subscribed to directly; this is what
 * replaces that now the events live in Firestore.
 */

/** How far back the feed reaches, so last month doesn't vanish on a PAX. */
const HISTORY_DAYS = 365;
/** Calendar apps and the CDN may hold a copy this long. */
const CACHE_SECONDS = 900;

/** Mountain Time, for apps that don't know the zone by name. */
const VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  `TZID:${TIME_ZONE}`,
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:-0700",
  "TZOFFSETTO:-0600",
  "TZNAME:MDT",
  "DTSTART:19700308T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:-0600",
  "TZOFFSETTO:-0700",
  "TZNAME:MST",
  "DTSTART:19701101T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
  "END:STANDARD",
  "END:VTIMEZONE",
];

interface FeedEvent extends StoredEvent {
  link?: string;
  createdAt?: {toDate?: () => Date};
  updatedAt?: {toDate?: () => Date};
}

/**
 * A stored wall-clock time as a Date whose UTC fields hold that wall clock.
 * @param {string|undefined} value 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm'
 * @return {{date: Date, timed: boolean}|null} null when unreadable
 */
function parseWallClock(
  value: string | undefined): {date: Date; timed: boolean} | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/
    .exec(value ?? "");
  if (!match) return null;
  const date = new Date(Date.UTC(
    +match[1], +match[2] - 1, +match[3], +(match[4] ?? 0), +(match[5] ?? 0)));
  return {date, timed: !!match[4]};
}

/**
 * 20261205 or 20261205T071500 from a Date's UTC fields.
 * @param {Date} date The date
 * @param {boolean} timed Whether to include the time
 * @return {string} The compact form
 */
function compact(date: Date, timed: boolean): string {
  const iso = date.toISOString().replace(/[-:]/g, "");
  return timed ? iso.slice(0, 15) : iso.slice(0, 8);
}

/**
 * Escapes text for a calendar file.
 * @param {string} text Raw text
 * @return {string} Escaped text
 */
function escapeText(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n")
    .replace(/([,;])/g, "\\$1");
}

/**
 * Folds a line at 75 bytes, as the format asks, never splitting a character.
 * @param {string} line One unfolded content line
 * @return {string} The line, folded with CRLF + space
 */
function fold(line: string): string {
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    // continuation lines lose a byte to their leading space
    if (bytes + size > (parts.length ? 74 : 75)) {
      parts.push(current);
      current = "";
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

/**
 * One event as VEVENT lines, or nothing when its start is unreadable.
 * @param {string} id The event's document id
 * @param {FeedEvent} event The event
 * @param {string} now Fallback timestamp, already in UTC form
 * @return {string[]} Unfolded content lines
 */
function eventLines(id: string, event: FeedEvent, now: string): string[] {
  const start = parseWallClock(event.start);
  if (!start) return [];
  const allDay = !!event.allDay || !start.timed;
  const end = parseWallClock(event.end);

  let dtStart: string;
  let dtEnd: string;
  if (allDay) {
    // the stored end is the last day, inclusive; the file wants the day after
    const last = end && end.date > start.date ? end.date : start.date;
    const after = new Date(last);
    after.setUTCHours(0, 0, 0, 0);
    after.setUTCDate(after.getUTCDate() + 1);
    dtStart = `DTSTART;VALUE=DATE:${compact(start.date, false)}`;
    dtEnd = `DTEND;VALUE=DATE:${compact(after, false)}`;
  } else {
    const finish = end && end.date > start.date ?
      end.date : new Date(start.date.getTime() + 60 * 60 * 1000);
    dtStart = `DTSTART;TZID=${TIME_ZONE}:${compact(start.date, true)}`;
    dtEnd = `DTEND;TZID=${TIME_ZONE}:${compact(finish, true)}`;
  }

  const changed = event.updatedAt?.toDate?.() ?? event.createdAt?.toDate?.();
  const stamp = changed ? compact(changed, true) + "Z" : now;
  const page = `${SITE}/calendar?event=${encodeURIComponent(id)}`;
  const link = (event.link ?? "").trim();
  const description = [
    (event.description ?? "").trim(),
    link ? `More: ${link}` : "",
    page,
  ].filter(Boolean).join("\n\n");

  const lines = [
    "BEGIN:VEVENT",
    `UID:${id}@f3boise.com`,
    `DTSTAMP:${stamp}`,
    `LAST-MODIFIED:${stamp}`,
    dtStart,
    dtEnd,
    `SUMMARY:${escapeText((event.title || "Event").trim())}`,
  ];
  if (event.location?.trim()) {
    lines.push(`LOCATION:${escapeText(event.location.trim())}`);
  }
  lines.push(
    `DESCRIPTION:${escapeText(description)}`,
    `URL:${page}`,
    "END:VEVENT");
  return lines;
}

/**
 * The whole feed.
 * @param {Array<{id: string, event: FeedEvent}>} events What to list
 * @return {string} The calendar file
 */
export function buildFeed(
  events: Array<{id: string; event: FeedEvent}>): string {
  const now = compact(new Date(), true) + "Z";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//F3 Boise//Events//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:F3 Boise Events",
    "X-WR-CALDESC:Convergences\\, CSAUPs\\, 2nd F and service across F3 Boise",
    `X-WR-TIMEZONE:${TIME_ZONE}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...VTIMEZONE,
  ];
  for (const {id, event} of events) lines.push(...eventLines(id, event, now));
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** GET /events.ics: every event from the last year on. */
export const eventsFeed = functionsV1.https.onRequest(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.set("Allow", "GET, HEAD").status(405).send("Method Not Allowed");
    return;
  }
  const snapshot = await admin.firestore().collection(EVENTS_COLLECTION)
    .where("start", ">=", boiseDay(-HISTORY_DAYS))
    .orderBy("start", "asc")
    .get();
  const feed = buildFeed(snapshot.docs.map(
    (doc) => ({id: doc.id, event: doc.data() as FeedEvent})));

  res.set("Content-Type", "text/calendar; charset=utf-8");
  res.set("Content-Disposition", "inline; filename=\"f3-boise-events.ics\"");
  res.set(
    "Cache-Control",
    `public, max-age=${CACHE_SECONDS}, s-maxage=${CACHE_SECONDS}`);
  res.status(200).send(feed);
});
