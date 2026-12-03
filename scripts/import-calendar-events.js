/**
 * Brings the F3 Boise Google Calendar into the app's `events` collection.
 *
 * The calendar page used to embed that Google Calendar; events now live in
 * Firestore (see src/app/services/events.service.ts). This reads the
 * calendar's public feed and writes one document per event, keyed by the
 * calendar's own event id, so running it again updates rather than
 * duplicates. Events added or edited in the app are never touched.
 *
 *   node scripts/import-calendar-events.js            # dry run: print only
 *   node scripts/import-calendar-events.js --write    # write to Firestore
 *   node scripts/import-calendar-events.js --write --since 2026-01-01
 *   node scripts/import-calendar-events.js --file export.ics   # a calendar export instead of the live feed
 *
 * Writing needs credentials for the f3-boise project
 * (`gcloud auth application-default login`), or FIRESTORE_EMULATOR_HOST set
 * to write to the local emulator instead.
 */
const https = require('https');
const path = require('path');

const CALENDAR_ID =
    'dd96ac269864bc93e3d03b714fb43cb36cebf781834c65300d86e38550110876@group.calendar.google.com';
const FEED_URL = `https://calendar.google.com/calendar/ical/${
    encodeURIComponent(CALENDAR_ID)}/public/basic.ics`;
const ZONE = 'America/Boise';
const PROJECT = 'f3-boise';

const args = process.argv.slice(2);
const write = args.includes('--write');
const sinceIndex = args.indexOf('--since');
const since = sinceIndex >= 0 ? args[sinceIndex + 1] : '';
const fileIndex = args.indexOf('--file');
const file = fileIndex >= 0 ? args[fileIndex + 1] : '';

function fetchText(url) {
  return new Promise((resolve, reject) => {
    https
        .get(url, res => {
          if (res.statusCode !== 200) {
            reject(new Error(`Calendar feed answered ${res.statusCode}`));
            return;
          }
          let body = '';
          res.setEncoding('utf8');
          res.on('data', chunk => body += chunk);
          res.on('end', () => resolve(body));
        })
        .on('error', reject);
  });
}

/** Feed lines, with folded continuation lines joined back up. */
function unfold(text) {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function unescapeText(value) {
  return value.replace(/\\n/gi, '\n')
      .replace(/\\([,;\\])/g, '$1');
}

/** Google lets people paste rich text into descriptions; keep the words. */
function plainText(value) {
  return value.replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li)>/gi, '\n')
      .replace(/<a\s[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi,
               (_, href, label) => {
                 const text = label.replace(/<[^>]+>/g, '').trim();
                 return !text || text === href ? href : `${text} (${href})`;
               })
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, '\'')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
}

const boiseParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** A UTC instant as Boise wall-clock 'YYYY-MM-DDTHH:mm'. */
function toBoise(date) {
  const parts = {};
  for (const part of boiseParts.formatToParts(date)) {
    parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${
      parts.minute}`;
}

/**
 * A DTSTART / DTEND value as our wall-clock string. `params` is the bit
 * between the property name and the colon (";VALUE=DATE", ";TZID=...").
 */
function parseDate(params, value) {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, utc] = m;
  if (h === undefined) return {allDay: true, value: `${y}-${mo}-${d}`};
  if (utc) {
    return {
      allDay: false,
      value: toBoise(new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s))),
    };
  }
  // A local time with a zone name: everything on this calendar is Mountain
  // time, so the wall clock is already right.
  const zone = (params.match(/TZID=([^;:]+)/) || [])[1];
  if (zone && !/Boise|Denver|Mountain/i.test(zone)) {
    console.warn(`  ! ${zone} time kept as written: ${value}`);
  }
  return {allDay: false, value: `${y}-${mo}-${d}T${h}:${mi}`};
}

function dayBefore(day) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** A first guess at the kind of event, from its name and description. */
function guessCategory(text) {
  const t = text.toLowerCase();
  if (/\b(service|serve|giving|donat|food bank|rescue mission|volunteer|charity|toy drive|blood drive|clean ?up)/.test(t)) {
    return 'service';
  }
  if (/\b(3rd f|third f|q ?source|bible|prayer|faith|devotion|whetstone)/.test(t)) {
    return 'faith';
  }
  if (/\b(2nd f|second f|lunch|dinner|bbq|barbe|picnic|party|happy hour|coffee|social|family|golf|bowl|camp ?out|christmas party|potluck|game night|poker|cornhole|brew)/.test(t)) {
    return 'fellowship';
  }
  if (/\b(convergence|csaup|ruck|race|run|5k|10k|marathon|relay|murph|gte|grow ?ruck|spartan|hike|climb|beatdown|workout|launch|anniversary|iron ?pax|challenge)/.test(t)) {
    return 'fitness';
  }
  return 'other';
}

function parseEvents(text) {
  const events = [];
  let current = null;
  for (const line of unfold(text)) {
    if (line === 'BEGIN:VEVENT') {
      current = {};
    } else if (line === 'END:VEVENT') {
      if (current) events.push(current);
      current = null;
    } else if (current) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const head = line.slice(0, colon);
      const semi = head.indexOf(';');
      const name = semi < 0 ? head : head.slice(0, semi);
      const params = semi < 0 ? '' : head.slice(semi);
      current[name] = {params, value: line.slice(colon + 1)};
    }
  }
  return events;
}

function toDoc(raw) {
  if (!raw.UID || !raw.DTSTART || !raw.SUMMARY) return null;
  if (raw.STATUS && raw.STATUS.value === 'CANCELLED') return null;
  if (raw.RRULE) {
    console.warn(`  ! repeating event imported once: ${raw.SUMMARY.value}`);
  }

  const start = parseDate(raw.DTSTART.params, raw.DTSTART.value);
  if (!start) return null;
  const end = raw.DTEND ? parseDate(raw.DTEND.params, raw.DTEND.value) : null;

  const title = unescapeText(raw.SUMMARY.value).trim();
  const description =
      raw.DESCRIPTION ? plainText(unescapeText(raw.DESCRIPTION.value)) : '';
  const location =
      raw.LOCATION ? unescapeText(raw.LOCATION.value).trim() : '';

  const doc = {
    title: title.slice(0, 140),
    start: start.value,
    allDay: start.allDay,
    category: guessCategory(`${title} ${description}`),
    createdBy: 'gcal',
    source: 'gcal',
  };
  if (end) {
    // an all-day event's end is the morning after its last day
    const last = start.allDay ? dayBefore(end.value) : end.value;
    if (last > start.value) doc.end = last;
  }
  if (description) doc.description = description;
  if (location) doc.location = location;

  const id = 'gcal_' + raw.UID.value.replace(/@.*$/, '').replace(/[^\w-]/g, '_');
  return {id, doc};
}

const REST =
    `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

async function rest(pathAndQuery, token, body) {
  const res = await fetch(REST + pathAndQuery, {
    method: 'POST',
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(json.error || json));
  return json;
}

/** The same write as the admin path below, with a plain OAuth token. */
async function writeOverRest(events, token) {
  // Leave alone anything a PAX has edited in the app since it was imported
  const existing = await rest(':runQuery', token, {
    structuredQuery: {
      from: [{collectionId: 'events'}],
      where: {fieldFilter: {field: {fieldPath: 'source'}, op: 'EQUAL', value: {stringValue: 'gcal'}}},
      select: {fields: [{fieldPath: 'updatedAt'}]},
    },
  });
  const edited = new Set();
  for (const row of existing) {
    if (row.document && row.document.fields && row.document.fields.updatedAt) {
      edited.add(row.document.name.split('/').pop());
    }
  }

  const toValue = v => typeof v === 'boolean' ? {booleanValue: v} : {stringValue: v};
  const todo = events.filter(e => !edited.has(e.id));
  for (let i = 0; i < todo.length; i += 400) {
    const writes = todo.slice(i, i + 400).map(({id, doc}) => ({
      update: {
        name: `projects/${PROJECT}/databases/(default)/documents/events/${id}`,
        fields: Object.fromEntries(
            Object.entries(doc).map(([k, v]) => [k, toValue(v)])),
      },
      updateTransforms: [{fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME'}],
    }));
    await rest(':commit', token, {writes});
  }
  console.log(`\nWrote ${todo.length} events to ${PROJECT}${
      edited.size ? `, left ${edited.size} edited in the app alone` : ''}.`);
}

async function main() {
  console.log(file ? `Reading ${path.basename(file)}…` :
                     'Reading the F3 Boise Google Calendar…');
  const text = file ? require('fs').readFileSync(file, 'utf8') :
                      await fetchText(FEED_URL);
  const raw = parseEvents(text);
  let events = raw.map(toDoc).filter(Boolean);
  if (since) events = events.filter(e => e.doc.start >= since);
  events.sort((a, b) => a.doc.start.localeCompare(b.doc.start));

  const today = toBoise(new Date()).slice(0, 10);
  const upcoming = events.filter(e => (e.doc.end || e.doc.start) >= today);
  console.log(`${events.length} events (${upcoming.length} still ahead), ${
      raw.length - events.length} skipped`);
  for (const {doc} of upcoming) {
    console.log(`  ${doc.start.padEnd(16)}  ${doc.category.padEnd(10)}  ${
        doc.title}${doc.location ? '  @ ' + doc.location : ''}`);
  }

  if (!write) {
    console.log('\nDry run. Add --write to save these to Firestore.');
    return;
  }

  // GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token) writes over
  // the REST API, for when application-default credentials aren't set up
  if (process.env.GOOGLE_OAUTH_ACCESS_TOKEN) {
    await writeOverRest(events, process.env.GOOGLE_OAUTH_ACCESS_TOKEN);
    return;
  }

  // firebase-admin is installed for the Cloud Functions
  const admin = require(path.join(
      __dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
  admin.initializeApp({projectId: PROJECT});
  const db = admin.firestore();
  const collection = db.collection('events');

  // Leave alone anything a PAX has edited in the app since it was imported
  const edited = new Set();
  const existing = await collection.where('source', '==', 'gcal').get();
  existing.forEach(snap => {
    if (snap.get('updatedAt')) edited.add(snap.id);
  });

  let written = 0;
  for (let i = 0; i < events.length; i += 400) {
    const batch = db.batch();
    for (const {id, doc} of events.slice(i, i + 400)) {
      if (edited.has(id)) continue;
      batch.set(collection.doc(id), {
        ...doc,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      written++;
    }
    await batch.commit();
  }
  const target = process.env.FIRESTORE_EMULATOR_HOST ?
      `the emulator (${process.env.FIRESTORE_EMULATOR_HOST})` :
      PROJECT;
  console.log(`\nWrote ${written} events to ${target}${
      edited.size ? `, left ${edited.size} edited in the app alone` : ''}.`);
}

main().catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
