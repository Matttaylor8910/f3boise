import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import OpenAI from "openai";

/**
 * Reads an event out of a picture (a screenshot of a Slack post, a flyer, a
 * text thread) so the Add an event form can be filled in from it. The PAX
 * still reads it over and saves it himself; nothing is written here.
 *
 * OPENAI_API_KEY lives in Secret Manager (the same key Dionysus uses):
 *   firebase functions:secrets:set OPENAI_API_KEY --project f3-boise
 */
const API_KEY_SECRET = "OPENAI_API_KEY";
/** The model Dionysus reads schedule pictures with. */
const MODEL = "gpt-4.1";
const TIME_ZONE = "America/Boise";
/** Scans one PAX can run in a day, so a stuck loop can't run up a bill. */
const DAILY_SCANS = 40;
const USAGE_COLLECTION = "eventScanUsage";
/** The app shrinks pictures well under this before sending them. */
const MAX_IMAGE_BASE64 = 6 * 1024 * 1024;
const MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const CATEGORIES = ["fitness", "fellowship", "faith", "service", "other"];

/** What the form gets back; every field is '' (or false) when unknown. */
export interface ScannedEvent {
  /** False when the picture isn't about an event at all. */
  isEvent: boolean;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** YYYY-MM-DD, only when it runs past the first day. */
  endDate: string;
  /** HH:mm, 24-hour. */
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string;
  link: string;
  category: string;
  description: string;
}

const EVENT_SCHEMA = {
  type: "object",
  properties: {
    isEvent: {
      type: "boolean",
      description: "Whether the picture describes an event to attend.",
    },
    title: {type: "string"},
    date: {type: "string", description: "First day, YYYY-MM-DD, or ''."},
    endDate: {
      type: "string",
      description: "Last day, YYYY-MM-DD, only for a multi-day event.",
    },
    startTime: {type: "string", description: "HH:mm in 24-hour time, or ''."},
    endTime: {type: "string", description: "HH:mm in 24-hour time, or ''."},
    allDay: {type: "boolean"},
    location: {type: "string"},
    link: {type: "string"},
    category: {type: "string", enum: [...CATEGORIES, ""]},
    description: {type: "string"},
  },
  required: [
    "isEvent", "title", "date", "endDate", "startTime", "endTime", "allDay",
    "location", "link", "category", "description",
  ],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `You fill in a calendar form for F3 Boise, a men's \
workout and fellowship group, from a picture someone pasted: usually a \
screenshot of a Slack post, sometimes a flyer or a text thread. A PAX (a \
member) will read what you return and correct it before saving, so a blank \
field is better than a guess: he can see a blank, but may not catch a \
plausible wrong value.

Return these fields, using "" for anything the picture doesn't say:

- isEvent: false if the picture isn't announcing something to attend. Leave \
the rest blank in that case.
- title: the event's name as written, without emoji or decoration.
- date: the first day, as YYYY-MM-DD. Pictures rarely give a year; pick the \
next time that date comes around on or after today. If a weekday is given, \
make sure the date you choose falls on it.
- endDate: the last day, only when the event runs more than one day.
- startTime, endTime: 24-hour HH:mm. The start is when the event itself \
begins; an earlier "doors open" or "arrive by" time belongs in the \
description. Leave endTime blank unless an end is stated.
- allDay: true only when it's a whole-day or multi-day event with no start \
time.
- location: the place as named (a park, a business, an address). Leave it \
blank when the place is private or still to be announced, e.g. "my house, \
address to follow".
- link: a full https:// URL shown in the picture, such as a sign-up page.
- category: fitness (workouts, rucks, races, CSAUPs, convergences), \
fellowship (2nd F: socials, meals, game nights, anything "F2"), faith \
(3rd F: studies, prayer, QSource), service (volunteering, giving, drives), \
or other. Blank if it isn't clear.
- description: everything else worth knowing, in plain text with no \
markdown: what to bring, cost, who it's for, how to commit ("HC" means to \
commit to coming), who is hosting. Keep the writer's own wording and tone \
where you can. Put each list item on its own line starting with "- ". \
Nothing the writer said should be lost: an earlier "doors open" or "arrive \
by" time goes here as its own line, since the form has no field for it. \
Don't repeat the title, the date or the start time itself, and leave out \
reactions, reply counts and other chrome from the app the screenshot was \
taken in. If the poster's name is visible and he is the host, say so (for \
example "Hosted by Axe.").`;

/**
 * Today in Boise, for working out which year a bare date means.
 * @return {string} e.g. "Friday, December 4, 2026 (2026-12-04)"
 */
function todayInBoise(): string {
  const now = new Date();
  const long = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE, weekday: "long", month: "long", day: "numeric",
    year: "numeric",
  }).format(now);
  const iso = new Intl.DateTimeFormat("en-CA", {timeZone: TIME_ZONE})
    .format(now);
  return `${long} (${iso})`;
}

/**
 * Counts this scan against the PAX's day, refusing once he's over.
 * @param {string} uid The caller
 * @return {Promise<void>}
 */
