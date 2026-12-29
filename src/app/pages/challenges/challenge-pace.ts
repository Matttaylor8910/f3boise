import * as moment from 'moment';
import {ChallengeLeaderboardEntry} from 'types';

import {Board, BoardColumn, BoardInput, boardValue, columnGoal, goalCompletionPercent, totalGoal} from './challenge-board';

/** One of the three numbers under the chart. */
export interface PaceStat {
  label: string;
  n: string;
  small?: string;
  s: string;
  /** 0-100: how far along today's share is, drawn as a bar under it. */
  percent?: number;
  /** Today's share is covered. */
  done?: boolean;
}

/** One goal of several, with how far along it is and what's left. */
export interface PaceGoal {
  key: string;
  label: string;
  value: string;
  goal: string;
  /** 0-100, capped at the goal. */
  percent: number;
  done: boolean;
  /** Where an even pace would have the bar by tonight; none for a yes/no. */
  paceMark?: number;
  need: string;
}

/** A point on the chart, as percentages of its width and height. */
export interface PacePoint {
  x: number;
  y: number;
}

export interface PaceChart {
  /** SVG paths in a 0-100 box, y down. */
  line: string;
  area: string;
  pace?: string;
  catchUp?: string;
  you: PacePoint;
  youLabel: string;
  /** Where the pace line crosses today; absent without a goal or once over. */
  mark?: PacePoint;
  markLabel?: string;
  /** Today's labels hang to the left of the marker rather than the right. */
  labelsLeft: boolean;
  todayX: number;
  todayLabel: string;
  startLabel: string;
  endLabel: string;
  ticks: Array<{y: number; label: string; goal: boolean}>;
  summary: string;
}

export type PaceStatus = 'done'|'ahead'|'on-pace'|'behind'|'short'|'open';

/** One PAX's run at a challenge: how far, how fast, and what's left. */
export interface PersonalPace {
  ended: boolean;
  status: PaceStatus;
  statusLabel: string;
  /** What the big number counts: "Merkins", or "of the goals" for several. */
  unit: string;
  value: string;
  /** "of 3,000"; empty without a goal. */
  of: string;
  percent: number;
  hasGoal: boolean;
  /** A sentence on where he stands and what to do about it. */
  coach: string;
  stats: PaceStat[];
  /** Filled in only when the challenge has more than one goal. */
  goals: PaceGoal[];
  rank: number;
  outOf: number;
  /** The PAX in the next spot up (or, from first, the one chasing). */
  rival?: {name: string; text: string};
  chart: PaceChart;
}

const fmt = (n: number) =>
    n.toLocaleString('en-US', {maximumFractionDigits: 1});

/** "# of Merkins" on the board is just "Merkins" here. */
const noun = (label: string) => label.replace(/^#\s*of\s+/i, '');

/** A daily amount worth aiming at: never rounded down below what's needed. */
function perDay(remaining: number, days: number): number {
  const each = remaining / Math.max(1, days);
  return each >= 10 ? Math.ceil(each) : Math.ceil(each * 10 - 1e-9) / 10;
}

/** A round number at or above the value, for the top of an open-ended chart. */
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(value)));
  const lead = value / power;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 5 ? 5 : 10) * power;
}

/**
 * A PAX's score on every tracked metric at the end of each day so far:
 * index 0 is before the start, index `upto` is today (or the last day).
 * Scored the same way as the board, so the last value matches his row.
 */
