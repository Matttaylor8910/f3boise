import {Component, HostListener, OnDestroy, OnInit} from '@angular/core';
import {Router} from '@angular/router';
import {Subscription} from 'rxjs';
import {AnalyticsDay, AnalyticsDevice, AnalyticsNet, AnalyticsUser, BotVerdict, CLICK_SEPARATOR, Tally} from 'src/app/services/analytics.types';
import {boiseDay, boiseHour, dayToDate, LIVE_LIMIT, LiveUser, UsageData, UsageDataService, UsagePeriod} from 'src/app/services/usage-data.service';

type Metric = 'people'|'sessions'|'views'|'clicks';
type Dir = 'up'|'down'|'flat';

interface Tile {
  key: Metric;
  label: string;
  value: string;
  dir: Dir;
  /** "+12%", "New" or "No change" */
  delta: string;
  /** "from 1,204" */
  from: string;
}

interface Column {
  day: string;
  /** "Tue, Dec 29", "December 2026" or "5 to 6 am" */
  label: string;
  people: number;
  sessions: number;
  views: number;
  clicks: number;
  /** 0-100, for the metric on the chart. */
  height: number;
}

interface Tick {
  label: string;
  bottom: number;
}

/** A row of a ranked list: a page, or something clicked. */
interface Ranked {
  key: string;
  name: string;
  /** The route for a page; the page it was on for a click. */
  detail: string;
  count: number;
  /** "12%" of the list's total */
  share: string;
  /** 0-100 against the longest bar. */
  width: number;
}

interface HeatCell {
  hour: number;
  count: number;
  /** 0 (nothing) to 4 (the busiest hours). */
  level: number;
  label: string;
}

interface HeatRow {
  day: string;
  cells: HeatCell[];
}

interface Part {
  name: string;
  count: number;
  share: string;
  /** 0-100 of the bar. */
  width: number;
  /** A fixed slot in the palette, 1-5; 0 is the gray "Other". */
  slot: number;
}

interface Breakdown {
  title: string;
  note: string;
  parts: Part[];
  /** Read aloud in place of the bar. */
  summary: string;
}

/** A page with somebody on it this minute. */
interface LiveTile {
  key: string;
  name: string;
  people: LivePerson[];
}

interface LivePerson {
  key: string;
  name: string;
  display: string;
  icon: string;
  /** The address he is on, "/pax/stickshift". */
  path: string;
  page: string;
  action: string;
  actionAt: number;
  lastSeen: number;
  device: string;
  /** A program, probably one, a man, or '' when there is nothing to go on. */
  kind: BotVerdict|'';
  /** What that rests on, "Calls itself a program; Comes from…". */
  why: string;
  /** "Boise, ID" */
  where: string;
  ip: string;
  /** The address's own name, "crawl-66-249-66-1.googlebot.com". */
  host: string;
}

/** One address with somebody, or something, in the app from it. */
interface LiveSource {
  key: string;
  ip: string;
  where: string;
  host: string;
  count: number;
  /** How many of them look like programs. */
  bots: number;
}

/** Something somebody just did, for the feed beside the board. */
interface LiveEvent {
  id: number;
  who: string;
  name: string;
  icon: string;
  /** "opened" or "clicked" */
  verb: string;
  what: string;
  at: number;
}

interface Person {
  key: string;
  /** The F3 name as recorded; empty when nobody knows whose device it is. */
  name: string;
  display: string;
  link?: string;
  /** "Signed in", "Picked his name" or "Not signed in" */
  how: string;
  lastSeen: number;
  lastSeenLabel: string;
  daysActive: number;
  views: number;
  favorite: string;
  device: string;
  icon: string;
  /** "+1 more" when he was on several devices. */
  more: string;
  /** Looks like a program rather than a man. */
  bot: boolean;
  /** "Boise, ID", and the address behind it for a tooltip. */
  where: string;
  whereTitle: string;
}

const METRICS: {key: Metric; label: string; chart: string}[] = [
  {key: 'people', label: 'People', chart: 'People each day'},
  {key: 'sessions', label: 'Visits', chart: 'Visits each day'},
  {key: 'views', label: 'Page views', chart: 'Page views each day'},
  {key: 'clicks', label: 'Clicks', chart: 'Clicks each day'},
];

