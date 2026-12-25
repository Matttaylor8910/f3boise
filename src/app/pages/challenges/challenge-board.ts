import * as moment from 'moment';
import {Backblast, Challenge, ChallengeLeaderboardEntry, ChallengeLog, ChallengeParticipant, Pax} from 'types';

/** One leaderboard column: a tracked metric, built-in or custom. */
export interface BoardColumn {
  key: string;
  label: string;
  goal?: number;
  custom: boolean;
}

/** Everything a leaderboard is worked out from. */
export interface BoardInput {
  challenge: Challenge;
  columns: BoardColumn[];
  participants: ChallengeParticipant[];
  logs: ChallengeLog[];
  /** ChallengesService.customMetricTotals for the same challenge and logs. */
  customTotals: Map<string, {[metricId: string]: number}>;
  backblasts: Backblast[];
  /** Only read when the challenge tracks double downs. */
  doubleDowns: Backblast[];
  allPax: Pax[];
}

export interface Board {
  entries: ChallengeLeaderboardEntry[];
  /** Each entry's rank; level PAX share one. */
  ranks: number[];
  /** Lowercased PAX name to the user id his backblasts were scored under. */
  names: Map<string, string>;
}

/** Where today falls in a challenge's run. */
export interface ChallengeTimeline {
  state: 'upcoming'|'active'|'ended';
  label: string;
  detail: string;
  remaining: string;
  percent: number;
  /** The same thing as a headline number and its unit: "Day 18", "of 46". */
  big: string;
  small: string;
}

/** A PAX's score on a metric, built-in or custom. */
export function boardValue(
    entry: ChallengeLeaderboardEntry, key: string): number {
  switch (key) {
    case 'bds':
    case 'uniqueAos':
    case 'qs':
    case 'doubleDowns':
      return entry[key] || 0;
    default:
      return entry.custom?.[key] || 0;
  }
}

/** The goal set for a tracked metric, or 0 when it has none. */
export function columnGoal(columns: BoardColumn[], key: string): number {
  const goal = columns.find(col => col.key === key)?.goal;
  return goal && goal > 0 ? goal : 0;
}

/** Sum of all goal targets for metrics that are tracked and have goals. */
export function totalGoal(columns: BoardColumn[]): number {
  return columns.reduce(
      (total, col) => total + columnGoal(columns, col.key), 0);
}

/**
 * Aggregated goal completion % per pax. Each metric contributes up to its
 * goal (excess doesn't inflate %). E.g. 50 BDs, 10 AOs, 6 Qs → 66 total.
 * 20 BDs, 3 AOs, 10 Qs → min(20,50)+min(3,10)+min(10,6) = 29/66.
 */
export function goalCompletionPercent(
    columns: BoardColumn[], entry: ChallengeLeaderboardEntry): number {
  const total = totalGoal(columns);
  if (total <= 0) return 0;

  let cappedSum = 0;
  for (const col of columns) {
    const goal = columnGoal(columns, col.key);
    if (goal > 0) {
      cappedSum += Math.min(boardValue(entry, col.key), goal);
    }
  }

  return (cappedSum / total) * 100;
}

/**
 * Minimum BDs needed to complete all goals (each goal increments at most once
 * per BD). Max of remaining per metric. Lower = closer to done = ranks higher.
 * Custom metrics don't come from BDs, so they aren't counted here.
 */
export function minBdsToComplete(
    challenge: Challenge, entry: ChallengeLeaderboardEntry): number {
  if (!challenge.goals) return 0;

  let maxMinBds = 0;
  const metrics: Array<'bds'|'uniqueAos'|'qs'|'doubleDowns'> =
      ['bds', 'uniqueAos', 'qs', 'doubleDowns'];

  for (const metric of metrics) {
    const goal = challenge.goals[metric];
    if (!goal || goal <= 0 || !challenge.metrics[metric]) continue;

    const value = entry[metric] || 0;
    const remaining = Math.max(0, goal - Math.min(value, goal));

    // BDs, AOs, Qs: 1 per BD. DoubleDowns: 1 DD = 2 BDs.
    const minBdsForMetric =
        metric === 'doubleDowns' ? remaining * 2 : remaining;

    maxMinBds = Math.max(maxMinBds, minBdsForMetric);
  }

  return maxMinBds;
}

