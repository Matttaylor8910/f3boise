import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import firebase from 'firebase/compat/app';
import {combineLatest, firstValueFrom, interval, Observable, timer} from 'rxjs';
import {map, scan, startWith} from 'rxjs/operators';
import {environment} from 'src/environments/environment';

import {ANALYTICS_DAILY, ANALYTICS_MONTHLY, ANALYTICS_USERS, AnalyticsBot, AnalyticsDay, AnalyticsDevice, AnalyticsMonth, AnalyticsNet, AnalyticsUser, CLICK_SEPARATOR, LIVE_WINDOW_MS, Tally} from './analytics.types';

export type UsagePeriod = 'day'|'week'|'month'|'year';

/** Everything the admin Usage tab draws, for one period. */
export interface UsageData {
  period: UsagePeriod;
  /**
   * The period itself, oldest first, gaps filled: one entry a day, or for a
   * year one a calendar month with `day` holding the month, "2026-12".
   */
  current: AnalyticsDay[];
  /** The same stretch before it, for the change since. */
  previous: AnalyticsDay[];
  /** The first and last Boise day of the period, "2026-12-30". */
  start: string;
  end: string;
  /**
   * The first day of the stretch before. Unset for a year: a device keeps
   * about 400 days of its own history, not enough to count a year ago.
   */
  previousStart?: string;
  /** Every device seen since the earlier stretch began, most recent first. */
  users: AnalyticsUser[];
  /** ms since the epoch */
  loadedAt: number;
  /** Made-up numbers, for looking at the page on a dev machine. */
  sample: boolean;
}

/** Someone in the app in the last few minutes; his devices folded into one. */
export interface LiveUser {
  key: string;
  /** The F3 name; empty when nobody knows whose device it is. */
  name: string;
  src?: 'auth'|'chosen';
  lastSeen: number;
  /** The route he is on, "/pax/:name". */
  page: string;
  /** The address he is on, "/pax/stickshift". */
  path: string;
  /** The last thing he clicked, and when (ms). */
  action: string;
  actionAt: number;
  dev?: AnalyticsDevice;
  /** Where it calls from, and whether it looks like a man or a program. */
  net?: AnalyticsNet;
  bot?: AnalyticsBot;
}

const TIME_ZONE = 'America/Boise';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Devices read for the people table. */
const USER_LIMIT = 1000;
/**
 * Devices watched for the live view. A crawler is a new device on every
 * page it opens, so a busy one can be a couple of hundred at once.
 */
export const LIVE_LIMIT = 300;
/** How often the live view drops the people who have gone quiet. */
const LIVE_SWEEP_MS = 15 * 1000;

/** How many days or months each period holds. */
const SPAN: {[period in UsagePeriod]: number} = {
  day: 1,
  week: 7,
  month: 30,
  year: 12,
};

/** "2026-12-30" in Boise for a moment in time. */
export function boiseDay(at: number|Date = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {timeZone: TIME_ZONE}).format(at);
}

/** The hour of the day in Boise, 0 to 23. */
export function boiseHour(at: number|Date = Date.now()): number {
  const hour = new Intl.DateTimeFormat('en-US', {
                 timeZone: TIME_ZONE,
                 hour: 'numeric',
                 hourCycle: 'h23',
               }).format(at);
  return Number(hour) % 24;
}

/** Noon UTC on a "YYYY-MM-DD" day: safe to step by whole days. */
export function dayToDate(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d || 1, 12));
}

/** The `count` days ending on `last`, oldest first. */
function daysEnding(last: string, count: number): string[] {
  const end = dayToDate(last).getTime();
  const days: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    days.push(new Date(end - i * DAY_MS).toISOString().slice(0, 10));
  }
  return days;
}

/** The `count` months ending on the month of `last`, "2026-12", oldest first. */
function monthsEnding(last: string, count: number): string[] {
  const [y, m] = last.split('-').map(Number);
  const months: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = new Date(Date.UTC(y, m - 1 - i, 1));
    months.push(date.toISOString().slice(0, 7));
  }
  return months;
}

function emptyDay(day: string): AnalyticsDay {
  return {
    day,
    views: 0,
    clicks: 0,
    sessions: 0,
    visitors: 0,
    known: 0,
    pages: {},
    clicksBy: {},
    hours: {},
    grid: {},
    device: {},
    os: {},
    browser: {},
    screen: {},
    app: {},
    theme: {},
  };
}

