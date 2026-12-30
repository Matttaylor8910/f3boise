import {Injectable} from '@angular/core';
import * as moment from 'moment';
import {firstValueFrom} from 'rxjs';
import {Backblast, BBType, Challenge, ChallengeMetric} from 'types';

import {BackblastService} from './backblast.service';
import {ChallengesService} from './challenges.service';

/** Where one PAX stands in one running challenge. */
export interface ChallengeStanding {
  id: string;
  name: string;
  metricLabel: string;
  value: number;
  goal?: number;
  /** A yes/no metric: the label already says done or not. */
  done?: boolean;
  pct: number;
  rank: number;
  total: number;
  joined: boolean;
  /** Only PAX who joined count; otherwise everyone who posts is in. */
  requiresJoining: boolean;
  /** "2,278 of 3,000 Merkins", "12 posts" or "Dry day: done". */
  progress: string;
  /** "722 to go"; empty without a goal or once it's met. */
  toGo: string;
  /** What the ring says: "76%" with a goal, the count without one. */
  short: string;
  /** Against an even pace to the goal by the last day; unset without one. */
  pace?: 'done'|'ahead'|'on-pace'|'behind';
  paceLabel?: string;
}

const fmt = (n: number) =>
    n.toLocaleString('en-US', {maximumFractionDigits: 1});

/** A count small enough for the ring: 12, 940, 1.2K. */
const compact = (n: number) =>
    n < 1000 ? fmt(n) : `${(Math.floor(n / 100) / 10).toLocaleString('en-US')}K`;

interface MetricTally {
  bds: number;
  aos: Set<string>;
  qs: number;
  doubleDowns: number;
}

/**
 * Works out a PAX's place in the challenges running today. Shared by the
 * Today page (the viewer's own standings) and PAX profiles.
 */
@Injectable({providedIn: 'root'})
export class ChallengeStandingsService {
  constructor(
      private readonly challengesService: ChallengesService,
      private readonly backblastService: BackblastService,
  ) {}

  /**
   * A standing for every public challenge running right now, joined or not.
   * Pass the backblasts when they are already loaded.
   */
  async getStandings(name: string, allBds?: Backblast[]):
      Promise<ChallengeStanding[]> {
    const bds = allBds ?? await this.backblastService.getAllData();
    const today = moment().startOf('day');
    const challenges =
        await firstValueFrom(this.challengesService.getChallenges());
    const current = challenges.filter(challenge => {
      return !challenge.isPrivate &&
          moment(challenge.startDate).startOf('day').isSameOrBefore(today) &&
          moment(challenge.endDate).startOf('day').isSameOrAfter(today);
    });

    const standings: ChallengeStanding[] = [];
    for (const challenge of current) {
      const standing = await this.calculateStanding(name, challenge, bds);
      if (standing) standings.push(standing);
    }
    // the ones he's in lead; the ones still to join follow
    return standings.sort((a, b) => Number(b.joined) - Number(a.joined));
  }

  /**
   * Only the challenges the PAX is actually in: ones they joined, or open
   * ones where they have something on the board.
   */
  async getActiveStandings(name: string): Promise<ChallengeStanding[]> {
    const standings = await this.getStandings(name);
    return standings.filter(
        s => s.requiresJoining ? s.joined : (s.value > 0 || s.rank > 0));
  }