async function countScan(uid: string): Promise<void> {
  const day = new Intl.DateTimeFormat("en-CA", {timeZone: TIME_ZONE})
    .format(new Date());
  const ref = admin.firestore().collection(USAGE_COLLECTION).doc(uid);
  await admin.firestore().runTransaction(async (transaction) => {
    const data = (await transaction.get(ref)).data();
    const count = data?.["day"] === day ? Number(data?.["count"]) || 0 : 0;
    if (count >= DAILY_SCANS) {
      throw new functionsV1.https.HttpsError(
        "resource-exhausted",
        "That's the limit on pictures for one day.");
    }
    transaction.set(ref, {day, count: count + 1});
  });
}

/**
 * Keeps only what the form can use, whatever came back.
 * @param {Record<string, unknown>} raw The model's JSON
 * @return {ScannedEvent} The cleaned-up event
 */
function tidy(raw: Record<string, unknown>): ScannedEvent {
  const text = (key: string, max: number) =>
    (typeof raw[key] === "string" ? raw[key] as string : "")
      .trim().slice(0, max);
  const matching = (key: string, pattern: RegExp) => {
    const value = text(key, 20);
    return pattern.test(value) ? value : "";
  };
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  const date = matching("date", day);
  const endDate = matching("endDate", day);
  const link = text("link", 500);
  const category = text("category", 20);
  return {
    isEvent: raw["isEvent"] === true,
    title: text("title", 140),
    date,
    endDate: date && endDate > date ? endDate : "",
    startTime: matching("startTime", time),
    endTime: matching("endTime", time),
    allDay: raw["allDay"] === true,
    location: text("location", 300),
    link: /^https?:\/\//i.test(link) ? link : "",
    category: CATEGORIES.includes(category) ? category : "",
    description: text("description", 5000),
  };
}

/**
 * Asks the model for the event in a picture.
 * @param {string} apiKey The OpenAI key
 * @param {string} image The picture, base64
 * @param {string} mediaType Its MIME type
 * @return {Promise<ScannedEvent>} What the picture says
 */
export async function readEvent(
  apiKey: string, image: string, mediaType: string): Promise<ScannedEvent> {
  const HttpsError = functionsV1.https.HttpsError;
  const client = new OpenAI({apiKey});
  let completion: OpenAI.Chat.Completions.ChatCompletion;
  try {
    completion = await client.chat.completions.create({
      model: MODEL,
      max_tokens: 2000,
      temperature: 0,
      response_format: {
        type: "json_schema",
        json_schema: {name: "event", strict: true, schema: EVENT_SCHEMA},
      },
      messages: [
        {role: "system", content: SYSTEM_PROMPT},
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Today is ${todayInBoise()}. Fill in the event form ` +
                "from this picture.",
            },
            {
              type: "image_url",
              image_url: {
                url: `data:${mediaType};base64,${image}`,
                detail: "high",
              },
            },
          ],
        },
      ],
    });
  } catch (error) {
    if (error instanceof OpenAI.RateLimitError) {
      throw new HttpsError(
        "resource-exhausted", "Too busy to read that right now. Try again.");
    }
    if (error instanceof OpenAI.BadRequestError) {
      functionsV1.logger.warn("Scan rejected", {message: error.message});
      throw new HttpsError(
        "invalid-argument", "That picture couldn't be read. Try another.");
    }
    functionsV1.logger.error("Scan failed", error);
    throw new HttpsError(
      "unavailable", "Couldn't read that right now. Try again.");
  }

  const choice = completion.choices[0];
  const text = choice?.message?.content;
  if (choice?.finish_reason !== "stop" || !text) {
    functionsV1.logger.warn("Scan gave no answer", {
      finishReason: choice?.finish_reason,
      refusal: choice?.message?.refusal,
    });
    throw new HttpsError(
      "unavailable", "Couldn't make an event out of that picture.");
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpsError(
      "unavailable", "Couldn't make an event out of that picture.");
  }
  functionsV1.logger.info("Scanned an event picture", {
    model: completion.model,
    inputTokens: completion.usage?.prompt_tokens,
    outputTokens: completion.usage?.completion_tokens,
  });
  return tidy(parsed);
}

/** A confirmed PAX pasted a picture into the Add an event form. */
export const scanEventImage = functionsV1
  .runWith({secrets: [API_KEY_SECRET], timeoutSeconds: 120, memory: "512MB"})
  .https.onCall(async (data, context): Promise<ScannedEvent> => {
    const HttpsError = functionsV1.https.HttpsError;
    // each scan costs money, so it's for PAX who are in: a confirmed
    // email, or a man invited by phone (see invites.ts)
    const token = context.auth?.token;
    if (!context.auth ||
        (!token?.email_verified && token?.["member"] !== true)) {
      throw new HttpsError(
        "permission-denied",
        "Sign in to fill an event in from a picture.");
    }
    const image = data?.image;
    const mediaType = data?.mediaType;
    if (typeof image !== "string" || !image ||
        image.length > MAX_IMAGE_BASE64 || !MEDIA_TYPES.includes(mediaType)) {
      throw new HttpsError(
        "invalid-argument", "That picture couldn't be read. Try another.");
    }
    const apiKey = (process.env[API_KEY_SECRET] ?? "").trim();
    if (!apiKey.startsWith("sk-")) {
      functionsV1.logger.error(`${API_KEY_SECRET} is not set`);
      throw new HttpsError(
        "failed-precondition",
        "Reading pictures isn't set up yet.");
    }
    await countScan(context.auth.uid);
    return readEvent(apiKey, image, mediaType);
  });