/** One device's row for the live view. */
function toLive(user: AnalyticsUser): LiveUser {
  const name = (user.name ?? '').trim();
  return {
    key: name ? `pax:${name.toLowerCase()}` : `dev:${user.vid}`,
    name,
    src: user.src,
    lastSeen: user.lastSeen,
    page: user.lastPage || '/',
    path: user.lastPath || user.lastPage || '/',
    action: user.lastAction ?? '',
    actionAt: user.lastActionAt ?? 0,
    dev: user.dev,
    net: user.net,
    bot: user.bot,
  };
}

/**
 * The people in the app right now: the devices heard from inside the live
 * window, a PAX on two of them counted once (as the one he touched last).
 */
function liveNow(users: AnalyticsUser[], now: number): LiveUser[] {
  const people = new Map<string, LiveUser>();
  for (const user of users) {
    if (!user.lastSeen || user.lastSeen < now - LIVE_WINDOW_MS) continue;
    const person = toLive(user);
    const have = people.get(person.key);
    if (!have || person.lastSeen > have.lastSeen) {
      // the last click may have been on the other device
      if (have && have.actionAt > person.actionAt) {
        person.action = have.action;
        person.actionAt = have.actionAt;
      }
      people.set(person.key, person);
    }
  }
  return Array.from(people.values()).sort((a, b) => b.lastSeen - a.lastSeen);
}

/**
 * Reads the app's own usage numbers for the admin Usage tab: a handful of
 * day or month documents and the devices seen lately, and nothing bigger.
 */
@Injectable({providedIn: 'root'})
export class UsageDataService {
  constructor(private readonly firestore: AngularFirestore) {}

  /** A dev machine asked for made-up numbers instead of the real ones. */
  get sampling(): boolean {
    if (environment.production) return false;
    try {
      return !!localStorage.getItem('usageSample');
    } catch {
      return false;
    }
  }

  async load(period: UsagePeriod): Promise<UsageData> {
    if (this.sampling) return this.sample(period);

    const today = boiseDay();
    const span = SPAN[period];
    const yearly = period === 'year';
    // twice the period, so there is a stretch before it to compare against
    const ids = yearly ? monthsEnding(today, span * 2) :
                         daysEnding(today, span * 2);
    const start = yearly ? `${ids[span]}-01` : ids[span];
    const previousStart = yearly ? undefined : ids[0];
    const since = dayToDate(previousStart ?? start).getTime() - DAY_MS;

    const id = firebase.firestore.FieldPath.documentId();
    const [totals, users] = await Promise.all([
      firstValueFrom(this.firestore
                         .collection<AnalyticsDay|AnalyticsMonth>(
                             yearly ? ANALYTICS_MONTHLY : ANALYTICS_DAILY,
                             ref => ref.where(id, '>=', ids[0])
                                        .where(id, '<=', ids[ids.length - 1]))
                         .get()),
      firstValueFrom(this.firestore
                         .collection<AnalyticsUser>(
                             ANALYTICS_USERS,
                             ref => ref.where('lastSeen', '>=', since)
                                        .orderBy('lastSeen', 'desc')
                                        .limit(USER_LIMIT))
                         .get()),
    ]);

    const byId = new Map<string, AnalyticsDay>();
    totals.forEach(doc => {
      byId.set(doc.id, {...emptyDay(doc.id), ...doc.data(), day: doc.id});
    });
    const filled = ids.map(key => byId.get(key) ?? emptyDay(key));

    return {
      period,
      previous: filled.slice(0, span),
      current: filled.slice(span),
      start,
      end: today,
      previousStart,
      users: users.docs.map(doc => {
        const user = doc.data();
        return {
          ...user,
          vid: user.vid ?? doc.id,
          days: user.days ?? {},
          pages: user.pages ?? {},
        };
      }),
      loadedAt: Date.now(),
      sample: false,
    };
  }

