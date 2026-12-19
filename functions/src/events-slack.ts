import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";

/**
 * Region events in Slack, taking over from the Apps Script that read the old
 * Google Calendar: a digest of what's coming every Monday morning, and a
 * post whenever a PAX adds an event in the app.
 *
 * Both post to SLACK_EVENTS_CHANNEL, or #events when that isn't set.
 *
 * SLACK_EVENTS_TOKEN (Secret Manager) is the incoming webhook the old script
 * used ("F3 Boise Calendar"). It is the older kind, which takes the channel,
 * name and :f3: icon below as given; left to itself it posts to
 * #bot-playground. A webhook made inside a Slack app ignores all three and
 * posts only where it was installed. A bot token works too, but shows that
 * name and icon only if its app has the chat:write.customize scope, and the
 * app has to be in the channel or hold chat:write.public.
 */
const SLACK_SECRET = "SLACK_EVENTS_TOKEN";
const BOT_NAME = "F3 Boise Events";
const BOT_ICON = ":f3:";
/** Where posts go when SLACK_EVENTS_CHANNEL doesn't say. */
const DEFAULT_CHANNEL = "#events";
export const SITE = "https://f3boise.com";
export const TIME_ZONE = "America/Boise";
export const EVENTS_COLLECTION = "events";
/** "The next few weeks" in the Monday digest; the old script used 31 too. */
const DIGEST_DAYS = 31;
/** Keeps one long write-up from burying the rest of the digest. */
const MAX_DESCRIPTION = 1200;

export interface StoredEvent {
  title?: string;
  description?: string;
  location?: string;
  /** 'YYYY-MM-DDTHH:mm', or 'YYYY-MM-DD' for an all-day event. */
  start?: string;
  end?: string;
  allDay?: boolean;
  source?: string;
  /** The poster unchecked "Post it to #events in Slack". */
  skipSlack?: boolean;
}

/**
 * Today's date in Boise, shifted by a number of days.
 * @param {number} offsetDays Days from today
 * @return {string} YYYY-MM-DD
 */
export function boiseDay(offsetDays = 0): string {
  const today = new Intl.DateTimeFormat("en-CA", {timeZone: TIME_ZONE})
    .format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

/**
 * "Saturday, December 5 · 7:15am" from an event's stored wall-clock start.
 * @param {StoredEvent} event The event
 * @return {string} The line, or '' when the start is unreadable
 */
function whenLine(event: StoredEvent): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/
    .exec(event.start ?? "");
  if (!match) return "";
  // the stored time is already Boise wall-clock, so format it as UTC
  const date = new Date(Date.UTC(
    +match[1], +match[2] - 1, +match[3], +(match[4] ?? 0), +(match[5] ?? 0)));
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC", weekday: "long", month: "long", day: "numeric",
  }).format(date);
  if (event.allDay || !match[4]) return day;
  const hour = date.getUTCHours();
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${day}⋅${hour % 12 || 12}:${minutes}${hour < 12 ? "am" : "pm"}`;
}

/**
 * Escapes the three characters Slack treats as markup.
 * @param {string} text Raw text
 * @return {string} Text safe to put in a message
 */
function escape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * One event as a quoted block, the way the old calendar script wrote them:
 * linked title, when, where, then the write-up.
 * @param {string} id The event's document id
 * @param {StoredEvent} event The event
 * @return {string} Slack mrkdwn
 */
function eventBlock(id: string, event: StoredEvent): string {
  const link = `${SITE}/calendar?event=${encodeURIComponent(id)}`;
  const title = escape((event.title || "Event").trim());
  const lines = [`*<${link}|${title}>*`];
  const when = whenLine(event);
  if (when) lines.push(when);
  if (event.location) lines.push(escape(event.location.trim()));

  let description = (event.description ?? "").trim();
  if (description.length > MAX_DESCRIPTION) {
    description = description.slice(0, MAX_DESCRIPTION).trimEnd() + "…";
  }
  if (description) lines.push("", ...escape(description).split(/\r?\n/));
  return lines.map((line) => `> ${line}`).join("\n");
}

/**
 * Posts to Slack: the lead line, the events, and the two links underneath.
 * @param {string} lead The line above the events
 * @param {string[]} blocks One quoted block per event
 * @return {Promise<void>}
 */
async function postToSlack(lead: string, blocks: string[]): Promise<void> {
  const secret = (process.env[SLACK_SECRET] ?? "").trim();
  if (!secret) throw new Error(`${SLACK_SECRET} is not set`);

  const links = `<${SITE}/calendar?new=1|Add new event> | ` +
    `<${SITE}/calendar|See all events>`;
  const channel =
    (process.env.SLACK_EVENTS_CHANNEL ?? "").trim() || DEFAULT_CHANNEL;
  const message = {
    text: [lead, ...blocks, links].join("\n\n"),
    // the webhook's own channel is #bot-playground; it posts where it's told
    channel,
    username: BOT_NAME,
    icon_emoji: BOT_ICON,
    unfurl_links: false,
    unfurl_media: false,
  };

  if (secret.startsWith("https://")) {
    const response = await fetch(secret, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(message),
    });
    if (!response.ok) {
      // Slack says why in the body: no_service, channel_is_archived, ...
      const reason = (await response.text()).slice(0, 200);
      throw new Error(
        `Slack webhook answered ${response.status} for ${channel}: ` +
        reason);
    }
    return;
  }

  const response = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Authorization": `Bearer ${secret}`,
    },
    body: JSON.stringify(message),
  });
  const result = await response.json() as {ok: boolean; error?: string};
  if (!result.ok) {
    throw new Error(
      `Slack refused the post to ${channel}: ${result.error}`);
  }
}

/** Monday morning: what's on the calendar for the next few weeks. */
export const postEventsDigest = functionsV1
  .runWith({secrets: [SLACK_SECRET]})
  .pubsub.schedule("every monday 04:15")
  .timeZone(TIME_ZONE)
  .onRun(async () => {
    const snapshot = await admin.firestore().collection(EVENTS_COLLECTION)
      .where("start", ">=", boiseDay())
      // "" sorts after any time on the last day
      .where("start", "<=", boiseDay(DIGEST_DAYS) + "")
      .orderBy("start", "asc")
      .get();
    // a quiet stretch gets no post at all
    if (snapshot.empty) return;

    const count = snapshot.size;
    const text = count === 1 ?
      "There is *1 event* in the next few weeks:" :
      `There are *${count} events* in the next few weeks:`;
    await postToSlack(
      text,
      snapshot.docs.map(
        (doc) => eventBlock(doc.id, doc.data() as StoredEvent)));
    functionsV1.logger.info(`Posted the events digest (${count})`);
  });

/** A PAX added an event in the app. */
export const postNewEvent = functionsV1
  .runWith({secrets: [SLACK_SECRET]})
  .firestore.document(`${EVENTS_COLLECTION}/{eventId}`)
  .onCreate(async (snapshot) => {
    const event = snapshot.data() as StoredEvent;
    // the history imported from the old calendar is not news
    if (event.source === "gcal") return;
    // nor is something logged after the fact
    if ((event.end ?? event.start ?? "").slice(0, 10) < boiseDay()) return;
    // nor something the poster says #events has heard about already
    if (event.skipSlack) return;

    await postToSlack(
      "A *new event* has been created:",
      [eventBlock(snapshot.id, event)]);
    functionsV1.logger.info(`Posted new event ${snapshot.id}`);
  });