/** Leaderboard order: goal completion first when there are goals. */
export function compareEntries(
    challenge: Challenge, columns: BoardColumn[],
    a: ChallengeLeaderboardEntry, b: ChallengeLeaderboardEntry): number {
  if (totalGoal(columns) > 0) {
    const aPct = goalCompletionPercent(columns, a);
    const bPct = goalCompletionPercent(columns, b);
    if (bPct !== aPct) return bPct - aPct;
    const aMinBds = minBdsToComplete(challenge, a);
    const bMinBds = minBdsToComplete(challenge, b);
    // Lower = closer to done = ranks higher
    if (aMinBds !== bMinBds) return aMinBds - bMinBds;
  }
  const sortBy = challenge.sortBy;
  return boardValue(b, sortBy) - boardValue(a, sortBy);
}

/** What the board is ranked by, in words. */
export function rankedByLabel(
    challenge: Challenge, columns: BoardColumn[]): string {
  if (totalGoal(columns) > 0) return 'Goal completion %';
  return columns.find(col => col.key === challenge.sortBy)?.label ??
      challenge.sortBy;
}

/** The same label for the middle of a sentence: "goal completion %". */
export function rankedByPhrase(
    challenge: Challenge, columns: BoardColumn[]): string {
  const label = rankedByLabel(challenge, columns);
  // "# of BDs" keeps its capitals; only a leading capital letter drops
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/** A score short enough to sit inside a progress ring. */
export function formatScore(value: number): string {
  if (value >= 10000) return `${Math.round(value / 100) / 10}k`;
  return String(Math.round(value * 10) / 10);
}

/** The PAX name behind a participant's user id, when we can tell. */
export function paxNameForUser(
    userId: string, allPax: Pax[],
    participants: ChallengeParticipant[]): string|undefined {
  // Try to find PAX by email first
  const pax = allPax.find(p => p.email?.toLowerCase() === userId.toLowerCase());
  if (pax) return pax.name;

  // Check participants for stored paxName
  const participant = participants.find(p => p.userId === userId);
  if (participant?.paxName) return participant.paxName;

  return undefined;
}

/** Where today falls in the challenge's run. */
export function challengeTimeline(challenge: Challenge): ChallengeTimeline {
  const start = moment(challenge.startDate).startOf('day');
  const end = moment(challenge.endDate).startOf('day');
  const today = moment().startOf('day');
  const totalDays = end.diff(start, 'days') + 1;

  if (today.isBefore(start)) {
    const days = start.diff(today, 'days');
    return {
      state: 'upcoming',
      label: 'Upcoming',
      detail: days === 1 ? 'Starts tomorrow' : `Starts in ${days} days`,
      remaining: `${totalDays} days long`,
      percent: 0,
      big: String(days),
      small: days === 1 ? 'day to go' : 'days to go',
    };
  }
  if (today.isAfter(end)) {
    return {
      state: 'ended',
      label: 'Ended',
      detail: `Ended ${end.format('MMM D')}`,
      remaining: '',
      percent: 100,
      big: 'Done',
      small: '',
    };
  }
  const day = today.diff(start, 'days') + 1;
  const left = end.diff(today, 'days');
  return {
    state: 'active',
    label: 'Live',
    detail: `Day ${day} of ${totalDays}`,
    remaining: left === 0 ? 'Last day' :
        left === 1         ? '1 day left' :
                             `${left} days left`,
    percent: Math.round((day / totalDays) * 100),
    big: `Day ${day}`,
    small: `of ${totalDays}`,
  };
}

/**
 * Score every PAX in a challenge from the backblasts in its date range plus
 * what was checked in by hand, and put them in leaderboard order.
 */
export function buildBoard(input: BoardInput): Board {
  const {challenge, columns, participants, logs, customTotals, allPax} = input;

  // If requireJoining is true, need at least one participant
  if (challenge.requireJoining !== false && !participants.length) {
    return {entries: [], ranks: [], names: new Map()};
  }

  const startDate = moment(challenge.startDate);
  const endDate = moment(challenge.endDate).endOf('day');
  const inRange = (bb: Backblast) => {
    const date = moment(bb.date);
    return date.isSameOrAfter(startDate, 'day') &&
        date.isSameOrBefore(endDate, 'day');
  };
  const filteredBackblasts = input.backblasts.filter(inRange);
  const filteredDoubleDowns =
      challenge.metrics.doubleDowns ? input.doubleDowns.filter(inRange) : [];

  // Calculate metrics for each participant
  const leaderboardMap = new Map<string, ChallengeLeaderboardEntry>();
  const paxNameToUserIdMap = new Map<string, string>();
  const blank = (userId: string, paxName?: string) =>
      ({userId, paxName, bds: 0, uniqueAos: 0, qs: 0, doubleDowns: 0});

  if (challenge.requireJoining !== false) {
    // Require joining mode: only the PAX who joined
    participants.forEach(participant => {
      const paxName = paxNameForUser(participant.userId, allPax, participants);
      leaderboardMap.set(
          participant.userId, blank(participant.userId, paxName));
      const lookupName = participant.paxName || paxName;
      if (lookupName) {
        paxNameToUserIdMap.set(lookupName.toLowerCase(), participant.userId);
      }
    });
  } else {
    // Auto-include mode: every PAX we know by email
    allPax.forEach(pax => {
      if (pax.email) {
        const userId = pax.email.toLowerCase();
        paxNameToUserIdMap.set(pax.name.toLowerCase(), userId);
        leaderboardMap.set(userId, blank(userId, pax.name));
      }
    });
  }

  // Calculate metrics from backblasts
  const uniqueAosMap = new Map<string, Set<string>>();

  for (const backblast of filteredBackblasts) {
    // Count BDs and unique AOs for each participant
    for (const paxName of backblast.pax) {
      const userId = paxNameToUserIdMap.get(paxName.toLowerCase());
      const entry = userId ? leaderboardMap.get(userId) : undefined;
      if (!userId || !entry) continue;

      if (challenge.metrics.bds) {
        entry.bds++;
      }
      if (challenge.metrics.uniqueAos) {
        if (!uniqueAosMap.has(userId)) {
          uniqueAosMap.set(userId, new Set());
        }
        uniqueAosMap.get(userId)!.add(backblast.ao.toLowerCase());
        entry.uniqueAos = uniqueAosMap.get(userId)!.size;
      }
    }

    // Count Qs for each participant
    if (challenge.metrics.qs) {
      for (const qName of backblast.qs) {
        const userId = paxNameToUserIdMap.get(qName.toLowerCase());
        const entry = userId ? leaderboardMap.get(userId) : undefined;
        if (entry) entry.qs++;
      }
    }
  }

  // Count Double Downs for each participant
  for (const doubleDown of filteredDoubleDowns) {
    for (const paxName of doubleDown.pax) {
      const userId = paxNameToUserIdMap.get(paxName.toLowerCase());
      const entry = userId ? leaderboardMap.get(userId) : undefined;
      if (entry) entry.doubleDowns++;
    }
  }

  // Add what PAX logged by hand for the custom metrics
  const entriesByLowerId = new Map<string, ChallengeLeaderboardEntry>();
  leaderboardMap.forEach(
      (entry, userId) => entriesByLowerId.set(userId.toLowerCase(), entry));
  customTotals.forEach((scores, userId) => {
    let entry = entriesByLowerId.get(userId);
    if (!entry && challenge.requireJoining === false) {
      // Logged by someone the PAX list doesn't know by email
      const log = logs.find(l => l.userId.toLowerCase() === userId);
      entry = blank(log?.userId ?? userId, log?.paxName);
      leaderboardMap.set(entry.userId, entry);
    }
    if (entry) entry.custom = scores;
  });

  let entries = Array.from(leaderboardMap.values());

  // Without joining, everyone with a score is on the board
  if (challenge.requireJoining === false) {
    entries = entries.filter(
        entry => columns.some(col => boardValue(entry, col.key) > 0));
  }

  entries.sort((a, b) => compareEntries(challenge, columns, a, b));
  // PAX who are level share a rank
  const ranks: number[] = [];
  entries.forEach((entry, i) => {
    const level = i > 0 &&
        compareEntries(challenge, columns, entries[i - 1], entry) === 0;
    ranks.push(level ? ranks[i - 1] : i + 1);
  });
  return {entries, ranks, names: paxNameToUserIdMap};
}
