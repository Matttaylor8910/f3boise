import {Backblast} from 'types';

/**
 * Momentum: is attendance speeding up or slowing down?
 *
 * Everything here compares a recent window (the last N weeks) against the N
 * weeks right before it. Weeks are seven-day blocks counted back from
 * yesterday, not calendar weeks: both windows then hold the same number of
 * each weekday (an AO that meets Tue/Thu gets the same number of chances in
 * each), and there is never a half-finished week at the end. Today is left
 * out because its backblasts are usually still being posted.
 *
 * Big events (a convergence, a flag plant, an anniversary) are set aside
 * first. One draws several AOs' worth of PAX to a single beatdown while the
 * AOs around it close for the day, so it reads as a spike at the host and a
 * dip everywhere else, and neither says anything about how an AO is doing.
 * Each is swapped for the day the AO would ordinarily have had: see
 * `findBigEvents` and `typicalDay`.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS_IN_WEEK = 7;
/** 52 weeks back: the same weekdays, a year ago. */
const YEAR_DAYS = 364;

/** Totals for a stretch of days. */
export interface PeriodStats {
  posts: number;
  bds: number;
  /** Unique PAX who posted at least once. */
  pax: number;
  /** PAX whose first post ever (at these AOs) fell in this stretch. */
  newPax: number;
  /** Posts per beatdown; 0 when there were no beatdowns. */
  avg: number;
}

/** A beatdown far bigger than its AO's ordinary day. */
export interface BigEvent {
  id: string;
  date: string;
  ao: string;
  title: string;
  /** PAX who posted at it. */
  count: number;
}

/** One seven-day block of the trend. */
export interface WeekPoint extends PeriodStats {
  /** First and last day of the block, YYYY-MM-DD. */
  start: string;
  end: string;
  /** Big events in the block: set aside from its numbers. */
  events: BigEvent[];
}

export interface AoMomentum {
  /** Display name. */
  ao: string;
  /** Lowercased segment for /ao/:name. */
  route: string;
  now: PeriodStats;
  before: PeriodStats;
  /** Weekly posts, oldest first, for the sparkline. */
  spark: number[];
  /** No beatdowns in the window before: nothing to compare against. */
  isNew: boolean;
}

export interface PaxMomentum {
  name: string;
  now: number;
  before: number;
  /** now - before, in posts. */
  delta: number;
  /** First ever post (in this scope) fell inside the recent window. */
  isNew: boolean;
}

export interface Momentum {
  windowWeeks: number;
  /** The trend, oldest week first. */
  weeks: WeekPoint[];
  now: PeriodStats;
  before: PeriodStats;
  /** The same weeks a year ago; undefined when the history doesn't reach. */
  lastYear?: PeriodStats;
  /** Big events set aside from the two windows, newest first. */
  events: BigEvent[];
  /** Every AO with a beatdown in either window, biggest gain in posts first. */
  aos: AoMomentum[];
  /** Every PAX who posted in either window. */
  pax: PaxMomentum[];
  /** Whether there is anything to draw at all. */
  hasData: boolean;
}

export interface MomentumOptions {
  /** Length of the recent window, and of the one before it. */
  windowWeeks: number;
  /** How many weeks the trend covers. */
  trendWeeks?: number;
  /** How many weeks each AO's sparkline covers. */
  sparkWeeks?: number;
  /** Leave an AO (by its backblast name) out of the per-AO list. */
  skipAo?: (ao: string) => boolean;
  /** Display name for an AO. */
  aoName?: (ao: string) => string;
  /**
   * Every AO's backblasts, when `backblasts` is only a part of them: a
   * convergence somewhere else is why an AO here was closed that day.
   */
  everyAo?: Backblast[];
  /** "Now", for tests. */
  today?: Date;
}