  /**
   * Who is in the app right now, kept current: a live listener on the
   * devices heard from in the last few minutes, swept every few seconds so
   * people drop off when they go quiet. Unsubscribe to stop listening.
   */
  live$(): Observable<LiveUser[]> {
    if (this.sampling) return this.sampleLive$();

    const since = Date.now() - LIVE_WINDOW_MS;
    const heard$ = this.firestore
                       .collection<AnalyticsUser>(
                           ANALYTICS_USERS,
                           ref => ref.where('lastSeen', '>=', since)
                                      .orderBy('lastSeen', 'desc')
                                      .limit(LIVE_LIMIT))
                       .valueChanges({idField: 'vid'});
    return combineLatest([heard$, timer(0, LIVE_SWEEP_MS)])
        .pipe(map(([users]) => liveNow(users, Date.now())));
  }

  // ── Made-up numbers, for a dev machine ──────────────────────────────

  /**
   * Believable numbers in the same shape, the same every time, so the page
   * can be looked at where nothing has been recorded.
   */
  sample(period: UsagePeriod): UsageData {
    const {daily, monthly, users} = simulate();
    const today = boiseDay();
    const span = SPAN[period];
    const yearly = period === 'year';
    const ids = yearly ? monthsEnding(today, span * 2) :
                         daysEnding(today, span * 2);
    const source = yearly ? monthly : daily;
    const filled = ids.map(key => source.get(key) ?? emptyDay(key));
    const start = yearly ? `${ids[span]}-01` : ids[span];
    const previousStart = yearly ? undefined : ids[0];
    const since = dayToDate(previousStart ?? start).getTime() - DAY_MS;
    return {
      period,
      previous: filled.slice(0, span),
      current: filled.slice(span),
      start,
      end: today,
      previousStart,
      users: users.filter(user => user.lastSeen >= since)
                 .sort((a, b) => b.lastSeen - a.lastSeen),
      loadedAt: Date.now(),
      sample: true,
    };
  }

  /** A few made-up people wandering the app, one moving every few seconds. */
  private sampleLive$(): Observable<LiveUser[]> {
    const rand = seeded(7);
    const pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)];
    const places: [string, string][] = [
      ['/stats', '/stats'], ['/stats', '/stats'],
      ['/pax/:name', '/pax/stickshift'], ['/pax/:name', '/pax/kremlin'],
      ['/backblasts', '/backblasts'],
      ['/backblasts/:id', '/backblasts/6f428eaf'],
      ['/challenges/:id', '/challenges/h8pkhe3T'],
      ['/calendar', '/calendar'], ['/ao/:name', '/ao/dark-stride'],
      ['/q-line-up', '/q-line-up'], ['/summary', '/summary'],
    ];
    const taps = ['HC', 'Check in', 'Open challenge', 'Share', 'Copy'];
    const cast: [string, AnalyticsDevice][] = [
      ['Stickshift', SAMPLE_DEVICES[5]], ['Tasker', SAMPLE_DEVICES[0]],
      ['Kremlin', SAMPLE_DEVICES[3]], ['Wonka', SAMPLE_DEVICES[2]],
      ['Backslash', SAMPLE_DEVICES[6]], ['', SAMPLE_DEVICES[1]],
      ['Ricochet', SAMPLE_DEVICES[4]], ['', SAMPLE_DEVICES[7]],
      ['Panda', SAMPLE_DEVICES[0]],
    ];
    const now = Date.now();
    const home = (i: number): AnalyticsNet => ({
      ip: `174.27.${40 + i}.${11 + i * 7}`,
      host: '',
      country: 'US',
      region: 'ID',
      city: i % 3 ? 'Boise' : 'Meridian',
      at: now,
    });
    const people: LiveUser[] = cast.map(([name, dev], i) => {
      const [page, path] = places[i % places.length];
      return {
        key: name ? `pax:${name.toLowerCase()}` : `dev:sample-${i}`,
        name,
        src: name ? (i % 2 ? 'chosen' : 'auth') : undefined,
        lastSeen: now - i * 20000,
        page,
        path,
        action: i % 3 === 0 ? taps[i % taps.length] : '',
        actionAt: i % 3 === 0 ? now - i * 30000 : 0,
        dev,
        net: home(i),
        bot: name ? {verdict: 'human', why: ['Signed in']} :
                    {verdict: 'unsure', why: []},
      };
    });
    // and a crawler working through the backblasts, a new device each page
    const server: AnalyticsDevice = {
      type: 'desktop', os: 'Linux', browser: 'Chrome', screen: '600-899',
      size: '800x600', app: 'browser', theme: 'light',
    };
    for (let i = 0; i < 14; i++) {
      const declared = i < 9;
      people.push({
        key: `dev:sample-bot-${i}`,
        name: '',
        lastSeen: now - i * 15000,
        page: '/backblasts/:id',
        path: `/backblasts/${(0x6f428eaf + i * 977).toString(16)}`,
        action: '',
        actionAt: 0,
        dev: server,
        net: declared ? {
          ip: `66.249.66.${1 + i % 3}`,
          host: `crawl-66-249-66-${1 + i % 3}.googlebot.com`,
          country: 'US', region: 'CA', city: 'Mountain View', at: now,
        } : {
          ip: '3.236.14.92',
          host: 'ec2-3-236-14-92.compute-1.amazonaws.com',
          country: 'US', region: 'VA', city: 'Ashburn', at: now,
        },
        bot: declared ? {
          verdict: 'bot',
          why: [
            'Calls itself a program ("Googlebot")',
            'Comes from a crawler\'s network (crawl-66-249-66-1.googlebot.com)',
          ],
        } : {
          verdict: 'likely',
          why: [
            'Comes from a data center (ec2-3-236-14-92.compute-1.amazonaws.com)',
            'No graphics card, as on a server',
            'Its clock is set to UTC, as servers\' are',
          ],
        },
      });
    }

    return interval(2500).pipe(
        scan(
            (state) => {
              const at = Date.now();
              const next = state.map(person => ({...person}));
              const mover = pick(next);
              if (rand() < 0.65) {
                const [page, path] = pick(places);
                mover.page = page;
                mover.path = path;
              } else {
                mover.action = pick(taps);
                mover.actionAt = at;
              }
              mover.lastSeen = at;
              return next;
            },
            people),
        startWith(people),
        map(state =>
                [...state].sort((a, b) => b.lastSeen - a.lastSeen)),
    );
  }
}

