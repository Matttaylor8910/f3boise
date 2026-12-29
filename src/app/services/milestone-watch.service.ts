import {Injectable} from '@angular/core';
import * as moment from 'moment';

import {BackblastService} from './backblast.service';
import {MILESTONE_STEP} from './milestone.service';
import {UpcomingBd, UpcomingBdService} from './upcoming-bd.service';
import {UtilService} from './util.service';

/** A PAX within this many BDs of his next century is worth watching. */
export const WATCH_WINDOW = 25;
/** Trailing window used to work out a PAX's current pace. */
export const PACE_DAYS = 42;
/** He must have posted this recently to count as closing in. */
export const ACTIVE_DAYS = 21;

/** Where a century is due to land: a beatdown he's committed to, one away. */
export interface MilestoneLanding {
  /** Display name, e.g. "Old Glory". */
  ao: string;
  when: 'today'|'tomorrow';
  /** "Mon, Dec 30 · 5:15 AM" */
  label: string;
  /** He's leading it, not just HC'd. */
  qing: boolean;
  /** Everyone committed so far (lowercase): the Q, co-Qs and HCs. */
  pax: string[];
}

/** A PAX closing in on his next century of beatdowns. */
export interface MilestoneOutlook {
  /** Name as the backblasts have it. */
  name: string;
  bds: number;
  next: number;
  needed: number;
  /** How far through the current hundred, 0-100. */
  pct: number;
  /** Posts a week over the last PACE_DAYS. */
  perWeek: number;
  /** "could get there this week" */
  paceLabel: string;
  /** One line for the callout: where it lands if we know, else the pace. */
  note: string;
  landing?: MilestoneLanding;
}

/** Who is closing in on a century, and where it should land. */
@Injectable({providedIn: 'root'})
export class MilestoneWatchService {
  constructor(
      private readonly backblastService: BackblastService,
      private readonly upcomingBdService: UpcomingBdService,
      private readonly utilService: UtilService,
  ) {}

  /**
   * How this PAX stands against his next century, or undefined when he's
   * not close or hasn't been posting.
   */
  async outlook(name: string): Promise<MilestoneOutlook|undefined> {
    const lower = name.toLowerCase();
    const now = moment();
    let display = '';
    let bds = 0;
    let pace = 0;
    let lastDays = Infinity;
    // newest first, so the first sighting is the latest post
    for (const bb of await this.backblastService.getAllData()) {
      const found = bb.pax.find(pax => pax.toLowerCase() === lower);
      if (!found) continue;
      const days = now.diff(moment(bb.date), 'days');
      if (bds === 0) {
        display = found;
        lastDays = days;
      }
      bds++;
      if (days <= PACE_DAYS) pace++;
    }

    const next = (Math.floor(bds / MILESTONE_STEP) + 1) * MILESTONE_STEP;
    const needed = next - bds;
    if (bds === 0 || needed > WATCH_WINDOW || lastDays > ACTIVE_DAYS ||
        pace === 0) {
      return undefined;
    }

    const perWeek = pace / (PACE_DAYS / 7);
    const weeks = needed / perWeek;
    const paceLabel = weeks <= 1.5 ?
        'could get there this week' :
        `~${Math.round(weeks)} weeks away at current pace`;
    const landing = needed === 1 ? await this.landing(lower) : undefined;
    let note = paceLabel;
    if (landing?.qing) {
      note = `Qing his ${next}th at ${landing.ao} ${landing.when}!`;
    } else if (landing) {
      note = `HC'd for ${landing.ao} ${landing.when}, should hit ${
          next} there`;
    }

    return {
      name: display,
      bds,
      next,
      needed,
      pct: (bds % MILESTONE_STEP) / MILESTONE_STEP * 100,
      perWeek,
      paceLabel,
      note,
      landing,
    };
  }

  /** The beatdown today or tomorrow that he's the Q for or has HC'd. */
  private async landing(lower: string): Promise<MilestoneLanding|undefined> {
    try {
      const days = await this.upcomingBdService.getUpcoming();
      const bds = days.reduce(
          (all, day) => all.concat(day.bds), [] as UpcomingBd[]);
      await this.upcomingBdService.fillHcs(bds);
      const bd =
          bds.find(each => each.milestones.some(m => m.name === lower));
      if (!bd) return undefined;

      const qs = this.qNames(bd);
      const date = moment(bd.date).format('ddd, MMM D');
      return {
        ao: bd.ao,
        when: bd.day === 'today' ? 'today' : 'tomorrow',
        label: bd.time ? `${date} · ${bd.time}` : date,
        qing: qs.includes(lower),
        pax: Array.from(new Set([...qs, ...bd.hcs])),
      };
    } catch (e) {
      return undefined;  // the pace still tells the story
    }
  }

  /** The Q and co-Qs of a beatdown, lowercase. */
  qNames(bd: UpcomingBd): string[] {
    const named = (bd.q ?? '')
                      .split(/[,&\/]|\band\b/)
                      .map(name => name.trim().toLowerCase())
                      .filter(name => name.length > 0);
    return Array.from(new Set([...named, ...bd.coQs]));
  }
}
