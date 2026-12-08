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

/** One seven-day block of the trend. */
export interface WeekPoint extends PeriodStats {
  /** First and last day of the block, YYYY-MM-DD. */
  start: string;
  end: string;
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

  const weekTallies = Array.from({length: trendWeeks}, () => new Tally());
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

  const weeks: WeekPoint[] = weekTallies
                                 .map((tally, week) => ({
                                        ...tally.stats(),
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