const SAMPLE_DEVICES: AnalyticsDevice[] = [
  {type: 'phone', os: 'iOS', browser: 'Safari', screen: 'Under 400', size: '390x844', app: 'installed', theme: 'dark'},
  {type: 'phone', os: 'iOS', browser: 'Safari', screen: '400-599', size: '430x932', app: 'browser', theme: 'light'},
  {type: 'phone', os: 'iOS', browser: 'Safari', screen: 'Under 400', size: '393x852', app: 'ios-app', theme: 'dark'},
  {type: 'phone', os: 'Android', browser: 'Chrome', screen: '400-599', size: '412x915', app: 'browser', theme: 'dark'},
  {type: 'phone', os: 'Android', browser: 'Samsung Internet', screen: 'Under 400', size: '384x854', app: 'installed', theme: 'light'},
  {type: 'desktop', os: 'macOS', browser: 'Chrome', screen: '1280+', size: '1512x860', app: 'browser', theme: 'dark'},
  {type: 'desktop', os: 'Windows', browser: 'Edge', screen: '1280+', size: '1920x969', app: 'browser', theme: 'light'},
  {type: 'desktop', os: 'macOS', browser: 'Safari', screen: '900-1279', size: '1180x820', app: 'browser', theme: 'light'},
  {type: 'tablet', os: 'iOS', browser: 'Safari', screen: '600-899', size: '820x1180', app: 'browser', theme: 'light'},
  {type: 'desktop', os: 'Windows', browser: 'Firefox', screen: '1280+', size: '1536x730', app: 'browser', theme: 'dark'},
];

const SAMPLE_NAMES = [
  'Stickshift', 'Backslash', 'Tasker', 'Kremlin', 'Ricochet', 'Wonka',
  'Ditto', 'Wet Wipe', 'Victim', 'Gold Digger', 'Big Money', 'Buff',
  'Sand Trap', 'Squid', 'Spammer', 'GAAP', 'Emilio', 'Silicon',
  'Rain Man', 'Chihuahua', 'Halitosis', 'Leno', 'Snow Angel', '2x2',
  'Panda', 'Carnivore', 'Sarge', 'Flea Fly', 'Ice Box', 'Wigglez',
  'Drumstick', 'Quesadilla', 'Kitchen', 'Haole', 'Bodyguard', 'Mickey',
  'Rocketman', 'Retina', 'Neinstein', 'Ransomware', 'Baby Driver', 'Yeti',
];

