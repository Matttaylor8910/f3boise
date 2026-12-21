import {Injectable} from '@angular/core';
import * as moment from 'moment';
import {QLineUp, Workout} from 'types';

import {canonicalAoName} from '../../../constants';

import {BackblastService} from './backblast.service';
import {MilestoneService, PaxMilestone} from './milestone.service';
import {PreblastHcService} from './preblast-hc.service';
import {QService} from './q.service';
import {UtilService} from './util.service';
import {WorkoutService} from './workout.service';

export type BdDay = 'today'|'tomorrow'|'later';

const DATE_FORMAT = 'YYYY-MM-DD';
/** A workout with a start but no end on the calendar is assumed this long. */
const DEFAULT_DURATION_MINUTES = 60;

/** A beatdown on the calendar for today or tomorrow. */
export interface UpcomingBd {
  day: BdDay;
  /** YYYY-MM-DD */
  date: string;
  /** Display name, e.g. "Bleach". */
  ao: string;
  /** Backblast AO name (lowercase), the AO page route. */
  route: string;
  q: string|null;
  /** "5:15 AM", or '' when the calendar has no time. */
  time: string;
  /** Start time as "HH:mm:ss" for ordering, or '' when there is none. */
  start: string;
  address: string|null;
  icon: string;
  /** "Bootcamp", "Ruck/Hike", "Running"... as the workout list has it. */
  type: string;
  /** Co-Qs from the line up (lowercase); committed whether or not they HC. */
  coQs: string[];
  /**
   * PAX who have HC'd for it (lowercase), plus the co-Qs. Just the co-Qs
   * until `fillHcs` has run.
   */
  hcs: string[];
  /**
   * PAX due to cross a century here: the Q or an HC who is one post away.
   * Empty until `fillHcs` has run.
   */
  milestones: PaxMilestone[];
}

/** One day's beatdowns, in start-time order. */
export interface UpcomingDay {
  day: BdDay;
  /** YYYY-MM-DD */
  date: string;
  /** "Today · Tue, Oct 13" */
  label: string;
  bds: UpcomingBd[];
}

/**
 * What's next on the calendar: the rest of today's beatdowns, then
 * tomorrow's.
 *
 * Tomorrow comes straight from the scraper's workout list, which names
 * tomorrow's Q and whether the AO is closed. Today's beatdowns are kept
 * until each one ends, with the Q and closures read from the Q line up for
 * the day, so a PAX on the way to a 5:15 AM beatdown still sees who HC'd for
 * it rather than tomorrow's lineup.
 */
@Injectable({providedIn: 'root'})
export class UpcomingBdService {
  constructor(
      private readonly workoutService: WorkoutService,
      private readonly qService: QService,
      private readonly preblastHcService: PreblastHcService,
      private readonly utilService: UtilService,
      private readonly backblastService: BackblastService,
      private readonly milestoneService: MilestoneService,
  ) {}

  /**
   * Today's beatdowns that haven't ended yet, then tomorrow's. A day with
   * nothing on it is left out, so the result is empty only when neither day
   * has a beatdown.
   */
  async getUpcoming(): Promise<UpcomingDay[]> {
    const [today, tomorrow] =
        await Promise.all([this.getTodayRemaining(), this.getTomorrow()]);
    return [today, tomorrow].filter(day => day.bds.length > 0);
  }

  /** Tomorrow's beatdowns, as the scraper lists them. */
  async getTomorrow(): Promise<UpcomingDay> {
    const workouts = await this.workoutService.getAllData();
    const date = moment().add(1, 'day');

    const bds =
        workouts.filter(workout => workout.is_tomorrow && !workout.closed)
            .map(workout => this.toBd(workout, 'tomorrow', date, workout.tomorrows_q, []));
    return this.toDay('tomorrow', date, bds);
  }

  /**
   * Today's beatdowns that are still to come or in progress, with the Q
   * from today's line up. A beatdown drops off once its scheduled end time
   * has passed.
   */
  async getTodayRemaining(now = moment()): Promise<UpcomingDay> {
    const date = now.clone();
    const dateString = date.format(DATE_FORMAT);
    const dayKey = date.format('ddd');

    const workouts = await this.workoutService.getAllData();
    const scheduled =
        workouts.filter(workout => this.timesOn(workout, dayKey) !== undefined)
            .filter(workout => this.endsAfter(workout, dayKey, now));
    if (scheduled.length === 0) return this.toDay('today', date, []);

    const lineup = await this.lineupByAo(dateString);
    const bds: UpcomingBd[] = [];
    for (const workout of scheduled) {
      const slot = lineup.get(this.workoutService.aoKey(workout));
      if (slot?.closed) continue;
      const qs = slot?.qs ?? [];
      const coQs = qs.slice(1).map(name => name.toLowerCase());
      bds.push(this.toBd(workout, 'today', date, qs[0] ?? null, coQs));
    }
    return this.toDay('today', date, bds);
  }