/** Whole days since the epoch for a YYYY-MM-DD date. */
function dayNumber(date: string): number {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

function dayString(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Big events
// ---------------------------------------------------------------------------
// The thresholds were set against two and a half years of Boise backblasts:
// they catch every convergence, flag plant and anniversary in them, and leave
// alone the good mornings (a Q-versus-Q, a hero WOD) that run at twice the
// usual crowd.

/** An AO's ordinary day is the median of this many beatdowns either side. */
const BASELINE_SPAN = 26;
/** Fewer neighbours than this and there is no ordinary day to judge by. */
const BASELINE_MIN = 6;
/** By the numbers alone: three times the ordinary day, and 12 PAX over it. */
const BIG_RATIO = 3;
const BIG_EXTRA = 12;
/** When the title says so, twice the ordinary day and 6 PAX over will do. */
const TITLED_RATIO = 2;
const TITLED_EXTRA = 6;
const EVENT_TITLE = /converg|flag\s*plant|anniversary|csaup|ruckmas/i;
/** A crowd this big means the AOs around it closed for the day. */
const CLOSES_OTHERS = 25;
/** The same weekday, this many weeks either side, shows what a day is worth. */
const NEIGHBOUR_WEEKS = [1, 2, 3];

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The beatdowns that were events and not an AO's ordinary morning: far above
 * the median of the beatdowns around them at the same AO, with a lower bar
 * when the title names a convergence, flag plant, anniversary or CSAUP.
 */
export function findBigEvents(backblasts: Backblast[]): BigEvent[] {
  const byAo = new Map<string, Backblast[]>();
  for (const bb of backblasts) {
    const key = bb.ao.trim().toLowerCase();
    const list = byAo.get(key);
    if (list) {
      list.push(bb);
    } else {
      byAo.set(key, [bb]);
    }
  }

  const events: BigEvent[] = [];
  for (const list of byAo.values()) {
    list.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    list.forEach((bb, index) => {
      const around = [
        ...list.slice(Math.max(0, index - BASELINE_SPAN), index),
        ...list.slice(index + 1, index + 1 + BASELINE_SPAN),
      ].map(other => other.pax.length);
      if (around.length < BASELINE_MIN) return;
      const usual = Math.max(1, median(around));
      const count = bb.pax.length;
      const titled = EVENT_TITLE.test(bb.title ?? '');
      const big = count >= usual * BIG_RATIO && count - usual >= BIG_EXTRA;
      const named = titled && count >= usual * TITLED_RATIO &&
          count - usual >= TITLED_EXTRA;
      if (big || named) {
        events.push({
          id: bb.id,
          date: bb.date.slice(0, 10),
          ao: bb.ao,
          title: (bb.title ?? '').trim(),
          count,
        });
      }
    });
  }
  return events;
}

/**
 * What an AO's day would ordinarily have been worth: the median of its
 * beatdowns on the same weekday in the weeks either side. Undefined when it
 * doesn't usually meet that weekday, so a day off is never filled in.
 */
function typicalDay(
    days: Map<number, number>, day: number, firstDay: number,
    lastDay: number): number|undefined {
  const found: number[] = [];
  let possible = 0;
  for (const weeks of NEIGHBOUR_WEEKS) {
    for (const other of [day - weeks * 7, day + weeks * 7]) {
      if (other < firstDay || other > lastDay) continue;
      possible++;
      const posts = days.get(other);
      if (posts !== undefined) found.push(posts);
    }
  }
  if (found.length < 3 || found.length < possible * 0.6) return undefined;
  return Math.round(median(found));
}

class Tally {
  posts = 0;
  bds = 0;
  newPax = 0;
  private readonly pax = new Set<string>();

  /** `newPax`: how many on this backblast were posting for the first time. */
  add(bb: Backblast, newPax: number) {
    this.bds++;
    this.posts += bb.pax.length;
    this.newPax += newPax;
    for (const name of bb.pax) this.pax.add(name);
  }

  /** An ordinary beatdown standing in for a day lost to a big event. */
  addTypical(posts: number) {
    this.bds++;
    this.posts += posts;
  }

  stats(): PeriodStats {
    return {
      posts: this.posts,
      bds: this.bds,
      pax: this.pax.size,
      newPax: this.newPax,
      avg: this.bds > 0 ? this.posts / this.bds : 0,
    };
  }
}

export function computeMomentum(
    backblasts: Backblast[], options: MomentumOptions): Momentum {
  const windowWeeks = options.windowWeeks;
  const trendWeeks = Math.max(options.trendWeeks ?? 52, windowWeeks * 2);
  const sparkWeeks = Math.max(options.sparkWeeks ?? 26, windowWeeks * 2);
  const aoName = options.aoName ?? ((ao: string) => ao);
  const today = options.today ?? new Date();
  // the last full day: yesterday, on the reader's own calendar
  const lastDay = Math.floor(
                      Date.UTC(
                          today.getFullYear(), today.getMonth(),
                          today.getDate()) /
                      DAY_MS) -
      1;
  const windowDays = windowWeeks * DAYS_IN_WEEK;

  // big events come out before anything is counted
  const everyEvent = findBigEvents(options.everyAo ?? backblasts);
  const eventIds = new Set(everyEvent.map(event => event.id));
  const eventsHere = new Map<string, BigEvent>();
  const all = backblasts;
  backblasts = [];
  for (const bb of all) {
    if (eventIds.has(bb.id)) {
      const event = everyEvent.find(found => found.id === bb.id)!;
      eventsHere.set(bb.id, {...event, ao: aoName(event.ao)});
    } else {
      backblasts.push(bb);
    }
  }

  const weekTallies = Array.from({length: trendWeeks}, () => new Tally());
  const weekEvents: BigEvent[][] = Array.from({length: trendWeeks}, () => []);
  const now = new Tally();
  const before = new Tally();
  const lastYear = new Tally();
  let oldestDaysAgo = -1;

  interface AoEntry {
    ao: string;
    route: string;
    now: Tally;
    before: Tally;
    spark: number[];
  }
  const aos = new Map<string, AoEntry>();
  const pax = new Map<string, {now: number; before: number; first: number}>();

  // every PAX's first post in this scope, however long ago
  for (const bb of backblasts) {
    const daysAgo = lastDay - dayNumber(bb.date);
    if (daysAgo < 0) continue;
    for (const name of bb.pax) {
      const entry = pax.get(name);
      if (!entry) {
        pax.set(name, {now: 0, before: 0, first: daysAgo});
      } else if (daysAgo > entry.first) {
        entry.first = daysAgo;
      }
    }
  }
  // a PAX is new once, even with two beatdowns on his first day
  const welcomed = new Set<string>();

  for (const bb of backblasts) {
    const daysAgo = lastDay - dayNumber(bb.date);
    if (daysAgo < 0) continue;  // today, or a date in the future
    oldestDaysAgo = Math.max(oldestDaysAgo, daysAgo);

    let newPax = 0;
    for (const name of bb.pax) {
      if (pax.get(name)!.first === daysAgo && !welcomed.has(name)) {
        welcomed.add(name);
        newPax++;
      }
    }

    const week = Math.floor(daysAgo / DAYS_IN_WEEK);
    if (week < trendWeeks) weekTallies[week].add(bb, newPax);

    const inNow = daysAgo < windowDays;
    const inBefore = !inNow && daysAgo < windowDays * 2;
    if (inNow) now.add(bb, newPax);
    if (inBefore) before.add(bb, newPax);
    if (daysAgo >= YEAR_DAYS && daysAgo < YEAR_DAYS + windowDays) {
      lastYear.add(bb, newPax);
    }

    if (inNow || inBefore) {
      for (const name of bb.pax) {
        const entry = pax.get(name)!;
        if (inNow) {
          entry.now++;
        } else {
          entry.before++;
        }
      }
    }

    if (week < sparkWeeks && !options.skipAo?.(bb.ao)) {
      const key = aoName(bb.ao);
      let entry = aos.get(key);
      if (!entry) {
        entry = {
          ao: key,
          route: bb.ao.trim().toLowerCase(),
          now: new Tally(),
          before: new Tally(),
          spark: new Array(sparkWeeks).fill(0),
        };
        aos.set(key, entry);
      }
      entry.spark[sparkWeeks - 1 - week] += bb.pax.length;
      if (inNow) entry.now.add(bb, 0);
      if (inBefore) entry.before.add(bb, 0);
    }
  }

  // The days big events took. An AO loses one to its own event, and to a
  // convergence big enough to have closed it. Each gets the day back as an
  // ordinary one, if it ordinarily meets that weekday and didn't anyway.
  const regular = new Map<string, {days: Map<number, number>; first: number}>();
  for (const bb of backblasts) {
    const day = dayNumber(bb.date);
    if (day > lastDay) continue;
    let entry = regular.get(bb.ao);
    if (!entry) {
      entry = {days: new Map(), first: day};
      regular.set(bb.ao, entry);
    }
    entry.days.set(day, (entry.days.get(day) ?? 0) + bb.pax.length);
    entry.first = Math.min(entry.first, day);
  }
  const closedEveryone = new Set<number>();
  for (const event of everyEvent) {
    if (event.count >= CLOSES_OTHERS) closedEveryone.add(dayNumber(event.date));
  }
  const ownEventDays = new Map<string, Set<number>>();
  for (const bb of all) {
    if (!eventIds.has(bb.id)) continue;
    const days = ownEventDays.get(bb.ao) ?? new Set<number>();
    days.add(dayNumber(bb.date));
    ownEventDays.set(bb.ao, days);
  }
  // an AO only known here by its event still had the day
  for (const ao of ownEventDays.keys()) {
    if (!regular.has(ao)) regular.set(ao, {days: new Map(), first: lastDay});
  }
  for (const [ao, entry] of regular) {
    const lost = new Set([...closedEveryone, ...(ownEventDays.get(ao) ?? [])]);
    for (const day of lost) {
      const daysAgo = lastDay - day;
      if (daysAgo < 0 || entry.days.has(day)) continue;
      const posts = typicalDay(entry.days, day, entry.first, lastDay);
      if (posts === undefined) continue;

      const week = Math.floor(daysAgo / DAYS_IN_WEEK);
      if (week < trendWeeks) weekTallies[week].addTypical(posts);
      const inNow = daysAgo < windowDays;
      const inBefore = !inNow && daysAgo < windowDays * 2;
      if (inNow) now.addTypical(posts);
      if (inBefore) before.addTypical(posts);
      if (daysAgo >= YEAR_DAYS && daysAgo < YEAR_DAYS + windowDays) {
        lastYear.addTypical(posts);
      }
      if (week < sparkWeeks && !options.skipAo?.(ao)) {
        const row = aos.get(aoName(ao));
        if (row) {
          row.spark[sparkWeeks - 1 - week] += posts;
          if (inNow) row.now.addTypical(posts);
          if (inBefore) row.before.addTypical(posts);
        }
      }
    }
  }

  const windowEvents: BigEvent[] = [];
  for (const event of eventsHere.values()) {
    const daysAgo = lastDay - dayNumber(event.date);
    if (daysAgo < 0) continue;
    oldestDaysAgo = Math.max(oldestDaysAgo, daysAgo);
    const week = Math.floor(daysAgo / DAYS_IN_WEEK);
    if (week < trendWeeks) weekEvents[week].push(event);
    if (daysAgo < windowDays * 2) windowEvents.push(event);
  }
  windowEvents.sort((a, b) => a.date < b.date ? 1 : -1);

  const weeks: WeekPoint[] = weekTallies
                                 .map((tally, week) => ({
                                        ...tally.stats(),
                                        events: weekEvents[week],
                                        start: dayString(
                                            lastDay - week * DAYS_IN_WEEK - 6),
                                        end: dayString(
                                            lastDay - week * DAYS_IN_WEEK),
                                      }))
                                 .reverse();

  const aoRows: AoMomentum[] =
      Array.from(aos.values())
          .map(entry => {
            const nowStats = entry.now.stats();
            const beforeStats = entry.before.stats();
            return {
              ao: entry.ao,
              route: entry.route,
              now: nowStats,
              before: beforeStats,
              spark: entry.spark,
              isNew: beforeStats.bds === 0,
            };
          })
          .filter(row => row.now.bds > 0 || row.before.bds > 0)
          .sort(
              (a, b) => (b.now.posts - b.before.posts) -
                      (a.now.posts - a.before.posts) ||
                  b.now.posts - a.now.posts);

  const paxRows: PaxMomentum[] = [];
  for (const [name, entry] of pax) {
    if (entry.now === 0 && entry.before === 0) continue;
    paxRows.push({
      name,
      now: entry.now,
      before: entry.before,
      delta: entry.now - entry.before,
      isNew: entry.first < windowDays,
    });
  }

  return {
    windowWeeks,
    weeks,
    now: now.stats(),
    before: before.stats(),
    // only a fair comparison when the history covers that whole window
    lastYear: oldestDaysAgo >= YEAR_DAYS + windowDays - 1 ?
        lastYear.stats() :
        undefined,
    events: windowEvents,
    aos: aoRows,
    pax: paxRows,
    hasData: weeks.some(week => week.bds > 0),
  };
}

/** Relative change from `before` to `now`; undefined when there's no base. */
export function pctChange(now: number, before: number): number|undefined {
  return before > 0 ? (now - before) / before : undefined;
}

/**
 * A y-axis for values up to `max`: a round top and three or four round
 * steps to get there.
 */
export function niceAxis(
    max: number, wholeNumbers = true): {top: number; ticks: number[]} {
  if (!(max > 0)) return {top: 1, ticks: [0, 1]};
  const rough = max / 4;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rough)));
  let step = [1, 2, 2.5, 5, 10]
                 .map(mult => mult * magnitude)
                 .find(candidate => candidate >= rough)!;
  // a count never needs a tick at 0.5
  if (wholeNumbers) step = Math.max(1, Math.ceil(step));
  const ticks: number[] = [];
  for (let tick = 0; tick < max + step - 1e-9; tick += step) {
    ticks.push(Math.round(tick * 1000) / 1000);
  }
  return {top: ticks[ticks.length - 1], ticks};
}
