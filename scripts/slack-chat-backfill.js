// Copy recent Slack conversation into Firestore for the app's Chat screens:
// each AO and region channel, its preblasts and backblasts, and the threads
// under them.
//
// Usage (from the repo root):
//   GOOGLE_APPLICATION_CREDENTIALS=~/.config/firebase/<you>_application_default_credentials.json \
//   SLACK_USER_TOKEN=xoxp-... \
//     node scripts/slack-chat-backfill.js                  # dry run, 30 days
//   ... --days 14 --channel ao-bleach                      # one channel
//   ... --apply                                            # write
//
// The Slack token is never in this repo. Without SLACK_USER_TOKEN the script
// looks for ~/dev/slack/constants.js (user_token).
//
// Public channels only: no private channels, no direct messages. Pictures
// are counted, not copied (Slack serves them to signed-in members only).
//
// Safe to run again: a Slack message keeps its id (its timestamp), and
// replies written from the app are carried over.
const fs = require('fs');
const os = require('os');
const path = require('path');
const admin = require('../functions/node_modules/firebase-admin');

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const APPLY = flag('--apply');
const DAYS = Number(value('--days') || 30);
const ONLY = value('--channel');

function slackToken() {
  if (process.env.SLACK_USER_TOKEN) return process.env.SLACK_USER_TOKEN;
  const local = path.join(os.homedir(), 'dev/slack/constants.js');
  if (fs.existsSync(local)) return require(local).user_token;
  throw new Error('Set SLACK_USER_TOKEN');
}
const TOKEN = slackToken();

async function slack(method, params = {}) {
  for (;;) {
    const res = await fetch(
        `https://slack.com/api/${method}?${new URLSearchParams(params)}`,
        {headers: {Authorization: `Bearer ${TOKEN}`}});
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after')) || 2;
      await new Promise(resolve => setTimeout(resolve, wait * 1000));
      continue;
    }
    const json = await res.json();
    if (!json.ok) throw new Error(`${method}: ${json.error}`);
    return json;
  }
}

async function slackAll(method, params, key) {
  const out = [];
  let cursor;
  do {
    const json = await slack(
        method, {...params, limit: 200, ...(cursor ? {cursor} : {})});
    out.push(...json[key]);
    cursor = json.response_metadata && json.response_metadata.next_cursor;
  } while (cursor);
  return out;
}

// ----- which channels, and what each is to the app -----

/** Channel name -> the name the app's AO pages go by, where they differ. */
const AO_ROUTES = {
  'black--ops': 'black ops',
  'ao-bellagio-resort': 'bellagio',
};
const REGION_TITLES = {
  'region-city-of-trees': 'City of Trees',
  'region-settlers': 'Settlers',
  'region-high-desert': 'High Desert',
  'region-canyon': 'Canyon',
  'valley-wide-announcements': 'Announcements',
};