  /**
   * `count` days starting `skip` days past the day after tomorrow, one entry
   * per day that has a beatdown, with the Q and closures from the Q line up
   * (one request for the whole span). HCs are left out: preblasts go up the
   * day before.
   */
  async getDaysAfterTomorrow(skip: number, count: number):
      Promise<UpcomingDay[]> {
    const workouts = await this.workoutService.getAllData();
    const first = moment().add(2 + skip, 'days');
    const last = first.clone().add(count - 1, 'days');

    // without the line up the days still list, just with no Qs
    const lineup = new Map<string, QLineUp>();
    try {
      const slots = await this.qService.getQLineUp(
          first.format(DATE_FORMAT), last.format(DATE_FORMAT));
      for (const slot of slots) {
        lineup.set(`${slot.date}|${canonicalAoName(slot.ao)}`, slot);
      }
    } catch (e) {
    }

    const days: UpcomingDay[] = [];
    for (let i = 0; i < count; i++) {
      const date = first.clone().add(i, 'days');
      const dateString = date.format(DATE_FORMAT);
      const dayKey = date.format('ddd');
      const bds: UpcomingBd[] = [];
      for (const workout of workouts) {
        if (this.timesOn(workout, dayKey) === undefined) continue;
        const slot =
            lineup.get(`${dateString}|${this.workoutService.aoKey(workout)}`);
        if (slot?.closed) continue;
        const qs = slot?.qs ?? [];
        const coQs = qs.slice(1).map(name => name.toLowerCase());
        bds.push(this.toBd(workout, 'later', date, qs[0] ?? null, coQs));
      }
      if (bds.length > 0) days.push(this.toDay('later', date, bds));
    }
    return days;
  }

  /**
   * One AO's beatdown on one day, with its HCs when it is close enough to
   * have any. Undefined when the AO doesn't meet that day, the day has
   * passed, or today's has already ended.
   * @param route the AO's backblast name
   * @param date YYYY-MM-DD
   */
  async find(route: string, date: string): Promise<UpcomingBd|undefined> {
    const on = moment(date, DATE_FORMAT, true);
    if (!on.isValid()) return undefined;
    const ahead = on.diff(moment().startOf('day'), 'days');
    if (ahead < 0) return undefined;
    const day = ahead === 0 ? await this.getTodayRemaining() :
        ahead === 1 ? await this.getTomorrow() :
                      (await this.getDaysAfterTomorrow(ahead - 2, 1))[0];
    const bd = day?.bds.find(each => each.route === route);
    if (bd && bd.day !== 'later') {
      try {
        await this.fillHcs([bd]);
      } catch (e) {
        // the beatdown still stands without its HC list
      }
    }
    return bd;
  }

  /**
   * The next beatdown at an AO within `days` days, HCs filled in when it is
   * today's or tomorrow's.
   */
  async nextAt(route: string, days = 8): Promise<UpcomingBd|undefined> {
    const [today, tomorrow] =
        await Promise.all([this.getTodayRemaining(), this.getTomorrow()]);
    let bd = [...today.bds, ...tomorrow.bds].find(each => each.route === route);
    if (!bd) {
      const later = await this.getDaysAfterTomorrow(0, days - 2);
      for (const day of later) {
        bd = day.bds.find(each => each.route === route);
        if (bd) break;
      }
    }
    if (bd && bd.day !== 'later') {
      try {
        await this.fillHcs([bd]);
      } catch (e) {
      }
    }
    return bd;
  }