const SAMPLE_PAGES: [string, number][] = [
  ['/stats', 30], ['/pax/:name', 16], ['/backblasts', 11], ['/ao/:name', 9],
  ['/challenges/:id', 8], ['/calendar', 6], ['/backblasts/:id', 6],
  ['/challenges', 5], ['/q-line-up', 4], ['/', 4], ['/summary', 3],
  ['/map', 3], ['/tomorrow', 2.5], ['/aos', 2], ['/tools/tabata', 1.4],
  ['/tools/emom', 1.2], ['/tools', 1], ['/bestie-web', 0.9],
  ['/family-tree', 0.7], ['/vs', 0.5], ['/exicon', 0.4], ['/fng', 0.4],
  ['/sign-in', 0.4],
];

const SAMPLE_CLICKS: [string, string, number][] = [
  ['/stats', 'HC', 14], ['/stats', 'Link: /pax/:name', 11],
  ['/challenges/:id', 'Check in', 9], ['/stats', 'Link: /backblasts/:id', 8],
  ['/backblasts', 'Link: /backblasts/:id', 8],
  ['/challenges', 'Open challenge', 6], ['/pax/:name', 'Share', 4],
  ['/summary', 'Copy', 3], ['/q-line-up', 'Take this Q', 3],
  ['/stats', 'All challenges', 2.5], ['/tools/tabata', 'Start', 2],
  ['/calendar', 'Add event', 1.5], ['/ao/:name', 'Directions', 1.5],
  ['/tools/emom', 'Start', 1.2], ['/summary', 'Custom range', 1],
  ['/challenges', 'Join challenge', 1], ['/map', 'Find me', 0.8],
  ['/pax/:name', 'Compare', 0.6],
];

/** Boise mornings: a spike before the gloom and another in the evening. */
const SAMPLE_HOURS = [
  0.2, 0.1, 0.1, 0.3, 2.2, 6, 5, 6.5, 5, 3.5, 3, 3,
  3.5, 3, 2.5, 2.5, 2.5, 3, 3.5, 4.5, 5, 4, 2, 0.8,
];

/** Two years of a made-up F3 region using the app, added up as the real
 * function would: by day, by month and by device. */