function dailyScores(
    input: BoardInput, board: Board, entry: ChallengeLeaderboardEntry,
    start: moment.Moment, days: number,
    upto: number): {[key: string]: number[]} {
  const {challenge, columns} = input;
  const added: {[key: string]: number[]} = {};
  columns.forEach(col => added[col.key] = new Array(upto + 1).fill(0));

  /** The day of the challenge a date falls on; 0 when it's outside. */
  const dayOf = (date: string) => {
    const day = moment(date).startOf('day').diff(start, 'days') + 1;
    // anything dated ahead already counts on the board, so it counts today
    return day < 1 || day > days ? 0 : Math.min(day, upto);
  };
  const isMine = (name: string) =>
      board.names.get(name.toLowerCase()) === entry.userId;
  const add = (key: string, day: number, amount: number) => {
    if (day > 0 && added[key]) added[key][day] += amount;
  };

  const aos = new Set<string>();
  const byDate = [...input.backblasts].sort(
      (a, b) => String(a.date).localeCompare(String(b.date)));
  for (const bb of byDate) {
    const day = dayOf(bb.date);
    if (!day) continue;
    if (bb.pax.some(isMine)) {
      add('bds', day, 1);
      const ao = bb.ao.toLowerCase();
      if (!aos.has(ao)) {
        aos.add(ao);
        add('uniqueAos', day, 1);
      }
    }
    if (bb.qs.some(isMine)) add('qs', day, 1);
  }
  for (const dd of input.doubleDowns) {
    if (dd.pax.some(isMine)) add('doubleDowns', dayOf(dd.date), 1);
  }

  const me = entry.userId.toLowerCase();
  const seen = new Set<string>();
  const logs = input.logs.filter(log => log.userId.toLowerCase() === me)
                   .sort((a, b) => a.date.localeCompare(b.date));
  for (const log of logs) {
    if (log.date < challenge.startDate || log.date > challenge.endDate) {
      continue;
    }
    const day = dayOf(log.date);
    for (const metric of challenge.customMetrics ?? []) {
      const value = log.values?.[metric.id];
      if (!(value > 0)) continue;
      if (metric.type === 'total') {
        add(metric.id, day, value);
        continue;
      }
      // a day counts once, a yes/no counts once ever
      const once =
          metric.type === 'done' ? metric.id : `${metric.id}|${log.date}`;
      if (seen.has(once)) continue;
      seen.add(once);
      add(metric.id, day, 1);
    }
  }

  const scores: {[key: string]: number[]} = {};
  for (const col of columns) {
    let running = 0;
    scores[col.key] = added[col.key].map(
        amount => running = Math.round((running + amount) * 100) / 100);
  }
  return scores;
}

/**
 * How one PAX on the board is doing against the calendar: his running total
 * day by day, the even pace to the goal, and what it takes from here.
 * Undefined before the challenge starts, when there's nothing yet to chart.
 */