  /**
   * Fills in who has HC'd on each beatdown's preblast. One request per day
   * present, cached briefly by the HC service, so this is cheap to call
   * again; calling it again replaces the list, so a PAX who took their HC
   * back drops off.
   */
  async fillHcs(bds: UpcomingBd[]): Promise<void> {
    const dates = Array.from(new Set(bds.map(bd => bd.date)));
    const hcsByDate = new Map<string, Map<string, Set<string>>>();
    await Promise.all(dates.map(
        async date =>
            hcsByDate.set(date, await this.preblastHcService.getHcs(date))));

    for (const bd of bds) {
      const hcs = hcsByDate.get(bd.date)?.get(bd.route) ?? new Set<string>();
      bd.hcs = Array.from(new Set([...bd.coQs, ...hcs])).sort();
    }
    await this.fillMilestones(bds);
  }

  /**
   * Marks the beatdowns where a century should land: the Q or an HC is one
   * post short. Only today and tomorrow, since further out they may well get
   * there sooner somewhere else. A PAX committed to more than one beatdown
   * is marked on the earliest.
   */
  private async fillMilestones(bds: UpcomingBd[]): Promise<void> {
    let due: Map<string, number>;
    try {
      due = this.milestoneService.oneAway(
          await this.backblastService.getAllData());
    } catch (e) {
      return;  // the callout is a nicety; the lineup stands without it
    }

    const soon = bds.filter(bd => bd.day !== 'later')
                     .sort(
                         (a, b) => a.date.localeCompare(b.date) ||
                             a.start.localeCompare(b.start));
    const placed = new Set<string>();
    for (const bd of soon) {
      bd.milestones = [];
      for (const name of [bd.q, ...bd.hcs]) {
        const lower = name?.trim().toLowerCase();
        if (!lower || placed.has(lower)) continue;
        const milestone = due.get(lower);
        if (!milestone) continue;
        placed.add(lower);
        bd.milestones.push({name: lower, milestone});
      }
    }
  }

  /** Today's line up keyed by backblast AO name. */
  private async lineupByAo(date: string): Promise<Map<string, QLineUp>> {
    const byAo = new Map<string, QLineUp>();
    try {
      const lineup = await this.qService.getQLineUp(date, date);
      for (const slot of lineup) {
        if (slot.date !== date) continue;
        byAo.set(canonicalAoName(slot.ao), slot);
      }
    } catch (e) {
      // without the line up today's beatdowns still list, just with no Q
    }
    return byAo;
  }

  private timesOn(workout: Workout, dayKey: string): string[]|undefined {
    return (workout.workout_dates as Record<string, string[]|undefined>)[dayKey];
  }

  /**
   * Whether the workout is still going at `now`. Without an end time the
   * start plus an hour is used; with no times at all the whole day counts.
   */
  private endsAfter(workout: Workout, dayKey: string, now: moment.Moment):
      boolean {
    const [start, end] = this.timesOn(workout, dayKey) ?? [];
    const date = now.format(DATE_FORMAT);
    let endsAt: moment.Moment;
    if (end) {
      endsAt = moment(`${date}T${end}`);
    } else if (start) {
      endsAt = moment(`${date}T${start}`).add(DEFAULT_DURATION_MINUTES, 'minutes');
    } else {
      endsAt = now.clone().endOf('day');
    }
    return !endsAt.isValid() || endsAt.isAfter(now);
  }

  private toBd(
      workout: Workout, day: BdDay, date: moment.Moment, q: string|null,
      coQs: string[]): UpcomingBd {
    const [start] = this.timesOn(workout, date.format('ddd')) ?? [];
    const key = this.workoutService.aoKey(workout);
    return {
      day,
      date: date.format(DATE_FORMAT),
      ao: this.utilService.normalizeName(key),
      route: key,
      q,
      time: start ? this.formatTime(start) : '',
      start: start ?? '',
      address: workout.address,
      icon: workout.icon,
      type: workout.workout_type ?? '',
      coQs,
      hcs: [...coQs],
      milestones: [],
    };
  }

  private toDay(day: BdDay, date: moment.Moment, bds: UpcomingBd[]):
      UpcomingDay {
    const prefix = day === 'today' ? 'Today' : 'Tomorrow';
    return {
      day,
      date: date.format(DATE_FORMAT),
      label: day === 'later' ? date.format('dddd, MMM D') :
                               `${prefix} · ${date.format('ddd, MMM D')}`,
      bds: bds.sort((a, b) => (a.start || 'z').localeCompare(b.start || 'z')),
    };
  }

  private formatTime(time: string): string {
    return new Date(`1970-01-01T${time}Z`).toLocaleTimeString('en-US', {
      timeZone: 'UTC',
      hour12: true,
      hour: 'numeric',
      minute: 'numeric',
    });
  }
}
