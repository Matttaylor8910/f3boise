#!/usr/bin/env node
// Sends each man who posted this year a Slack DM with the link to his
// Beatdown Breakdown.
//
//   node scripts/slack-breakdown-dm.js                 dry run: who would get it, and what it says
//   node scripts/slack-breakdown-dm.js --to backslash  really send, to the named men only (comma separated)
//   node scripts/slack-breakdown-dm.js --send          really send, to every man on the list
//
//   --skip deepdish,backslash   leave these men out of a --send (they already have theirs)
//   --year 2026   the year (default: this year)
//   --min 1       fewest posts in the year to be on the list (default 1)
//   --as "Beatdown Breakdown"   the name the DM shows as coming from
//   --icon <image url>          the picture beside it
//
// --as and --icon only take when the bot has Slack's chat:write.customize
// scope. Without it Slack sends the DM under the bot's own name and picture,
// and the script says so.
//
// Nothing is sent without --to or --send.
//
// The DM comes from the workspace's bot (the token with chat:write), not
// from a person: a bot may DM any member, and each man sees it under Apps.
// The token is never in this repo. Set SLACK_BOT_TOKEN, or the script looks
// for ~/dev/slack/constants.js (token).
//
// Each man's link is his alone: it ends in a long random token that lets
// him put his own phone number on his F3 Boise account (the app asks for
// the number, texts a code, and he is in). The script writes whose it is to
// Firestore as it sends, at phoneLinkTokens/<sha256 of the token>; the
// token itself goes in his DM and nowhere else. A new send to the same man
// replaces his token, so the older link stops working. That write needs
// Google credentials:
//   GOOGLE_APPLICATION_CREDENTIALS=~/.config/firebase/<you>_application_default_credentials.json
// With --no-token every man gets the plain link and signs in the usual way.
//
// Every man it sends to is written to a ledger in the home folder, so a
// second run, or one that picks up after a failure, never messages a man
// twice. --to ignores the ledger, for testing on yourself.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const SEND_ALL = flag('--send');
const ONLY = (value('--to') || '')
                 .split(',')
                 .map(name => name.trim().toLowerCase())
                 .filter(Boolean);
const SKIP = (value('--skip') || '')
                 .split(',')
                 .map(name => name.trim().toLowerCase())
                 .filter(Boolean);
const YEAR = Number(value('--year') || new Date().getFullYear());
const MIN_POSTS = Number(value('--min') || 1);
const AS = value('--as');
const ICON = value('--icon');
const TOKENS = !flag('--no-token');
/** How long a man has to use his link. */
const TOKEN_DAYS = 30;

const STATS = 'https://f3-scraper-rs.fly.dev';
// ngsw-bypass makes the site's service worker step aside for this one
// load, so a man who last opened the site weeks ago gets today's app and
// not the copy his browser kept. Without it an old copy would open, and
// that one knows nothing about his token.
const LINK = `https://f3boise.com/${YEAR}?ngsw-bypass=true`;
const LEDGER =
    path.join(os.homedir(), `.f3boise-breakdown-dm-${YEAR}.json`);
/** Slack allows about one message a second to different people. */
const PAUSE_MS = 1200;

/** What a man is sent. Edit the words here. `link` is his own. */
function message(man, link = `${LINK}&k=<his own token>`) {
  const posts = `${man.posts} ${man.posts === 1 ? 'post' : 'posts'}`;
  const qs = man.qs ? ` and ${man.qs} ${man.qs === 1 ? 'Q' : 'Qs'}` : '';
  return `${man.shown}, your ${YEAR} Beatdown Breakdown is ready. ` +
      `${posts}${qs} this year, and the story of how you got there:\n` +
      `${link}\n` +
      (TOKENS ?
           'That link is yours alone, so keep it to yourself: punch in ' +
               'your phone number when it asks and you\'re in.' :
           'Sign in with your phone number to see yours.');
}

function botToken() {
  if (process.env.SLACK_BOT_TOKEN) return process.env.SLACK_BOT_TOKEN;
  const local = path.join(os.homedir(), 'dev/slack/constants.js');
  if (fs.existsSync(local)) return require(local).token;
  throw new Error('Set SLACK_BOT_TOKEN');
}
const TOKEN = botToken();