export function personalPace(
    input: BoardInput, board: Board, mine: number,
    now: moment.Moment = moment()): PersonalPace|undefined {
  const {challenge, columns} = input;
  const entry = board.entries[mine];
  if (!entry) return undefined;

  const start = moment(challenge.startDate).startOf('day');
  const end = moment(challenge.endDate).startOf('day');
  const today = now.clone().startOf('day');
  if (today.isBefore(start)) return undefined;
  const days = end.diff(start, 'days') + 1;
  const ended = today.isAfter(end);
  const day = ended ? days : today.diff(start, 'days') + 1;
  const daysLeft = days - day + 1;  // counting today
  const endLabel = end.format('MMM D');

  const goalCols = columns.filter(col => columnGoal(columns, col.key) > 0);
  const several = goalCols.length > 1;
  // What the chart counts: the one goal's metric, a share of several goals,
  // or (no goals at all) whatever the board is ranked by.
  const single: BoardColumn|undefined = several ?
      undefined :
      goalCols[0] ?? columns.find(col => col.key === challenge.sortBy) ??
          columns[0];
  if (!several && !single) return undefined;

  const scores = dailyScores(input, board, entry, start, days, day);
  const total = totalGoal(columns);
  const at = (d: number) => single ?
      scores[single.key][d] :
      goalCols.reduce(
          (sum, col) => sum +
              Math.min(scores[col.key][d], columnGoal(columns, col.key)),
          0) /
          total * 100;
  const series = Array.from({length: day + 1}, (_, d) => at(d));

  const goal = several ? 100 : columnGoal(columns, single!.key);
  const hasGoal = goal > 0;
  const value = series[day];
  const show = (n: number) => several ? `${Math.floor(n)}%` : fmt(n);
  // Where pace lands is a fraction; on a goal in the hundreds nobody needs it
  const near = (n: number) => fmt(goal >= 50 || n >= 50 ? Math.round(n) : n);
  const percent = several ?
      Math.floor(value) :
      hasGoal ? Math.floor(Math.min(value / goal, 1) * 100) : 0;
  const paceNow = hasGoal ? goal * day / days : 0;
  const pacePrior = hasGoal ? goal * (day - 1) / days : 0;
  const remaining = Math.max(0, goal - value);
  // the first day the goal was covered
  const metOn = hasGoal ? series.findIndex(v => v >= goal) : -1;

  let status: PaceStatus;
  if (!hasGoal) {
    status = 'open';
  } else if (value >= goal) {
    status = 'done';
  } else if (ended) {
    status = 'short';
  } else if (value >= paceNow) {
    status = 'ahead';
  } else if (value >= pacePrior || paceNow - value < 1) {
    // within a single rep, mile or beatdown of it is on pace
    status = 'on-pace';
  } else {
    status = 'behind';
  }
  const statusLabel = {
    done: 'Goal met',
    ahead: 'Ahead of pace',
    'on-pace': 'On pace',
    behind: 'Behind pace',
    short: 'Final',
    open: ended ? 'Final' : 'In progress',
  }[status];

  const rate = value / day;
  // Today's share: what was left this morning, split over the days that
  // were left. What he's put up today counts against it rather than
  // quietly shrinking it.
  const before = series[Math.max(0, day - 1)];
  const today$ = Math.round((value - before) * 100) / 100;
  const share = hasGoal ? perDay(Math.max(0, goal - before), daysLeft) : 0;
  const daysAfter = daysLeft - 1;
  const gains = series.map((v, d) => d === 0 ? 0 : v - series[d - 1]);
  const stats: PaceStat[] = [];
  let coach = '';

  if (several) {
    coach = {
      done: 'Every goal covered. Everything from here is extra credit.',
      ahead: `You're ${Math.floor(value - paceNow)}% ahead of an even ` +
          'pace. Here\'s what\'s still open.',
      'on-pace': 'Right on pace. Here\'s what\'s still open.',
      behind: `You're ${Math.ceil(paceNow - value)}% off an even pace ` +
          `with ${daysLeft === 1 ? 'one day' : `${daysLeft} days`} to go. ` +
          'Here\'s what closes the gap.',
      short: `You closed it out with ${percent}% of the goals covered.`,
      open: '',
    }[status];
  } else if (status === 'done') {
    const early = days - metOn;
    coach = ended || early <= 0 ?
        `Goal met${metOn > 0 ? ` on day ${metOn}` : ''}. Strong work.` :
        `Goal met on day ${metOn}, ${early} ${
            early === 1 ? 'day' :
                          'days'} early. Everything from here is extra credit.`;
    stats.push(
        {
          label: 'Goal met',
          n: `Day ${metOn}`,
          small: `of ${days}`,
          s: early > 0 ? `${early} ${early === 1 ? 'day' : 'days'} to spare` :
                         'Right at the wire',
        },
        {
          label: 'Past the goal',
          n: fmt(value - goal),
          s: `${fmt(value)} in all`,
        });
  } else if (status === 'short') {
    coach = `You closed it out at ${fmt(value)} of ${fmt(goal)}.`;
    stats.push(
        {label: 'Finished at', n: `${percent}%`, s: `${fmt(value)} of ${fmt(goal)}`},
        {label: 'Short by', n: fmt(remaining), s: `of the ${fmt(goal)} goal`});
  } else if (hasGoal && share >= 1) {
    // Enough to do every day that today has a number of its own
    const covered = today$ >= share;
    const lead = {
      ahead: `You're ${near(value - paceNow)} ahead of pace.`,
      'on-pace': 'Right on pace.',
      behind: `You're ${near(paceNow - value)} off the pace, and it's ` +
          'still there to be had.',
    }[status as 'ahead' | 'on-pace' | 'behind'];
    const later = perDay(remaining, daysAfter);
    const rest = daysAfter === 1 ?
        `${fmt(remaining)} tomorrow` :
        `${fmt(later)} a day over the last ${daysAfter} days`;
    coach = daysLeft === 1 ?
        `Last day: ${fmt(remaining)} to go gets you to ${fmt(goal)}.` :
        covered ?
        `Today's covered with ${fmt(today$)} in. ${rest} gets you to ${
            fmt(goal)}.` :
        today$ > 0 ?
        `${lead} ${fmt(share - today$)} more today keeps you on track for ${
            fmt(goal)}.` :
        `${lead} ${fmt(share)} a day through ${endLabel} gets you to ${
            fmt(goal)}.`;
    stats.push(
        {
          label: covered ? 'Today: covered' : 'Today',
          n: fmt(today$),
          small: `of ${fmt(share)}`,
          s: covered ?
              (today$ > share ? `${fmt(today$ - share)} past today's share` :
                                'Right on today\'s share') :
              daysLeft === 1 ? `${fmt(share - today$)} to go, on the last day` :
              today$ > 0 ? `${fmt(share - today$)} more to stay on track` :
                           `${fmt(share)} today keeps you on track`,
          percent: Math.min(today$ / share, 1) * 100,
          done: covered,
        },
        daysLeft === 1 ? {
          label: 'Left to go',
          n: fmt(remaining),
          s: 'It all comes down to today',
        } :
        covered ? {
          label: daysAfter === 1 ? 'Tomorrow' : 'From tomorrow',
          n: fmt(daysAfter === 1 ? remaining : later),
          small: daysAfter === 1 ? 'to finish' : 'a day',
          s: daysAfter === 1 ?
              'One day left after today' :
              `${fmt(remaining)} to go over ${daysAfter} days`,
        } :
                  {
                    label: 'Left to go',
                    n: fmt(remaining),
                    s: `${daysLeft} days left, counting today`,
                  });
  } else if (hasGoal) {
    // Less than one a day (beatdowns, Qs): count what's left, not a share
    const span = daysLeft === 1 ? 'today' : `in the ${daysLeft} days left`;
    coach = `${fmt(remaining)} to go ${span}.`;
    stats.push(
        {
          label: 'To finish',
          n: fmt(remaining),
          small: 'to go',
          s: daysLeft === 1 ? 'Last day' : `in ${daysLeft} days`,
        },
        status === 'ahead' ? {
          label: 'Ahead of pace',
          n: near(value - paceNow),
          s: `Pace has you at ${near(paceNow)} by tonight`,
        } :
        status === 'on-pace' && paceNow - value < 1 ? {
          label: 'Pace',
          n: 'On it',
          s: `Pace has you at ${near(paceNow)} by tonight`,
        } :
        status === 'on-pace' ? {
          label: 'Today\'s mark',
          n: near(paceNow - value),
          small: 'to go',
          s: `to be at ${near(paceNow)} by tonight`,
        } :
                               {
                                 label: 'Behind pace',
                                 n: near(paceNow - value),
                                 s: `Pace has you at ${near(paceNow)} by tonight`,
                               });
  } else {
    coach = value > 0 ?
        `${fmt(value)} on the board so far. Keep stacking them.` :
        'Nothing on the board yet. Today\'s a good day to start.';
  }

  if (!several) {
    const best = Math.max(...gains);
    const bestDay = gains.indexOf(best);
    const dateOf = (d: number) =>
        start.clone().add(d - 1, 'days').format('ddd, MMM D');
    if (!hasGoal) {
      const active = gains.filter(gain => gain > 0).length;
      stats.push(
          {
            label: 'Days in',
            n: String(active),
            small: `of ${day}`,
            s: ended ? 'days you put something up' : 'days so far with something up',
          },
          {
            label: 'Best day',
            n: fmt(best),
            s: best > 0 ? dateOf(bestDay) : 'Still to come',
          });
    }
    if (ended || status === 'done' || !hasGoal) {
      const projected = rate * days;
      stats.push({
        label: 'Your rate',
        n: near(Math.round(rate * 10) / 10),
        small: 'a day',
        s: ended || status === 'done' ?
            `over ${ended ? days : day} days` :
            value <= 0 ? 'Nothing on the board yet' :
            `On track for ${fmt(Math.round(projected))} by ${endLabel}`,
      });
    } else if (share >= 1) {
      // Something to keep going or to beat, in place of an average: days
      // in a row with something up (today doesn't break it until it's over)
      let streak = 0;
      for (let d = gains[day] > 0 ? day : day - 1; d >= 1 && gains[d] > 0; d--) {
        streak++;
      }
      stats.push(
          streak >= 2 ? {
            label: 'Streak',
            n: String(streak),
            small: 'days',
            s: gains[day] > 0 ? 'in a row with something up' :
                                `in a row. Check in today for ${streak + 1}`,
          } :
                        {
                          label: 'Best day',
                          n: fmt(best),
                          s: best <= 0 ? 'Still to come' :
                              bestDay === day ? 'Today, your biggest yet' :
                                                dateOf(bestDay),
                        });
    }
  }

  const goals: PaceGoal[] = !several ? [] : goalCols.map(col => {
    const target = columnGoal(columns, col.key);
    const score = boardValue(entry, col.key);
    const left = Math.max(0, target - score);
    const yesNo =
        challenge.customMetrics?.find(m => m.id === col.key)?.type === 'done';
    const daily = perDay(left, daysLeft);
    return {
      key: col.key,
      label: noun(col.label),
      value: yesNo ? (score > 0 ? 'Done' : 'Not yet') : fmt(score),
      goal: yesNo ? '' : fmt(target),
      percent: Math.min(score / target, 1) * 100,
      done: left <= 0,
      paceMark: yesNo || ended ? undefined : day / days * 100,
      need: left <= 0 ? 'Done' :
          ended ? `${fmt(left)} short` :
          yesNo ? 'Still to do' :
          daysLeft === 1 ? `${fmt(left)} to go today` :
          daily >= 1 ? `${fmt(left)} to go \u00b7 ${fmt(daily)} a day` :
                       `${fmt(left)} to go in ${daysLeft} days`,
    };
  });

  // The next spot up, measured in what the chart counts
  const measure = (e: ChallengeLeaderboardEntry) => several ?
      goalCompletionPercent(columns, e) :
      boardValue(e, single!.key);
  const gapText = (gap: number) => several ?
      `${Math.max(1, Math.round(gap))}%` :
      fmt(Math.round(gap * 10) / 10);
  const rank = board.ranks[mine];
  let rival: PersonalPace['rival'];
  if (status !== 'done' && !ended) {
    let above = mine - 1;
    while (above >= 0 && board.ranks[above] === rank) above--;
    let below = mine + 1;
    while (below < board.entries.length && board.ranks[below] === rank) below++;
    if (above >= 0) {
      const other = board.entries[above];
      const gap = measure(other) - measure(entry);
      rival = {
        name: other.paxName || other.userId,
        text: gap > 0 ?
            `is ${gapText(gap)} ahead of you in #${board.ranks[above]}` :
            `is just ahead of you in #${board.ranks[above]}`,
      };
    } else if (below < board.entries.length) {
      const other = board.entries[below];
      const gap = measure(entry) - measure(other);
      rival = {
        name: other.paxName || other.userId,
        text: gap > 0 ? `is chasing you, ${gapText(gap)} back` :
                        'is right behind you',
      };
    }
  }

  // The chart: days across, the count up the side
  const top = hasGoal ? Math.max(goal, value * 1.04) : niceMax(value);
  const px = (d: number) => Math.round(d / days * 10000) / 100;
  const py = (v: number) => Math.round((1 - v / top) * 10000) / 100;
  const line =
      series.map((v, d) => `${d === 0 ? 'M' : 'L'}${px(d)} ${py(v)}`).join(' ');
  const open = !ended && status !== 'done';
  const you = {x: px(day), y: py(value)};
  const mark = hasGoal && open ? {x: px(day), y: py(paceNow)} : undefined;
  const ticks = hasGoal ?
      [
        {y: py(goal), label: several ? '100%' : fmt(goal), goal: true},
        {y: py(goal / 2), label: several ? '50%' : fmt(goal / 2), goal: false},
      ] :
      [
        {y: py(top), label: fmt(top), goal: false},
        {y: py(top / 2), label: fmt(top / 2), goal: false},
      ];

  return {
    ended,
    status,
    statusLabel,
    unit: several ? 'of the goals' : noun(single!.label),
    value: show(value),
    of: !several && hasGoal ? `of ${fmt(goal)}` : '',
    percent,
    hasGoal,
    coach,
    stats,
    goals,
    rank,
    outOf: board.entries.length,
    rival,
    chart: {
      line,
      area: `${line} L${px(day)} 100 L0 100 Z`,
      pace: hasGoal ? `M0 100 L100 ${py(goal)}` : undefined,
      catchUp: hasGoal && open ? `M${you.x} ${you.y} L100 ${py(goal)}` :
                                 undefined,
      you,
      youLabel: show(value),
      // too close to tell apart: the number under the chart says it instead
      mark: mark && Math.abs(mark.y - you.y) >= 16 &&
              Math.abs(paceNow - value) >= 1 ?
          mark :
          undefined,
      markLabel: `Pace ${several ? show(paceNow) : near(paceNow)}`,
      labelsLeft: you.x > 45,
      todayX: you.x,
      todayLabel: ended ? endLabel : 'Today',
      startLabel: start.format('MMM D'),
      endLabel,
      ticks,
      summary: `${show(value)}${hasGoal ? ` of ${show(goal)}` : ''} ${
          ended ? 'at the finish' :
                  `on day ${day} of ${days}`}${
          hasGoal && open ? `; an even pace would be ${several ? show(paceNow) : near(paceNow)}` : ''}`,
    },
  };
}