function simulate(): {
  daily: Map<string, AnalyticsDay>,
  monthly: Map<string, AnalyticsDay>,
  users: AnalyticsUser[],
} {
  const rand = seeded(20261230);
  const pick = <T>(list: T[]) => list[Math.floor(rand() * list.length)];
  const now = Date.now();
  const today = boiseDay(now);
  const days = daysEnding(today, 760);

  const users: AnalyticsUser[] = [];
  // how likely each is to show up on a given day
  const regulars: number[] = [];
  const addUser = (name: string|undefined, regular: number) => {
    users.push({
      vid: `sample-${users.length}`,
      uid: name && rand() < 0.6 ? `uid-${users.length}` : undefined,
      name,
      src: name ? (rand() < 0.6 ? 'auth' : 'chosen') : undefined,
      firstSeen: 0,
      lastSeen: 0,
      lastPage: '/stats',
      views: 0,
      clicks: 0,
      sessions: 0,
      dev: pick(SAMPLE_DEVICES),
      days: {},
      pages: {},
    });
    regulars.push(regular);
  };
  SAMPLE_NAMES.forEach((name, i) => addUser(name, 0.9 - i * 0.018));
  for (const name of ['Stickshift', 'Kremlin', 'Wonka', 'Leno']) {
    addUser(name, 0.25);
  }
  for (let i = 0; i < 60; i++) addUser(undefined, 0.01 + rand() * 0.08);

  const spread = (total: number, weights: [string, number][], into: Tally) => {
    const all = weights.reduce((sum, [, w]) => sum + w, 0);
    for (const [key, weight] of weights) {
      const n = Math.round(total * weight / all * (0.75 + rand() * 0.5));
      if (n > 0) into[key] = (into[key] ?? 0) + n;
    }
  };
  const bump = (tally: Tally, key: string) =>
      tally[key] = (tally[key] ?? 0) + 1;

  const daily = new Map<string, AnalyticsDay>();
  const monthly = new Map<string, AnalyticsDay>();
  const seenInMonth = new Map<string, Set<number>>();
  const hourNow = boiseHour(now);

  days.forEach((day, index) => {
    const entry = emptyDay(day);
    const month = day.slice(0, 7);
    const total = monthly.get(month) ?? emptyDay(month);
    monthly.set(month, total);
    const monthSeen = seenInMonth.get(month) ?? new Set<number>();
    seenInMonth.set(month, monthSeen);

    const weekday = dayToDate(day).getUTCDay();
    const isToday = day === today;
    // weekdays are busier, the app is slowly catching on, and today is
    // only as far along as the clock
    const lift = (weekday === 0 ? 0.55 : weekday === 6 ? 0.8 : 1) *
        (0.25 + 0.75 * index / days.length);
    const at = dayToDate(day).getTime();

    users.forEach((user, u) => {
      if (rand() > regulars[u] * lift) return;
      let views = 1 + Math.floor(rand() * rand() * 22);
      if (isToday) views = Math.max(1, Math.round(views * (hourNow + 1) / 24));
      const sessions = 1 + Math.floor(rand() * Math.min(3, views / 3));
      const clicks = Math.floor(views * (0.3 + rand() * 0.9));

      for (const tally of [entry, total]) {
        tally.views += views;
        tally.sessions += sessions;
        tally.clicks += clicks;
      }
      entry.visitors++;
      if (user.name) entry.known++;
      if (!monthSeen.has(u)) {
        monthSeen.add(u);
        total.visitors++;
        if (user.name) total.known++;
      }
      for (const tally of [entry, total]) {
        bump(tally.device, user.dev.type);
        bump(tally.os, user.dev.os);
        bump(tally.browser, user.dev.browser);
        bump(tally.screen, user.dev.screen);
        bump(tally.app, user.dev.app);
        bump(tally.theme, user.dev.theme);
      }

      if (index >= days.length - 400) user.days[day] = views;
      user.views += views;
      user.clicks += clicks;
      user.sessions += sessions;
      if (!user.firstSeen) user.firstSeen = at;
      user.lastSeen =
          Math.min(now, at + Math.floor((rand() - 0.5) * 10 * 60 * 60 * 1000));
      const [page] = pick(SAMPLE_PAGES.slice(0, 9));
      user.pages[page] = (user.pages[page] ?? 0) + views;
      user.lastPage = page;
      user.lastPath = page.replace(':name', 'stickshift').replace(':id', '6f428eaf');
      if (clicks) {
        user.lastAction = pick(SAMPLE_CLICKS)[1];
        user.lastActionAt = user.lastSeen;
      }
    });

    // by the hour: today stops at the current hour
    const hours: [string, number][] =
        SAMPLE_HOURS.map((w, h) => [String(h), isToday && h > hourNow ? 0 : w]);
    spread(entry.views, hours, entry.hours);
    for (const [hour, n] of Object.entries(entry.hours)) {
      const key = `${weekday}-${hour}`;
      entry.grid[key] = n;
      total.grid[key] = (total.grid[key] ?? 0) + n;
      total.hours[hour] = (total.hours[hour] ?? 0) + n;
    }
    spread(entry.views, SAMPLE_PAGES, entry.pages);
    spread(
        entry.clicks,
        SAMPLE_CLICKS.map(
            ([page, label, w]) => [page + CLICK_SEPARATOR + label, w]),
        entry.clicksBy);
    for (const [key, n] of Object.entries(entry.pages)) {
      total.pages[key] = (total.pages[key] ?? 0) + n;
    }
    for (const [key, n] of Object.entries(entry.clicksBy)) {
      total.clicksBy[key] = (total.clicksBy[key] ?? 0) + n;
    }
    daily.set(day, entry);
  });

  // a handful are in the app this minute
  users.filter(user => user.views > 0).slice(0, 6).forEach((user, i) => {
    user.lastSeen = now - i * 40 * 1000;
    user.days[today] = (user.days[today] ?? 0) + 1;
  });

  return {daily, monthly, users: users.filter(user => user.views > 0)};
}

/** A small repeatable random number generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