async function slack(method, params, post = false) {
  for (;;) {
    const res = post ?
        await fetch(`https://slack.com/api/${method}`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${TOKEN}`,
            'Content-Type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify(params),
        }) :
        await fetch(
            `https://slack.com/api/${method}?${new URLSearchParams(params)}`,
            {headers: {Authorization: `Bearer ${TOKEN}`}});
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') || 5);
      await new Promise(done => setTimeout(done, wait * 1000));
      continue;
    }
    return res.json();
  }
}

let firestore;
/** Firestore, reached only when a token has to be written. */
function tokenStore() {
  if (!firestore) {
    const admin = require('../functions/node_modules/firebase-admin');
    admin.initializeApp({projectId: 'f3-boise'});
    firestore = admin.firestore();
  }
  return firestore.collection('phoneLinkTokens');
}

/**
 * Make this man's link: a fresh token for the address, and whose it is on
 * record under the token's hash for the app to look up.
 */
async function ownLink(man) {
  if (!TOKENS) return LINK;
  const token = crypto.randomBytes(32).toString('base64url');
  const admin = require('../functions/node_modules/firebase-admin');
  const store = tokenStore();
  const older = await store.where('email', '==', man.email).get();
  const batch = store.firestore.batch();
  for (const doc of older.docs) {
    if (!doc.get('usedAt')) batch.delete(doc.ref);
  }
  batch.set(
      store.doc(crypto.createHash('sha256').update(token).digest('hex')), {
        email: man.email,
        paxName: man.name,
        slackId: man.slackId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expiresAt: admin.firestore.Timestamp.fromMillis(
            Date.now() + TOKEN_DAYS * 24 * 60 * 60 * 1000),
      });
  await batch.commit();
  return `${LINK}&k=${token}`;
}

async function stats(route) {
  const res = await fetch(STATS + route);
  if (!res.ok) throw new Error(`${route} answered ${res.status}`);
  return res.json();
}

const key = name => String(name || '').replace(/\s+/g, ' ').trim().toLowerCase();
const shown = name =>
    name.split(/([ -])/).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('');

/** Every member of the workspace who can still be messaged, by Slack id. */
async function liveMembers() {
  const live = new Set();
  let cursor = '';
  do {
    const page = await slack('users.list', {limit: 200, cursor});
    if (!page.ok) throw new Error(`users.list: ${page.error}`);
    for (const member of page.members) {
      if (!member.deleted && !member.is_bot && member.id !== 'USLACKBOT') {
        live.add(member.id);
      }
    }
    cursor = page.response_metadata?.next_cursor || '';
  } while (cursor);
  return live;
}