function titleCase(text) {
  return text.replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

/** What a channel is in the app, or undefined to leave it in Slack. */
function describe(channel) {
  const name = channel.name;
  if (REGION_TITLES[name]) {
    return {kind: 'region', title: REGION_TITLES[name]};
  }
  if (/^(ao|otb)-/.test(name) || name === 'black--ops') {
    const bare = name.replace(/^(ao|otb)-/, '').replace(/-+/g, ' ');
    return {
      kind: 'ao',
      title: titleCase(bare),
      ao: AO_ROUTES[name] || bare,
    };
  }
  return undefined;
}

// ----- Slack's markup, as plain text -----

const EMOJI = {
  '+1': '👍', thumbsup: '👍', '-1': '👎', muscle: '💪', fire: '🔥', heart: '❤️',
  hearts: '♥️', heart_on_fire: '❤️‍🔥', joy: '😂', sunglasses: '😎', eyes: '👀',
  rolling_on_the_floor_laughing: '🤣', raised_hands: '🙌', pray: '🙏',
  point_up: '☝️', saluting_face: '🫡', trumpet: '🎺', martini: '🍸',
  zany_face: '🤪', thinking_face: '🤔', 'man-facepalming': '🤦‍♂️', pouch: '👝',
  sneezing_face: '🤧', calendar: '📅', x: '❌', white_check_mark: '✅',
  100: '💯', clap: '👏', tada: '🎉', laughing: '😆', smile: '😄', grin: '😁',
  sweat_smile: '😅', wave: '👋', coffee: '☕', beers: '🍻', beer: '🍺',
  snowflake: '❄️', cold_face: '🥶', hot_face: '🥵', skull: '💀', rocket: '🚀',
  us: '🇺🇸', flag_us: '🇺🇸', christmas_tree: '🎄', santa: '🎅', gift: '🎁',
  turkey: '🦃', sob: '😭', cry: '😢', sweat: '😓', flushed: '😳', wink: '😉',
  slightly_smiling_face: '🙂', upside_down_face: '🙃', facepalm: '🤦',
  shrug: '🤷', ok_hand: '👌', fist: '✊', facepunch: '👊', handshake: '🤝',
  running: '🏃', runner: '🏃', weight_lifter: '🏋️', football: '🏈',
  sunrise: '🌅', rain_cloud: '🌧️', snowman: '⛄', zap: '⚡', boom: '💥',
  point_down: '👇', point_right: '👉', pointing_up: '☝️', star: '⭐',
  warning: '⚠️', rotating_light: '🚨', mega: '📣', loudspeaker: '📢',
  camera: '📷', tent: '⛺', mountain: '⛰️', bike: '🚲', fishing_pole_and_fish: '🎣',
  pizza: '🍕', bacon: '🥓', doughnut: '🍩', taco: '🌮', hamburger: '🍔',
  nauseated_face: '🤢', face_vomiting: '🤮', mask: '😷', thermometer: '🌡️',
  heavy_plus_sign: '➕', bangbang: '‼️', exclamation: '❗', question: '❓',
  grimacing: '😬', smirk: '😏', stuck_out_tongue: '😛', scream: '😱',
  partying_face: '🥳', star_struck: '🤩', sleeping: '😴', yawning_face: '🥱',
  crossed_fingers: '🤞', call_me_hand: '🤙', metal: '🤘', v: '✌️',
  point_up_2: '👆', bricks: '🧱', 'man-shrugging': '🤷‍♂️', 'man-running': '🏃‍♂️', 'man-lifting-weights': '🏋️‍♂️',
  'man-raising-hand': '🙋‍♂️', raising_hand: '🙋', man_dancing: '🕺', lol: '😂',
  smiley: '😃', blush: '😊', heart_eyes: '😍', sweat_drops: '💦', dash: '💨',
  hand: '✋', raised_hand: '✋', open_mouth: '😮', exploding_head: '🤯',
  face_with_rolling_eyes: '🙄', neutral_face: '😐', disappointed: '😞',
  pensive: '😔', triumph: '😤', rage: '😡', innocent: '😇', nerd_face: '🤓',
  money_mouth_face: '🤑', hugging_face: '🤗', salute: '🫡', goat: '🐐',
  dog: '🐶', eagle: '🦅', bear: '🐻', duck: '🦆', horse: '🐴', chicken: '🐔',
  sun_with_face: '🌞', sunny: '☀️', cloud: '☁️', snow_cloud: '🌨️', moon: '🌙',
  alarm_clock: '⏰', stopwatch: '⏱️', hourglass: '⌛', checkered_flag: '🏁',
  trophy: '🏆', first_place_medal: '🥇', medal: '🏅', dart: '🎯', bulb: '💡',
  books: '📚', book: '📖', memo: '📝', pencil: '📝', link: '🔗', pushpin: '📌',
  cross: '✝️', latin_cross: '✝️', church: '⛪', pray_hands: '🙏', dove: '🕊️',
  hammer: '🔨', wrench: '🔧', truck: '🚚', car: '🚗', airplane: '✈️',
};
/** F3 Boise's own emoji: words, since there's no picture to show. */
const CUSTOM = {
  hc: 'HC', dr: 'DR', 'awe-yeah': 'Aw yeah', f3: 'F3', burpee: 'Burpee',
  coupon: 'Coupon', rucker: 'Rucker', respect: 'Respect',
};

function emojiFor(name) {
  const base = name.replace(/::skin-tone-\d$/, '');
  return EMOJI[base];
}

function plainText(text, users, channels) {
  return (text || '')
      .replace(/<@([A-Z0-9]+)(\|[^>]*)?>/g, (_, id) => `@${users.get(id)?.name || 'someone'}`)
      .replace(/<#([A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id, label) => `#${label || channels.get(id) || 'channel'}`)
      .replace(/<!(channel|here|everyone)>/g, '@$1')
      .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_, label) => label || '@group')
      .replace(/<(https?:[^|>]+)\|([^>]+)>/g, (_, url, label) => label === url ? url : `${label} (${url})`)
      .replace(/<(https?:[^>]+)>/g, '$1')
      .replace(/<(?:tel|mailto):[^|>]+\|([^>]+)>/g, '$1')
      .replace(/<(?:tel|mailto):([^>]+)>/g, '$1')
      .replace(/:([a-z0-9_+'-]+)(?:::skin-tone-\d)?:/g, (whole, name) => EMOJI[name] || (CUSTOM[name] ? `(${CUSTOM[name]})` : whole))
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .trim();
}

function reactionsOf(message) {
  return (message.reactions || []).map(reaction => {
    const name = reaction.name.replace(/::skin-tone-\d$/, '');
    return {
      name,
      ...(emojiFor(name) ? {emoji: emojiFor(name)} : {}),
      label: CUSTOM[name] || name.replace(/[_-]/g, ' '),
      count: reaction.count,
    };
  });
}

function imagesOf(message) {
  return (message.files || []).filter(file => /^image\//.test(file.mimetype || '')).length;
}

// ----- BoiseBot's preblasts and backblasts -----

const BOISE_BOT = 'B03UG6KRSN8';

/** `*Label*: value` lines out of a block of BoiseBot's mrkdwn. */
function fieldsOf(mrkdwn) {
  const fields = [];
  const pattern = /\*([A-Za-z()' ]+?):?\*:?[ \t]*\n?/g;
  const marks = [...mrkdwn.matchAll(pattern)];
  marks.forEach((mark, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : mrkdwn.length;
    fields.push({
      label: mark[1].trim(),
      value: mrkdwn.slice(mark.index + mark[0].length, end).trim(),
    });
  });
  return fields;
}

function sectionsOf(message) {
  return (message.blocks || [])
      .filter(block => block.type === 'section' && block.text)
      .map(block => block.text.text);
}

/** The preblast or backblast a BoiseBot post carries, or undefined. */
function blastOf(message, users, channels) {
  if (message.bot_id !== BOISE_BOT) return undefined;
  const sections = sectionsOf(message);
  const first = sections[0] || '';
  const text = t => plainText(t, users, channels);
  const mentions = t => [...(t || '').matchAll(/<@([A-Z0-9]+)/g)]
                            .map(m => users.get(m[1])?.name).filter(Boolean);
  const pre = first.match(/^\*Preblast:\s*([\s\S]*?)\*\s*$/);
  if (pre) {
    const fields = fieldsOf(sections.slice(1).join('\n'));
    const get = label => fields.find(f => f.label.toLowerCase() === label)?.value || '';
    const body = ['why', 'equipment', 'fngs', 'moleskine']
                     .map(label => fields.find(f => f.label.toLowerCase() === label))
                     .filter(f => f && f.value)
                     .map(f => ({label: f.label, value: text(f.value)}));
    return {
      kind: 'preblast',
      blast: {
        title: text(pre[1]),
        date: get('date'),
        time: get('time'),
        qs: mentions(get('q(s)')),
        fields: body,
      },
    };
  }
  if (/^\*Slackblast\*/.test(first)) {
    const head = first.replace(/^\*Slackblast\*:?\s*/, '');
    const title = head.split(/\n\s*\*[A-Z]/)[0].trim();
    const fields = fieldsOf(head.slice(title.length));
    const get = label => fields.find(f => f.label.toLowerCase() === label)?.value || '';
    const story = sections.slice(1).join('\n\n');
    return {
      kind: 'backblast',
      blast: {
        title: text(title),
        date: get('date'),
        qs: mentions(get('q(s)')),
        pax: mentions(get('pax')),
        count: Number(get('count')) || mentions(get('pax')).length,
        // BoiseBot's own section titles, without the asterisks
        body: text(story.replace(/\*([A-Z ]+:?)\*/g, '$1')),
      },
    };
  }
  return undefined;
}

/** A post the app has no use for: joins, the Q line-up board, and so on. */
function skip(message) {
  if (message.subtype && message.subtype !== 'bot_message' &&
      message.subtype !== 'thread_broadcast' && message.subtype !== 'file_share') {
    return true;
  }
  if (message.bot_id === BOISE_BOT && !message.subtype) return true;  // Q line-up
  if (message.bot_id && message.bot_id !== BOISE_BOT) return true;
  return false;
}

const idOf = ts => ts.replace('.', '-');
const preview = text => text.replace(/\s+/g, ' ').slice(0, 140);

async function main() {
  console.log(`${APPLY ? 'APPLY' : 'Dry run'}: last ${DAYS} days${ONLY ? `, #${ONLY}` : ''}`);
  const members = await slackAll('users.list', {}, 'members');
  const users = new Map(members.map(member => [member.id, {
    name: member.profile.display_name || member.real_name || member.name,
    avatar: member.profile.image_72 || '',
  }]));
  const listed = await slackAll(
      'conversations.list', {types: 'public_channel', exclude_archived: true},
      'channels');
  const channels = new Map(listed.map(channel => [channel.id, channel.name]));
  const wanted = listed.map(channel => ({channel, info: describe(channel)}))
                     .filter(row => row.info && (!ONLY || row.channel.name === ONLY));

  admin.initializeApp({projectId: 'f3-boise'});
  const db = admin.firestore();
  const oldest = String(Math.floor(Date.now() / 1000) - DAYS * 86400);
  const author = message => {
    if (message.bot_id === BOISE_BOT) {
      const name = (message.username || '').replace(/\s*\(via BoiseBot\)$/, '');
      const match = members.find(member => (member.profile.display_name || member.real_name) === name);
      return {name: name || 'BoiseBot', slackId: match?.id || '', avatar: match?.profile.image_72 || ''};
    }
    const user = users.get(message.user);
    return {name: user?.name || 'Someone', slackId: message.user || '', avatar: user?.avatar || ''};
  };
  const reply = message => ({
    ts: Number(message.ts),
    author: author(message),
    text: plainText(message.text, users, channels),
    reactions: reactionsOf(message),
    images: imagesOf(message),
    source: 'slack',
  });

  const totals = {channels: 0, messages: 0, preblasts: 0, backblasts: 0, replies: 0};
  for (const {channel, info} of wanted) {
    const history = (await slackAll('conversations.history', {channel: channel.id, oldest}, 'messages'))
                        .filter(message => !skip(message))
                        .sort((a, b) => Number(a.ts) - Number(b.ts));
    const docs = [];
    for (const message of history) {
      const found = blastOf(message, users, channels);
      const text = found ? '' : plainText(message.text, users, channels);
      const images = imagesOf(message);
      if (!found && !text && !images) continue;
      let replies = [];
      if (message.reply_count) {
        const thread = await slackAll('conversations.replies', {channel: channel.id, ts: message.ts}, 'messages');
        replies = thread.filter(m => m.ts !== message.ts && !skip(m)).map(reply)
                      .filter(r => r.text || r.images);
      }
      const reactions = reactionsOf(message);
      docs.push({
        id: idOf(message.ts),
        data: {
          ts: Number(message.ts),
          kind: found ? found.kind : 'message',
          author: author(message),
          text,
          ...(found ? {blast: found.blast} : {}),
          // how the workout's and the backblast's own pages find their thread
          ...(found && found.blast.date ?
                  {blastKey: `${found.kind}|${found.blast.date}`} : {}),
          reactions,
          hcCount: reactions.find(r => r.name === 'hc')?.count || 0,
          images,
          replies,
          replyCount: replies.length,
          source: 'slack',
        },
      });
    }
    const last = docs[docs.length - 1];
    const lastLine = !last ? '' :
        last.data.kind === 'preblast' ? `Preblast: ${last.data.blast.title}` :
        last.data.kind === 'backblast' ? `Backblast: ${last.data.blast.title}` :
        last.data.text || 'Sent a photo';
    const channelDoc = {
      name: channel.name,
      ...info,
      members: channel.num_members || 0,
      messageCount: docs.length,
      lastTs: last ? last.data.ts : 0,
      lastAuthor: last ? last.data.author.name : '',
      lastPreview: preview(lastLine),
      source: 'slack',
    };
    totals.channels++;
    totals.messages += docs.length;
    totals.preblasts += docs.filter(d => d.data.kind === 'preblast').length;
    totals.backblasts += docs.filter(d => d.data.kind === 'backblast').length;
    totals.replies += docs.reduce((sum, d) => sum + d.data.replyCount, 0);
    console.log(`#${channel.name}: ${docs.length} posts, ` +
        `${docs.filter(d => d.data.kind !== 'message').length} blasts, ` +
        `${docs.reduce((sum, d) => sum + d.data.replyCount, 0)} replies`);
    if (!APPLY) continue;

    const ref = db.collection('chatChannels').doc(channel.id);
    await ref.set(channelDoc, {merge: true});
    // replies a man wrote in the app live on the Slack message's doc: keep them
    const existing = await ref.collection('messages').where('source', '==', 'slack').get();
    const appReplies = new Map(existing.docs.map(doc => [
      doc.id, (doc.data().replies || []).filter(r => r.source === 'app'),
    ]));
    for (let i = 0; i < docs.length; i += 400) {
      const batch = db.batch();
      for (const doc of docs.slice(i, i + 400)) {
        const kept = appReplies.get(doc.id) || [];
        const replies = [...doc.data.replies, ...kept].sort((a, b) => a.ts - b.ts);
        batch.set(ref.collection('messages').doc(doc.id),
            {...doc.data, replies, replyCount: replies.length});
      }
      await batch.commit();
    }
  }
  console.log(JSON.stringify(totals));
  if (!APPLY) console.log('Dry run: nothing written. Add --apply to write.');
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