  private async calculateStanding(
      name: string, challenge: Challenge,
      allBds: Backblast[]): Promise<ChallengeStanding|undefined> {
    if (!challenge.id) return undefined;
    const lower = name.toLowerCase();
    const start = moment(challenge.startDate).startOf('day');
    const end = moment(challenge.endDate).endOf('day');
    const inRange = (date: string) => {
      const m = moment(date);
      return m.isSameOrAfter(start, 'day') && m.isSameOrBefore(end, 'day');
    };

    const tallies = new Map<string, MetricTally>();
    const tally = (pax: string) => {
      const key = pax.toLowerCase();
      const entry = tallies.get(key) ??
          {bds: 0, aos: new Set<string>(), qs: 0, doubleDowns: 0};
      tallies.set(key, entry);
      return entry;
    };

    for (const bd of allBds) {
      if (!inRange(bd.date)) continue;
      for (const pax of bd.pax) {
        const entry = tally(pax);
        entry.bds++;
        entry.aos.add(bd.ao.toLowerCase());
      }
      for (const q of bd.qs ?? []) tally(q).qs++;
    }
    if (challenge.metrics.doubleDowns) {
      const dds = await this.backblastService.getAllData(BBType.DOUBLEDOWN);
      for (const dd of dds) {
        if (!inRange(dd.date)) continue;
        for (const pax of dd.pax) tally(pax).doubleDowns++;
      }
    }

    // when joining is required, only participants count (and rank)
    const requiresJoining = challenge.requireJoining !== false;
    let joined = true;
    let eligible: Set<string>|undefined;
    if (challenge.requireJoining !== false) {
      const participants =
          await firstValueFrom(this.challengesService.getParticipants(challenge.id));
      eligible = new Set(
          participants.map(p => (p.paxName ?? '').toLowerCase()).filter(n => !!n));
      joined = eligible.has(lower);
    }

    const metric = challenge.sortBy ?? ChallengeMetric.BDS;

    // a self-reported metric is scored from what PAX logged, not from BDs
    const custom = (challenge.customMetrics ?? []).find(m => m.id === metric);
    const logged = new Map<string, number>();
    if (custom) {
      const logs =
          await firstValueFrom(this.challengesService.getLogs(challenge.id));
      const paxNames = new Map<string, string>();
      logs.forEach(log => {
        if (log.paxName) {
          paxNames.set(log.userId.toLowerCase(), log.paxName.toLowerCase());
        }
      });
      this.challengesService.customMetricTotals(challenge, logs)
          .forEach((scores, userId) => {
            const pax = paxNames.get(userId);
            if (pax) logged.set(pax, scores[custom.id] ?? 0);
          });
      // PAX who only logged still need a row to rank
      logged.forEach((value, pax) => tally(pax));
    }

    const valueOf = (entry: MetricTally, key: string): number => {
      if (custom) return logged.get(key) ?? 0;
      switch (metric) {
        case ChallengeMetric.UNIQUE_AOS:
          return entry.aos.size;
        case ChallengeMetric.QS:
          return entry.qs;
        case ChallengeMetric.DOUBLE_DOWNS:
          return entry.doubleDowns;
        default:
          return entry.bds;
      }
    };

    const ranked = Array.from(tallies.entries())
                       .filter(([key]) => !eligible || eligible.has(key))
                       .map(([key, entry]) => ({key, value: valueOf(entry, key)}))
                       .filter(entry => entry.value > 0)
                       .sort((a, b) => b.value - a.value);
    const mine = tallies.get(lower);
    const value = mine ? valueOf(mine, lower) : 0;
    const rank = ranked.findIndex(entry => entry.key === lower) + 1;
    const goalKey = String(metric) as keyof NonNullable<Challenge['goals']>;
    const goal = custom ? custom.goal :
                          challenge.goals ? challenge.goals[goalKey] : undefined;

    // a yes/no reads as done or not, never as "1 of 1"
    if (custom?.type === 'done') {
      return {
        id: challenge.id,
        name: challenge.name,
        metricLabel: `${custom.name}: ${value > 0 ? 'done' : 'not yet'}`,
        value,
        goal: 1,
        pct: value > 0 ? 100 : 0,
        rank,
        total: ranked.length,
        joined,
        requiresJoining,
        done: true,
        progress: `${custom.name}: ${value > 0 ? 'done' : 'not yet'}`,
        toGo: '',
        short: '',
        pace: value > 0 ? 'done' : undefined,
        paceLabel: value > 0 ? 'Done' : undefined,
      };
    }

    // "# of Merkins" on the board is just "Merkins" here
    const noun = (custom ? custom.name : this.metricLabel(metric))
                     .replace(/^#\s*of\s+/i, '');
    const pct = goal ? Math.min(100, value / goal * 100) : 0;

    // an even pace: the goal spread over every day of the challenge
    let pace: ChallengeStanding['pace'];
    let paceLabel: string|undefined;
    // a goal of one is done or it isn't: there is no pace to keep
    if (goal && goal > 1 && joined) {
      const today = moment().startOf('day');
      const days = Math.max(1, end.diff(start, 'days') + 1);
      const elapsed = Math.min(days, Math.max(1, today.diff(start, 'days') + 1));
      if (value >= goal) {
        pace = 'done';
        paceLabel = 'Goal met';
      } else if (value >= goal * elapsed / days) {
        pace = 'ahead';
        paceLabel = 'Ahead of pace';
      } else if (value >= goal * (elapsed - 1) / days) {
        // today's share isn't due until tonight
        pace = 'on-pace';
        paceLabel = 'On pace';
      } else {
        pace = 'behind';
        paceLabel = 'Behind pace';
      }
    }

    return {
      id: challenge.id,
      name: challenge.name,
      metricLabel: custom ? custom.name : this.metricLabel(metric),
      value,
      goal,
      pct,
      rank,
      total: ranked.length,
      joined,
      requiresJoining,
      progress: goal ? `${fmt(value)} of ${fmt(goal)} ${noun}` :
                       `${fmt(value)} ${noun}`,
      toGo: goal && value < goal ? `${fmt(goal - value)} to go` : '',
      short: goal ? `${Math.floor(pct)}%` : compact(value),
      pace,
      paceLabel,
    };
  }

  private metricLabel(metric: ChallengeMetric|string): string {
    switch (metric) {
      case ChallengeMetric.UNIQUE_AOS:
        return 'unique AOs';
      case ChallengeMetric.QS:
        return 'Qs';
      case ChallengeMetric.DOUBLE_DOWNS:
        return 'double downs';
      default:
        return 'posts';
    }
  }
}