(async () => {
  const [backblasts, doubleDowns, roster, live, who] = await Promise.all([
    stats('/back_blasts/all'),
    stats('/double_downs/all').catch(() => []),
    stats('/pax/all'),
    liveMembers(),
    slack('auth.test', {}),
  ]);
  if (!who.ok) throw new Error(`Slack refused the token: ${who.error}`);

  // posts and Qs for the year, by name
  const men = new Map();
  for (const bb of [...backblasts, ...doubleDowns]) {
    if (!String(bb.date).startsWith(String(YEAR))) continue;
    const qs = new Set((bb.qs || []).map(key));
    for (const name of new Set([...(bb.pax || []), ...(bb.qs || [])].map(key))) {
      if (!name) continue;
      const man = men.get(name) || {name, shown: shown(name), posts: 0, qs: 0};
      man.posts++;
      if (qs.has(name)) man.qs++;
      men.set(name, man);
    }
  }

  // a name is only good for a DM when exactly one Slack account carries it
  const ids = new Map();
  const emails = new Map();
  for (const pax of roster) {
    const name = key(pax.name);
    ids.set(name, [...(ids.get(name) || []), pax.id]);
    if (pax.email) emails.set(pax.id, String(pax.email).toLowerCase().trim());
  }

  const list = [];
  const skipped =
      {few: 0, noSlack: [], twoAccounts: [], leftSlack: [], noEmail: []};
  for (const man of [...men.values()].sort((a, b) => b.posts - a.posts)) {
    if (man.posts < MIN_POSTS) {
      skipped.few++;
      continue;
    }
    const found = ids.get(man.name) || [];
    if (found.length === 0) {
      skipped.noSlack.push(man.shown);
    } else if (found.length > 1) {
      skipped.twoAccounts.push(man.shown);
    } else if (!live.has(found[0])) {
      skipped.leftSlack.push(man.shown);
    } else if (TOKENS && !emails.get(found[0])) {
      skipped.noEmail.push(man.shown);
    } else {
      list.push({...man, slackId: found[0], email: emails.get(found[0])});
    }
  }

  const ledger =
      fs.existsSync(LEDGER) ? JSON.parse(fs.readFileSync(LEDGER, 'utf8')) : {};
  const targets = ONLY.length ?
      list.filter(man => ONLY.includes(man.name)) :
      list.filter(man => !ledger[man.slackId] && !SKIP.includes(man.name));

  console.log(`${YEAR}: ${men.size} men posted. ${list.length} can be messaged.`);
  console.log(`Sent from: ${who.user} (${who.team})`);
  console.log(`Link: ${LINK}`);
  if (skipped.few) console.log(`Under ${MIN_POSTS} posts: ${skipped.few}`);
  const tell = (label, names) => names.length &&
      console.log(`${label} (${names.length}): ${names.join(', ')}`);
  tell('No Slack account by that name', skipped.noSlack);
  tell('Two Slack accounts by that name', skipped.twoAccounts);
  tell('No longer in Slack', skipped.leftSlack);
  tell('No email on the roster, so no link of his own', skipped.noEmail);
  if (!ONLY.length && SKIP.length) console.log(`Left out: ${SKIP.join(', ')}`);
  if (!ONLY.length) {
    console.log(`Already sent, per the ledger: ${list.length - targets.length}`);
  }
  for (const name of ONLY) {
    if (!targets.some(man => man.name === name)) {
      console.log(`Not on the list: ${name}`);
    }
  }
  console.log(`\nTo send now: ${targets.length}`);
  if (targets.length) {
    console.log(`\nWhat ${targets[0].shown} would get:\n${message(targets[0])}\n`);
  }

  if (!SEND_ALL && !ONLY.length) {
    console.log('Dry run. Nothing was sent. Use --to <name> to try it on one man, or --send for all.');
    return;
  }

  let sent = 0;
  let warned = false;
  const failed = [];
  for (const man of targets) {
    let link;
    try {
      link = await ownLink(man);
    } catch (error) {
      // No link, no message: better he hears nothing than gets a dead one
      console.error(`Couldn't write ${man.shown}'s token: ${error.message}`);
      console.error('Stopped. Check GOOGLE_APPLICATION_CREDENTIALS.');
      break;
    }
    const result = await slack(
        'chat.postMessage', {
          channel: man.slackId,
          text: message(man, link),
          unfurl_links: false,
          unfurl_media: false,
          ...(AS ? {username: AS} : {}),
          ...(ICON ? {icon_url: ICON} : {}),
        },
        true);
    if (result.ok) {
      sent++;
      const cameAs = result.message?.username ||
          result.message?.bot_profile?.name || 'the bot';
      if (AS && cameAs !== AS && !warned) {
        warned = true;
        console.log(
            `Slack sent it as "${cameAs}", not "${AS}": the bot lacks ` +
            'chat:write.customize.');
      }
      if (!ONLY.length) {
        ledger[man.slackId] = {name: man.name, at: new Date().toISOString()};
        fs.writeFileSync(LEDGER, JSON.stringify(ledger, null, 2));
      }
      console.log(`sent  ${man.shown}`);
    } else {
      failed.push(`${man.shown}: ${result.error}`);
      console.log(`FAILED ${man.shown}: ${result.error}`);
    }
    await new Promise(done => setTimeout(done, PAUSE_MS));
  }
  console.log(`\nSent ${sent} of ${targets.length}.`);
  if (failed.length) console.log(`Failed:\n  ${failed.join('\n  ')}`);
})().catch(error => {
  console.error(error.message || error);
  process.exit(1);
});