/** What each route is called on the page, by its configured pattern. */
const PAGE_NAMES: {[pattern: string]: string} = {
  '/': 'Home page',
  '/stats': 'Today',
  '/tomorrow': 'Tomorrow',
  '/workouts': 'Workouts',
  '/find': 'Find a workout',
  '/map': 'Map',
  '/aos': 'AOs and regions',
  '/ao/:name': 'AO page',
  '/ao/:name/details': 'AO details',
  '/ao/:name/stats': 'AO stats',
  '/ao/:name/workout/:date': 'A single workout',
  '/ao/:name/kotter': 'AO kotter list',
  '/region/:name': 'Region page',
  '/region/:name/kotter': 'Region kotter list',
  '/dd/:name': 'Double down page',
  '/pax/:name': 'PAX profile',
  '/backblasts': 'Backblasts',
  '/backblasts/:id': 'A backblast',
  '/calendar': 'Events calendar',
  '/q-line-up': 'Q line up',
  '/challenges': 'Challenges',
  '/challenges/:id': 'A challenge',
  '/summary': 'Monthly summary',
  '/family-tree': 'Family tree',
  '/bestie-web': 'Bestie web',
  '/vs': 'Head to head',
  '/vs/:name1/:name2': 'Head to head, two PAX',
  '/lucky': 'Random backblast',
  '/exicon': 'Exicon',
  '/tools': 'Tools',
  '/tools/emom': 'EMOM timer',
  '/tools/tabata': 'Tabata timer',
  '/tools/merkin-ladder': 'Merkin ladder',
  '/chat': 'Chat',
  '/chat/:id': 'A chat channel',
  '/mcp': 'Claude connector',
  '/fng': 'New to F3',
  '/invite': 'Invite',
  '/welcome': 'Welcome',
  '/sign-in': 'Sign in',
  '/:year': 'Beatdown Breakdown',
  '/admin': 'Admin',
};

/** Routes that are plumbing rather than a part of the app to judge. */
const NOT_A_PAGE = new Set(['/admin', '/welcome', '/sign-in']);

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOURS = Array.from({length: 24}, (_, hour) => hour);

/** The order each tally is drawn in, so a colour always means the same thing. */
const ORDER: {[dimension: string]: string[]} = {
  device: ['phone', 'desktop', 'tablet'],
  os: ['iOS', 'Android', 'macOS', 'Windows', 'Linux'],
  browser: ['Safari', 'Chrome', 'Edge', 'Firefox', 'Samsung Internet'],
  screen: ['Under 400', '400-599', '600-899', '900-1279', '1280+'],
  app: ['browser', 'installed', 'ios-app', 'android-app'],
  theme: ['dark', 'light'],
};

const PART_NAMES: {[key: string]: string} = {
  phone: 'Phone',
  desktop: 'Computer',
  tablet: 'Tablet',
  browser: 'In a browser',
  installed: 'Added to the home screen',
  'ios-app': 'iPhone app',
  'android-app': 'Android app',
  dark: 'Dark',
  light: 'Light',
  'Under 400': 'Under 400 px',
  '400-599': '400 to 599 px',
  '600-899': '600 to 899 px',
  '900-1279': '900 to 1,279 px',
  '1280+': '1,280 px and up',
};

/** The stretch each period is set against, in words. */
const WORDS: {[period in UsagePeriod]: {now: string; before: string}} = {
  day: {now: 'today', before: 'yesterday'},
  week: {now: 'the last 7 days', before: 'the 7 days before'},
  month: {now: 'the last 30 days', before: 'the 30 days before'},
  year: {now: 'the last 12 months', before: 'the 12 months before'},
};

const FEED_LIMIT = 30;

const PAGES_SHOWN = 12;
const CLICKS_SHOWN = 15;
const PEOPLE_SHOWN = 25;
const IGNORED_SHOWN = 12;
const SOURCES_SHOWN = 6;
/** What stands in for a face when it is a program looking at the app. */
const BOT_ICON = 'hardware-chip-outline';

function isBot(row: {kind: BotVerdict|''}): boolean {
  return row.kind === 'bot' || row.kind === 'likely';
}

/** What to call a device nobody has put a name to. */
function anonymous(kind: BotVerdict|'', device: string): string {
  return kind === 'bot' ? `A bot on ${device}` :
      kind === 'likely' ? `Probably a bot on ${device}` :
                          `Someone on ${device}`;
}

/** "Boise, ID" at home, "Frankfurt, DE" abroad, '' when nobody knows. */
function placeName(net: AnalyticsNet|undefined): string {
  if (!net) return '';
  const parts = net.country === 'US' ? [net.city, net.region || 'US'] :
                                       [net.city, net.country];
  return parts.filter(part => !!part).join(', ');
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

function share(count: number, total: number): string {
  if (!total || !count) return '0%';
  const pct = count / total * 100;
  return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

function sum(tally: Tally|undefined): number {
  return Object.values(tally ?? {}).reduce((all, n) => all + (n || 0), 0);
}

function addInto(into: Tally, from: Tally|undefined) {
  for (const [key, n] of Object.entries(from ?? {})) {
    into[key] = (into[key] ?? 0) + (n || 0);
  }
}

/** A page's name mid-sentence: "a backblast", not "A backblast". */
function inline(name: string): string {
  return name.replace(/^A /, 'a ');
}

/** "12a", "3p": short enough for the top of a heatmap. */
function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h}${hour < 12 ? 'a' : 'p'}`;
}

/**
 * How the app is being used, for its admins: who came, what they opened and
 * tapped, what nobody touched, when, and on what. Reads only the day totals
 * and the recent devices, so it loads in a moment.
 */
@Component({
  selector: 'app-usage',
  templateUrl: './usage.component.html',
  styleUrls: ['./usage.component.scss'],
})
export class UsageComponent implements OnInit, OnDestroy {
  readonly periods: {value: UsagePeriod; label: string}[] = [
    {value: 'day', label: 'Day'},
    {value: 'week', label: 'Week'},
    {value: 'month', label: 'Month'},
    {value: 'year', label: 'Year'},
  ];
  readonly weekdays = WEEKDAYS;
  readonly hours = HOURS;

  period: UsagePeriod = 'week';
  metric: Metric = 'people';

  // ── Right now ───────────────────────────────────────────────────────
  /** Undefined until the listener has answered once. */
  live?: LiveTile[];
  liveCount = 0;
  /** How many of them look like programs rather than men. */
  liveBots = 0;
  /** The live view holds no more than this; at it, there may be more. */
  liveFull = false;
  /** Where they are calling from, busiest address first. */
  liveSources: LiveSource[] = [];
  liveError = '';
  /** The avatar being read: its page, last click and device. */
  livePick?: LivePerson;
  feed: LiveEvent[] = [];
  /** Ticks, so "20 sec ago" keeps moving. */
  now = Date.now();
  sampling = false;
  private liveSub?: Subscription;
  private clock?: ReturnType<typeof setInterval>;
  private liveBefore?: Map<string, LiveUser>;
  private feedId = 0;
  data?: UsageData;
  loading = false;
  error = '';
  /** Nothing at all was recorded in the range. */
  empty = false;
  updatedLabel = '';

  tiles: Tile[] = [];
  columns: Column[] = [];
  ticks: Tick[] = [];
  axis: {left: number; label: string}[] = [];
  hover: number|null = null;

  pages: Ranked[] = [];
  showAllPages = false;
  ignored: Ranked[] = [];
  showAllIgnored = false;
  /** Routes nobody opened at all. */
  untouched = 0;
  clicks: Ranked[] = [];
  showAllClicks = false;

  heat: HeatRow[] = [];
  heatPeak = '';
  heatHover?: {row: number; cell: HeatCell};

  breakdowns: Breakdown[] = [];

  people: Person[] = [];
  showAllPeople = false;
  /** How many of them we know by name. */
  namedPeople = 0;
  botPeople = 0;

  private peopleNow = 0;
  private peopleBefore = 0;

  constructor(
      private readonly usage: UsageDataService,
      private readonly router: Router,
  ) {}

  ngOnInit() {
    this.sampling = this.usage.sampling;
    this.load();
    this.watch();
  }

  ngOnDestroy() {
    this.unwatch();
  }

  /** Nobody is looking at a hidden tab, so it stops listening. */
  @HostListener('document:visibilitychange')
  onVisibility() {
    if (document.hidden) {
      this.unwatch();
    } else {
      this.watch();
    }
  }

  setPeriod(period: UsagePeriod) {
    if (period === this.period && this.data) return;
    this.period = period;
    this.load();
  }

  // ── Right now ───────────────────────────────────────────────────────
  private watch() {
    if (this.liveSub) return;
    this.liveError = '';
    this.liveSub = this.usage.live$().subscribe({
      next: people => this.onLive(people),
      error: (e: {code?: string}) => {
        this.liveSub = undefined;
        this.live = [];
        this.liveCount = 0;
        this.liveBots = 0;
        this.liveSources = [];
        this.liveError = e?.code === 'permission-denied' ?
            'Only admins can see who is in the app.' :
            'The live view lost its connection.';
      },
    });
    this.clock = setInterval(() => this.now = Date.now(), 5000);
  }

  private unwatch() {
    this.liveSub?.unsubscribe();
    this.liveSub = undefined;
    if (this.clock) clearInterval(this.clock);
    this.clock = undefined;
    // what happened while nobody was watching isn't "just now"
    this.liveBefore = undefined;
  }

  private onLive(people: LiveUser[]) {
    this.now = Date.now();
    const rows = people.map(person => this.toLivePerson(person));

    // what changed since the last answer goes on the feed
    const before = this.liveBefore;
    if (before) {
      for (const person of people) {
        const was = before.get(person.key);
        const row = rows.find(r => r.key === person.key)!;
        if (!was || was.path !== person.path) {
          this.addEvent(
              row, 'opened', inline(this.pageName(person.page)),
              person.lastSeen);
        }
        if (person.action && person.actionAt &&
            (!was || person.actionAt > was.actionAt)) {
          this.addEvent(
              row, 'clicked', this.clickName(person.action), person.actionAt);
        }
      }
    }
    this.liveBefore = new Map(people.map(person => [person.key, person]));

    const tiles = new Map<string, LiveTile>();
    for (const row of rows) {
      const tile = tiles.get(row.page) ??
          {key: row.page, name: this.pageName(row.page), people: []};
      tile.people.push(row);
      tiles.set(row.page, tile);
    }
    // busiest first; a tie keeps its order by name so tiles don't jump about
    this.live = Array.from(tiles.values())
                    .sort(
                        (a, b) => b.people.length - a.people.length ||
                            a.name.localeCompare(b.name));
    this.live.forEach(
        tile => tile.people.sort((a, b) => a.display.localeCompare(b.display)));
    this.liveCount = rows.length;
    this.liveBots = rows.filter(isBot).length;
    this.liveFull = people.length >= LIVE_LIMIT;
    this.liveSources = this.sourcesOf(rows);
    if (this.livePick) {
      this.livePick = rows.find(row => row.key === this.livePick!.key);
    }
  }

  /** The addresses the people on the board are calling from, busiest first. */
  private sourcesOf(rows: LivePerson[]): LiveSource[] {
    const sources = new Map<string, LiveSource>();
    for (const row of rows) {
      if (!row.ip) continue;
      const source = sources.get(row.ip) ?? {
        key: row.ip,
        ip: row.ip,
        where: row.where,
        host: row.host,
        count: 0,
        bots: 0,
      };
      source.count++;
      if (isBot(row)) source.bots++;
      sources.set(row.ip, source);
    }
    return Array.from(sources.values())
        .sort((a, b) => b.count - a.count || a.ip.localeCompare(b.ip))
        .slice(0, SOURCES_SHOWN);
  }

  private toLivePerson(person: LiveUser): LivePerson {
    const device = this.deviceLabel(person.dev);
    // a name is a man, whatever his browser looks like
    const kind = person.name ? 'human' : person.bot?.verdict ?? '';
    return {
      key: person.key,
      name: person.name,
      display: person.name || anonymous(kind, device),
      icon: kind === 'bot' || kind === 'likely' ? BOT_ICON :
                                                  this.deviceIcon(person.dev),
      kind,
      why: (person.bot?.why ?? []).join('; '),
      where: placeName(person.net),
      ip: person.net?.ip ?? '',
      host: person.net?.host ?? '',
      path: person.path,
      page: person.page,
      action: person.action ? this.clickName(person.action) : '',
      actionAt: person.actionAt,
      lastSeen: person.lastSeen,
      device,
    };
  }

  private addEvent(person: LivePerson, verb: string, what: string, at: number) {
    this.feed = [
      {
        id: ++this.feedId,
        who: person.display,
        name: person.name,
        icon: person.icon,
        verb,
        what,
        at: Math.min(at || Date.now(), Date.now()),
      },
      ...this.feed,
    ].slice(0, FEED_LIMIT);
  }

  /** The mouse is over an avatar, or the keyboard is on it. */
  pointLive(person: LivePerson) {
    if (this.livePick?.key !== person.key) this.pointedAt = Date.now();
    this.livePick = person;
  }

  /**
   * A click on the avatar being read puts it away. A tap on a phone points
   * and clicks in one go, and that click must not undo the pointing.
   */
  pickLive(person: LivePerson) {
    const shown = this.livePick?.key === person.key && !this.justPointed;
    this.livePick = shown ? undefined : person;
  }

  /** When the mouse last landed on something new, to tell a tap's own click. */
  private pointedAt = 0;

  private get justPointed(): boolean {
    return Date.now() - this.pointedAt < 500;
  }

  /** "Just now", "40 sec ago", "3 min ago": for the things on the live view. */
  since(at: number): string {
    const seconds = Math.max(0, Math.round((this.now - at) / 1000));
    if (seconds < 10) return 'Just now';
    if (seconds < 60) return `${Math.floor(seconds / 10) * 10} sec ago`;
    return `${Math.floor(seconds / 60)} min ago`;
  }

  /** "Link: /pax/:name" reads better as where it goes. */
  private clickName(label: string): string {
    const link = /^Link:\s*(\S+)$/.exec(label);
    return link ? `Link to ${inline(this.pageName(link[1]))}` : label;
  }

  private deviceIcon(dev: AnalyticsDevice|undefined): string {
    return dev?.type === 'desktop' ? 'desktop-outline' :
        dev?.type === 'tablet' ? 'tablet-portrait-outline' :
                                 'phone-portrait-outline';
  }

  trackById(_: number, event: LiveEvent): number {
    return event.id;
  }

  refresh() {
    this.load();
  }

  setMetric(metric: Metric) {
    this.metric = metric;
    this.buildColumns();
  }

  /** A day is charted by the hour, and only page views are kept that way. */
  get hourly(): boolean {
    return this.period === 'day';
  }

  /** What the chart is showing: always page views when it is by the hour. */
  get charted(): Metric {
    return this.hourly ? 'views' : this.metric;
  }

  get chartTitle(): string {
    if (this.hourly) return 'Page views by the hour today';
    const title = METRICS.find(m => m.key === this.metric)!.chart;
    return this.period === 'year' ? title.replace('each day', 'each month') :
                                    title;
  }

  /** "day", "month" or "hour": what one column is. */
  get columnWord(): string {
    return this.hourly ? 'hour' : this.period === 'year' ? 'month' : 'day';
  }

  get visiblePages(): Ranked[] {
    return this.showAllPages ? this.pages : this.pages.slice(0, PAGES_SHOWN);
  }

  get visibleIgnored(): Ranked[] {
    return this.showAllIgnored ? this.ignored :
                                 this.ignored.slice(0, IGNORED_SHOWN);
  }

  get visibleClicks(): Ranked[] {
    return this.showAllClicks ? this.clicks :
                                this.clicks.slice(0, CLICKS_SHOWN);
  }

  get visiblePeople(): Person[] {
    return this.showAllPeople ? this.people :
                                this.people.slice(0, PEOPLE_SHOWN);
  }

  get pagesHidden(): number {
    return Math.max(0, this.pages.length - PAGES_SHOWN);
  }

  get ignoredHidden(): number {
    return Math.max(0, this.ignored.length - IGNORED_SHOWN);
  }

  get clicksHidden(): number {
    return Math.max(0, this.clicks.length - CLICKS_SHOWN);
  }

  get peopleHidden(): number {
    return Math.max(0, this.people.length - PEOPLE_SHOWN);
  }

  /** "the last 30 days" */
  get rangeWords(): string {
    return WORDS[this.period].now;
  }

  /** "in the last 30 days", or just "today" */
  get inWords(): string {
    return this.period === 'day' ? 'today' : `in ${this.rangeWords}`;
  }

  /** "the 30 days before" */
  get beforeWords(): string {
    return WORDS[this.period].before;
  }

  private async load() {
    this.loading = true;
    this.error = '';
    this.hover = null;
    const period = this.period;
    try {
      const data = await this.usage.load(period);
      // the period was changed again while this one was on its way
      if (period !== this.period) return;
      this.data = data;
      this.build(data);
    } catch (e) {
      if (period !== this.period) return;
      const code = (e as {code?: string})?.code ?? '';
      this.error = code === 'permission-denied' ?
          'Only admins can see how the app is used.' :
          'The usage numbers didn\'t load. Check your connection and try again.';
    } finally {
      if (period === this.period) this.loading = false;
    }
  }

  private build(data: UsageData) {
    this.updatedLabel = new Date(data.loadedAt).toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    });
    this.empty = data.current.every(day => !day.views && !day.clicks) &&
        data.users.length === 0;

    this.buildPeople(data);
    this.buildTiles(data);
    this.buildColumns();
    this.buildPages(data.current);
    this.buildClicks(data.current);
    this.buildHeat(data.current);
    this.buildBreakdowns(data.current);
  }

  // ── The four numbers ────────────────────────────────────────────────
  private buildTiles(data: UsageData) {
    const total = (days: AnalyticsDay[], key: 'sessions'|'views'|'clicks') =>
        days.reduce((all, day) => all + (day[key] || 0), 0);
    const now: {[key in Metric]: number} = {
      people: this.peopleNow,
      sessions: total(data.current, 'sessions'),
      views: total(data.current, 'views'),
      clicks: total(data.current, 'clicks'),
    };
    const before: {[key in Metric]: number} = {
      people: this.peopleBefore,
      sessions: total(data.previous, 'sessions'),
      views: total(data.previous, 'views'),
      clicks: total(data.previous, 'clicks'),
    };

    this.tiles = METRICS.map(({key, label}) => {
      const a = now[key];
      const b = before[key];
      let dir: Dir = 'flat';
      let delta = 'No change';
      // a year ago is further back than a device's own history goes
      if (key === 'people' && !data.previousStart) {
        return {key, label, value: fmt(a), dir, delta: '', from: ''};
      }
      if (b === 0 && a > 0) {
        dir = 'up';
        delta = 'New';
      } else if (b > 0 && a !== b) {
        const pct = (a - b) / b * 100;
        dir = pct > 0 ? 'up' : 'down';
        const size = Math.abs(pct) < 1 ? '<1' : fmt(Math.abs(pct));
        delta = `${pct > 0 ? '+' : '\u2212'}${size}%`;
      }
      return {
        key,
        label,
        value: fmt(a),
        dir,
        delta,
        from: `from ${fmt(b)}`,
      };
    });
  }

  // ── Day by day ──────────────────────────────────────────────────────
  private buildColumns() {
    const data = this.data;
    const days = data?.current ?? [];
    const metric = this.charted;
    const utc = (date: Date, options: Intl.DateTimeFormatOptions) =>
        date.toLocaleDateString('en-US', {...options, timeZone: 'UTC'});

    let columns: Column[];
    if (this.hourly) {
      // today, hour by hour, up to the hour it is now
      const today = days[days.length - 1];
      const upTo = boiseHour(data?.loadedAt);
      columns = HOURS.filter(hour => hour <= upTo || !!today?.hours?.[hour])
                    .map(hour => ({
                           day: String(hour),
                           label: this.hourRange(hour),
                           people: 0,
                           sessions: 0,
                           views: today?.hours?.[hour] || 0,
                           clicks: 0,
                           height: 0,
                         }));
    } else {
      columns = days.map(day => {
        const date = dayToDate(day.day);
        return {
          day: day.day,
          label: this.period === 'year' ?
              utc(date, {month: 'long', year: 'numeric'}) :
              utc(date, {weekday: 'short', month: 'short', day: 'numeric'}),
          people: day.visitors || 0,
          sessions: day.sessions || 0,
          views: day.views || 0,
          clicks: day.clicks || 0,
          height: 0,
        };
      });
    }

    const max = Math.max(1, ...columns.map(column => column[metric]));
    const step = [
      1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000,
      10000, 20000, 25000, 50000
    ].find(s => max / s <= 4) ?? 100000;
    const top = Math.ceil(max / step) * step;
    this.ticks = [];
    for (let v = 0; v <= top; v += step) {
      this.ticks.push({
        label: v >= 10000 ? `${v / 1000}K` : fmt(v),
        bottom: v / top * 100,
      });
    }
    columns.forEach(column => column.height = column[metric] / top * 100);
    this.columns = columns;

    // a day names every third hour, a week every day, a month every
    // Monday, a year every other month
    const count = columns.length;
    this.axis = [];
    columns.forEach((column, i) => {
      const left = (i + 0.5) / count * 100;
      if (this.hourly) {
        const hour = Number(column.day);
        if (hour % 3 === 0) this.axis.push({left, label: hourLabel(hour)});
        return;
      }
      const date = dayToDate(column.day);
      if (this.period === 'week') {
        this.axis.push({left, label: utc(date, {weekday: 'short', day: 'numeric'})});
      } else if (this.period === 'month') {
        if (date.getUTCDay() === 1) {
          this.axis.push({left, label: utc(date, {month: 'short', day: 'numeric'})});
        }
      } else {
        const january = date.getUTCMonth() === 0;
        this.axis.push({
          left,
          label: utc(date, january || i === 0 ? {month: 'short', year: '2-digit'} : {month: 'short'}),
        });
      }
    });
  }

  onKey(event: KeyboardEvent) {
    const last = this.columns.length - 1;
    if (last < 0) return;
    if (event.key === 'ArrowLeft') {
      this.hover = Math.max(0, (this.hover ?? last + 1) - 1);
    } else if (event.key === 'ArrowRight') {
      this.hover = Math.min(last, (this.hover ?? last - 1) + 1);
    } else if (event.key === 'Escape') {
      this.hover = null;
    } else {
      return;
    }
    event.preventDefault();
  }

  point(index: number) {
    if (this.hover !== index) this.pointedAt = Date.now();
    this.hover = index;
  }

  toggle(index: number) {
    this.hover = this.hover === index && !this.justPointed ? null : index;
  }

  get tipLeft(): number {
    if (this.hover === null || !this.columns.length) return 0;
    return (this.hover + 0.5) / this.columns.length * 100;
  }

  get tipAlign(): 'start'|'end' {
    return this.tipLeft < 50 ? 'start' : 'end';
  }

  // ── What gets used, and what doesn't ────────────────────────────────
  pageName(pattern: string): string {
    return PAGE_NAMES[pattern] ?? pattern;
  }

  private buildPages(days: AnalyticsDay[]) {
    const views: Tally = {};
    days.forEach(day => addInto(views, day.pages));
    const total = sum(views);
    const top = Math.max(1, ...Object.values(views));

    const row = (pattern: string, count: number): Ranked => ({
      key: pattern,
      name: this.pageName(pattern),
      detail: pattern,
      count,
      share: share(count, total),
      width: count / top * 100,
    });

    this.pages = Object.entries(views)
                     .filter(([, count]) => count > 0)
                     .sort((a, b) => b[1] - a[1])
                     .map(([pattern, count]) => row(pattern, count));

    // every page the app has, least used first
    const known = new Set<string>(Object.keys(PAGE_NAMES));
    for (const route of this.router.config) {
      if (!route.path || route.redirectTo !== undefined) continue;
      if (route.path.includes('*')) continue;
      known.add(`/${route.path}`);
    }
    const all = Array.from(known)
                    .filter(pattern => !NOT_A_PAGE.has(pattern))
                    .map(pattern => row(pattern, views[pattern] ?? 0))
                    .sort(
                        (a, b) => a.count - b.count ||
                            a.name.localeCompare(b.name));
    this.untouched = all.filter(page => page.count === 0).length;
    // nobody opening it, or next to nobody: under 1 view in 100
    const quiet = Math.max(1, total * 0.01);
    this.ignored = all.filter(page => page.count === 0 || page.count < quiet);
  }

  private buildClicks(days: AnalyticsDay[]) {
    const tally: Tally = {};
    days.forEach(day => addInto(tally, day.clicksBy));
    const total = sum(tally);
    const top = Math.max(1, ...Object.values(tally));

    this.clicks =
        Object.entries(tally)
            .filter(([, count]) => count > 0)
            .sort((a, b) => b[1] - a[1])
            .map(([key, count]) => {
              const at = key.indexOf(CLICK_SEPARATOR);
              const page = at >= 0 ? key.slice(0, at) : '';
              const label =
                  at >= 0 ? key.slice(at + CLICK_SEPARATOR.length) : key;
              return {
                key,
                name: this.clickName(label),
                detail: page ? `on ${inline(this.pageName(page))}` : '',
                count,
                share: share(count, total),
                width: count / top * 100,
              };
            });
  }

  // ── When ────────────────────────────────────────────────────────────
  private buildHeat(days: AnalyticsDay[]) {
    // Monday first; the tally's own weekdays start on Sunday
    const grid = WEEKDAYS.map(() => HOURS.map(() => 0));
    for (const day of days) {
      for (const [key, count] of Object.entries(day.grid ?? {})) {
        const [weekday, hour] = key.split('-').map(Number);
        if (!(weekday >= 0 && weekday < 7 && hour >= 0 && hour < 24)) continue;
        grid[(weekday + 6) % 7][hour] += count || 0;
      }
    }
    const max = Math.max(0, ...grid.map(row => Math.max(...row)));
    let peak = {row: 0, hour: 0, count: 0};

    this.heat = grid.map((row, r) => ({
      day: WEEKDAYS[r],
      cells: row.map((count, hour) => {
        if (count > peak.count) peak = {row: r, hour, count};
        return {
          hour,
          count,
          level: !count || !max ? 0 : Math.max(1, Math.ceil(count / max * 4)),
          label: `${WEEKDAYS[r]} ${this.hourRange(hour)}`,
        };
      }),
    }));
    this.heatPeak = peak.count ?
        `Busiest: ${this.fullDay(peak.row)} ${this.hourRange(peak.hour)}` :
        '';
    this.heatHover = undefined;
  }

  hourTick(hour: number): string {
    return hour % 3 === 0 ? hourLabel(hour) : '';
  }

  /** "5 to 6 am" */
  hourRange(hour: number): string {
    const end = (hour + 1) % 24;
    const h = (n: number) => n % 12 === 0 ? 12 : n % 12;
    const half = (n: number) => n < 12 ? 'am' : 'pm';
    return half(hour) === half(end) ? `${h(hour)} to ${h(end)} ${half(end)}` :
                                      `${h(hour)} ${half(hour)} to ${h(end)} ${
                                          half(end)}`;
  }

  private fullDay(row: number): string {
    return [
      'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays',
      'Sundays'
    ][row];
  }

  showCell(row: number, cell: HeatCell) {
    this.heatHover = {row, cell};
  }

  // ── On what ─────────────────────────────────────────────────────────
  private buildBreakdowns(days: AnalyticsDay[]) {
    const make =
        (title: string, note: string,
         dimension: 'device'|'os'|'browser'|'screen'|'app'|'theme'):
            Breakdown => {
          const tally: Tally = {};
          days.forEach(day => addInto(tally, day[dimension]));
          const total = sum(tally);
          const order = ORDER[dimension];
          const parts: Part[] = [];
          let other = 0;
          for (const [key, count] of Object.entries(tally)) {
            if (!count) continue;
            const slot = order.indexOf(key) + 1;
            if (!slot) {
              other += count;
              continue;
            }
            parts.push({
              name: PART_NAMES[key] ?? key,
              count,
              share: share(count, total),
              width: count / total * 100,
              slot,
            });
          }
          parts.sort((a, b) => a.slot - b.slot);
          if (other) {
            parts.push({
              name: 'Other',
              count: other,
              share: share(other, total),
              width: other / total * 100,
              slot: 0,
            });
          }
          return {
            title,
            note,
            parts,
            summary: parts.map(part => `${part.name} ${part.share}`).join(', '),
          };
        };

    this.breakdowns = [
      make('Device', 'What it was opened on', 'device'),
      make('System', 'iPhone, Android or a computer', 'os'),
      make('Browser', 'What it ran in', 'browser'),
      make('Screen width', 'How wide the app had to fit', 'screen'),
      make('How it was opened', 'A browser tab or an installed app', 'app'),
      make('Theme', 'Dark or light', 'theme'),
    ].filter(breakdown => breakdown.parts.length > 0);
  }

  // ── Who ─────────────────────────────────────────────────────────────
  private buildPeople(data: UsageData) {
    // days are "2026-12-30", so they compare as text
    const inRange = (day: string) => day >= data.start && day <= data.end;
    const inPrevious = (day: string) =>
        !!data.previousStart && day >= data.previousStart && day < data.start;

    interface Group {
      key: string;
      name: string;
      devices: AnalyticsUser[];
    }
    const groups = new Map<string, Group>();
    for (const user of data.users) {
      const name = (user.name ?? '').trim();
      // a PAX on his phone and his laptop is one man
      const key = name ? `pax:${name.toLowerCase()}` : `dev:${user.vid}`;
      const group = groups.get(key) ?? {key, name, devices: []};
      group.devices.push(user);
      groups.set(key, group);
    }

    let before = 0;
    const people: Person[] = [];
    for (const group of groups.values()) {
      const activeDays = new Set<string>();
      let views = 0;
      let wasBefore = false;
      const pages: Tally = {};
      for (const device of group.devices) {
        for (const [day, count] of Object.entries(device.days ?? {})) {
          if (!count) continue;
          if (inRange(day)) {
            activeDays.add(day);
            views += count;
          } else if (inPrevious(day)) {
            wasBefore = true;
          }
        }
        addInto(pages, device.pages);
      }
      if (wasBefore) before++;
      if (activeDays.size === 0) continue;

      const latest = group.devices.reduce(
          (best, device) => device.lastSeen > best.lastSeen ? device : best);
      const device = this.deviceLabel(latest.dev);
      const signedIn = group.devices.some(d => d.src === 'auth');
      const verdict = group.name ? 'human' : latest.bot?.verdict ?? '';
      const bot = verdict === 'bot' || verdict === 'likely';
      const favorite =
          Object.entries(pages).sort((a, b) => b[1] - a[1])[0]?.[0] ??
          latest.lastPage;
      people.push({
        key: group.key,
        name: group.name,
        display: group.name || anonymous(verdict, device),
        link: group.name ? `/pax/${group.name.toLowerCase()}` : undefined,
        how: bot ? (latest.bot?.why[0] ?? 'Looks like a program') :
            !group.name ? 'Not signed in' :
                          signedIn ? 'Signed in' : 'Picked his name',
        bot,
        where: placeName(latest.net),
        whereTitle: [latest.net?.ip, latest.net?.host].filter(Boolean).join(' · '),
        lastSeen: latest.lastSeen,
        lastSeenLabel: this.ago(latest.lastSeen, data.loadedAt),
        daysActive: activeDays.size,
        views,
        favorite: favorite ? this.pageName(favorite) : '',
        device,
        icon: bot ? BOT_ICON : this.deviceIcon(latest.dev),
        more: group.devices.length > 1 ?
            `+${group.devices.length - 1} more` :
            '',
      });
    }

    this.people =
        people.sort((a, b) => b.views - a.views || b.lastSeen - a.lastSeen);
    this.namedPeople = people.filter(person => person.name).length;
    this.botPeople = people.filter(person => person.bot).length;
    this.peopleNow = people.length;
    this.peopleBefore = before;
  }

  /** "iPhone Safari", "Windows Edge" */
  private deviceLabel(dev: AnalyticsDevice|undefined): string {
    if (!dev) return 'an unknown device';
    const os = dev.os === 'iOS' ? (dev.type === 'tablet' ? 'iPad' : 'iPhone') :
                                  dev.os;
    if (dev.app === 'ios-app' || dev.app === 'android-app') return `${os} app`;
    return [os, dev.browser].filter(part => part && part !== 'Other')
               .join(' ') ||
        'an unknown device';
  }

  /** "Just now", "20 min ago", "Yesterday", "Dec 12" */
  private ago(at: number, now: number): string {
    const minutes = Math.floor((now - at) / 60000);
    if (minutes < 2) return 'Just now';
    if (minutes < 60) return `${minutes} min ago`;
    const today = boiseDay(now);
    const day = boiseDay(at);
    if (day === today) return `${Math.floor(minutes / 60)} hr ago`;
    const gap =
        Math.round((dayToDate(today).getTime() - dayToDate(day).getTime()) /
                   86400000);
    if (gap === 1) return 'Yesterday';
    if (gap < 7) return `${gap} days ago`;
    return dayToDate(day).toLocaleDateString(
        'en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});
  }

  trackByKey(_: number, row: {key: string}): string {
    return row.key;
  }

  trackByDay(_: number, column: Column): string {
    return column.day;
  }
}
