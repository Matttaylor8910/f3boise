import {AfterViewInit, Component, ElementRef, HostBinding, OnInit, QueryList, ViewChild, ViewChildren} from '@angular/core';

import {BreakdownVersus, BreakdownVersusRow} from '../../data/breakdown-data';
import {countUp, formatDate, plural} from '../motion';
import {BreakdownScene} from '../scene';

/** When the first row of the tape comes in, and how far apart they are. */
const ROW_START = 1250;
const ROW_STEP = 400;
/** The line from day one is drawn from here, for this long (see the scss). */
const LINE_START = 1250;
const LINE_MS = 1700;

type Side = 'cur'|'prev'|'even';

interface TapeRow {
  label: string;
  current: number;
  previous: number;
  /** Bar lengths, 0 to 1 of half the tape, against the larger of the two. */
  curW: number;
  prevW: number;
  winner: Side;
  /** "+44%", "+4", "new", "even" */
  chip: string;
  tone: 'up'|'down'|'even'|'new';
  /** When the row comes in, ms after the scene does. */
  delay: number;
  /** The row in a sentence, for a screen reader. */
  said: string;
}

interface Verdict {
  kind: 'win'|'loss'|'draw';
  head: string;
  tail: string;
  said: string;
}

interface Tick {
  x: number;
  color: string;
  q: boolean;
  delay: number;
}

/** From his first post to today, drawn left to right; positions are 0-100. */
interface Timeline {
  segments: Array<{from: number, width: number, kind: 'now'|'past'|'quiet'}>;
  ticks: Tick[];
  marks: Array<{x: number, label: string}>;
  /** A word under the stretch with no posts, when he has come back. */
  quiet: {x: number, label: string}|null;
  startDate: string;
  endLabel: string;
  endDate: string;
  said: string;
}

/**
 * You vs you: this year's man against last year's, as a title fight. A
 * tale of the tape for a man who posted last year too; for a rookie or a
 * man back after a year away, the other corner is empty and the line from
 * his first day runs to today instead.
 */
@Component({
  selector: 'app-bb-versus',
  templateUrl: './versus.scene.html',
  styleUrls: ['./versus.scene.scss'],
})
export class VersusScene extends BreakdownScene implements OnInit,
                                                           AfterViewInit {
  variant: 'fight'|'rookie'|'comeback' = 'fight';
  year = 0;
  previousYear = 0;
  nextYear = 0;
  /** "74" and "652", when his place in the valley is worth a mention. */
  rank: {place: string, of: string}|null = null;

  // The fight
  rows: TapeRow[] = [];
  verdict: Verdict = {kind: 'draw', head: '', tail: '', said: ''};
  verdictDelay = 0;
  /** The row that grew most, in words; or a kind word when none did. */
  swing: {tag: string|null, lead: string, rest: string} =
      {tag: null, lead: '', rest: ''};

  // No last year to fight
  titleLead = '';
  titleFire = '';
  emptyCaption = '';
  hero = {value: 0, label: ''};
  timeline: Timeline|null = null;
  stats: Array<{value: number, label: string}> = [];
  closing = '';

  @ViewChildren('prevNum') private prevNums!: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('curNum') private curNums!: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('statNum') private statNums!: QueryList<ElementRef<HTMLElement>>;
  @ViewChild('heroNum') private heroNum?: ElementRef<HTMLElement>;

  @HostBinding('class.solo')
  get solo(): boolean {
    return this.variant !== 'fight';
  }

  ngOnInit(): void {
    const data = this.data;
    this.year = data.year;
    this.previousYear = data.versus?.previousYear ?? data.year - 1;
    this.nextYear = data.year + 1;

    // only where it flatters, or at least doesn't sting: the top half
    const {rank, rankOf} = data.totals;
    if (rank > 0 && rankOf > 1 && rank * 2 <= rankOf) {
      this.rank = {
        place: rank.toLocaleString('en-US'),
        of: rankOf.toLocaleString('en-US'),
      };
    }

    if (data.versus) {
      this.variant = 'fight';
      this.buildFight(data.versus);
    } else if (data.isFirstYear) {
      this.variant = 'rookie';
      this.buildRookie();
    } else {
      this.variant = 'comeback';
      this.buildComeback();
    }
  }

  ngAfterViewInit(): void {
    if (this.variant === 'fight') {
      const prev = this.prevNums.toArray();
      const cur = this.curNums.toArray();
      this.rows.forEach((row, i) => {
        const delay = row.delay + 60;
        this.cleanup(
            countUp(prev[i]?.nativeElement, row.previous, 800, {delay}));
        this.cleanup(countUp(cur[i]?.nativeElement, row.current, 800, {delay}));
      });
      return;
    }
    this.cleanup(countUp(
        this.heroNum?.nativeElement, this.hero.value, 1500, {delay: 800}));
    this.statNums.forEach((el, i) => {
      const stat = this.stats[i];
      if (!stat) return;
      this.cleanup(countUp(
          el.nativeElement, stat.value, 900, {delay: 3200 + i * 110}));
    });
  }

  // -------------------------------------------------------------------
  // He posted last year: the tale of the tape
  // -------------------------------------------------------------------

  private buildFight(versus: BreakdownVersus): void {
    let wins = 0;
    let losses = 0;
    this.rows = versus.rows.map((row, i) => {
      const max = Math.max(row.current, row.previous, 1);
      // a bar that isn't nothing has to be seen
      const width = (n: number) => n <= 0 ? 0 : Math.max(n / max, 0.04);
      const winner: Side = row.current > row.previous ?
          'cur' :
          row.current < row.previous ? 'prev' : 'even';
      if (winner === 'cur') wins++;
      if (winner === 'prev') losses++;
      const delta = describeDelta(row.current, row.previous);
      return {
        label: row.label,
        current: row.current,
        previous: row.previous,
        curW: width(row.current),
        prevW: width(row.previous),
        winner,
        chip: delta.text,
        tone: delta.tone,
        delay: ROW_START + i * ROW_STEP,
        said: `${row.label}: ${row.previous.toLocaleString('en-US')} in ${
            versus.previousYear}, ${row.current.toLocaleString('en-US')} in ${
            this.year}.`,
      };
    });
    // once the last row has been called
    this.verdictDelay =
        ROW_START + Math.max(this.rows.length - 1, 0) * ROW_STEP + 1200;

    const prev = versus.previousYear;
    if (wins > losses) {
      const knockout = wins === this.rows.length;
      this.verdict = {
        kind: 'win',
        head: knockout ? `${this.year} by knockout,` : `${this.year} takes it,`,
        tail: `${wins} to ${losses}.`,
        said: '',
      };
    } else if (losses > wins) {
      this.verdict = {
        kind: 'loss',
        head: `${prev} you still holds the belt.`,
        tail: `Rematch in ${this.nextYear}.`,
        said: '',
      };
    } else {
      this.verdict = {
        kind: 'draw',
        head: 'Dead even.',
        tail: 'One more post settles it.',
        said: '',
      };
    }
    this.verdict.said = `${this.verdict.head} ${this.verdict.tail}`;

    this.swing = this.describeSwing(versus.rows);
  }

  /** The row with the largest relative gain, as a sentence. */
  private describeSwing(rows: BreakdownVersusRow[]):
      {tag: string|null, lead: string, rest: string} {
    let best: BreakdownVersusRow|null = null;
    let bestGain = 0;
    for (const row of rows) {
      if (row.current <= row.previous) continue;
      const gain = row.previous > 0 ?
          (row.current - row.previous) / row.previous :
          Number.MAX_VALUE;
      if (gain > bestGain) {
        best = row;
        bestGain = gain;
      }
    }
    if (!best) {
      // nothing grew: he still showed up, and that is the part that counts
      return {
        tag: null,
        lead: `${plural(this.data.totals.posts, 'post')} kept you in the ring.`,
        rest: ' The gloom will still be there in January.',
      };
    }
    const more = best.current - best.previous;
    const tag = 'Biggest swing';
    switch (best.key) {
      case 'posts':
        return {tag, lead: plural(more, 'more post'), rest: ' than last year.'};
      case 'hours':
        return {
          tag,
          lead: plural(more, 'more hour'),
          rest: ' in the gloom than last year.',
        };
      case 'qs':
        return best.previous === 0 ?
            {
              tag,
              lead: 'You picked up the Q:',
              rest: ` ${plural(best.current, 'time')} this year.`,
            } :
            {tag, lead: plural(more, 'more Q'), rest: ' than last year.'};
      case 'paxMet':
        return {
          tag,
          lead: plural(more, 'more man', 'more men'),
          rest: ' in your corner than last year.',
        };
      case 'aos':
        return {
          tag,
          lead: plural(more, 'more AO'),
          rest: ' on your map than last year.',
        };
      default:
        return {
          tag,
          lead: plural(more, 'more week'),
          rest: ' with a post than last year.',
        };
    }
  }

  // -------------------------------------------------------------------
  // His first year: nobody in the other corner yet
  // -------------------------------------------------------------------

  private buildRookie(): void {
    const data = this.data;
    const totals = data.totals;
    const first = data.firstPostEver ?? data.posts[0]?.date ?? data.asOf;
    const days = Math.max(daysBetween(first, data.asOf), 0);
    const live = isToday(data.asOf);

    this.titleLead = 'Rookie';
    this.titleFire = 'season';
    this.emptyCaption = `No ${this.previousYear} you to fight`;
    if (days === 0) {
      this.hero = {value: 1, label: 'day in. It starts here'};
    } else {
      this.hero = {
        value: days,
        label: `${days === 1 ? 'day' : 'days'} ${
            live ? 'since day one' : 'from day one to year\'s end'}`,
      };
    }

    const span = Math.max(days, 1);
    const at = (date: string) => clampPercent(daysBetween(first, date) / span);
    const marks: Array<{x: number, label: string}> = [];
    if (days >= 60) {
      const [, firstMonth] = first.split('-').map(Number);
      const [, lastMonth] = data.asOf.split('-').map(Number);
      for (let m = firstMonth + 1; m <= lastMonth; m++) {
        const x = at(`${data.year}-${pad(m)}-01`);
        // clear of the dots at either end
        if (x < 5 || x > 96) continue;
        marks.push({x, label: 'JFMAMJJASOND'.charAt(m - 1)});
      }
    }
    this.timeline = {
      segments: [{from: 0, width: 100, kind: 'now'}],
      ticks: data.posts.map(post => tick(at(post.date), post.color, post.wasQ)),
      marks,
      quiet: null,
      startDate: formatDate(first, 'weekday'),
      endLabel: live ? 'Today' : 'Year\'s end',
      endDate: formatDate(data.asOf, 'short'),
      said: `A line from your first post on ${
          formatDate(first, 'weekday')} to ${formatDate(data.asOf, 'long')}, ` +
          `with a mark for each of your ${plural(totals.posts, 'post')}.`,
    };

    this.stats = [
      {value: totals.posts, label: totals.posts === 1 ? 'post' : 'posts'},
      {value: totals.qs, label: totals.qs === 1 ? 'Q' : 'Qs'},
      {value: totals.paxMet, label: totals.paxMet === 1 ? 'man met' : 'men met'},
      {value: totals.aos, label: totals.aos === 1 ? 'AO' : 'AOs'},
      // a rookie without a Q yet doesn't need a zero pointed out
    ].filter(stat => stat.value > 0);

    const posts = plural(totals.posts, 'post');
    if (totals.posts === 1) {
      this.closing = 'One post on the books. Every streak in the valley ' +
          'started exactly like that.';
    } else if (totals.posts <= 5) {
      this.closing =
          `${posts} in. The first one is the hardest, and it's behind you.`;
    } else if (totals.posts < 30) {
      this.closing =
          `${posts} in your first year. That's a habit taking hold.`;
    } else if (totals.posts < 100) {
      this.closing = `${posts} as a rookie. ${
          this.nextYear} you has a real fight coming.`;
    } else {
      this.closing = `${posts} as a rookie. ${
          this.nextYear} you has his work cut out.`;
    }
  }

  // -------------------------------------------------------------------
  // Not his first year, but nothing last year: the comeback
  // -------------------------------------------------------------------

  private buildComeback(): void {
    const data = this.data;
    const totals = data.totals;
    const yearStart = `${data.year}-01-01`;
    const first = data.firstPostEver ?? yearStart;
    const firstYear = Number(first.slice(0, 4)) || data.year;
    const live = isToday(data.asOf);

    this.titleLead = 'Back in the';
    this.titleFire = 'gloom';
    // (a hyphen that won't break the line in the middle of the word)
    this.emptyCaption = `${this.previousYear} you missed weigh\u2011in`;
    this.hero = {
      value: totals.posts,
      label: `${totals.posts === 1 ? 'post' : 'posts'} since you came back`,
    };

    // Not to scale: the years before get the first 30%, the year off the
    // next 20%, and this year the right half, where his posts stand
    const quietFrom = 30;
    const prevStart = `${this.previousYear}-01-01`;
    const pastSpan = Math.max(daysBetween(first, prevStart), 1);
    const nowSpan = Math.max(daysBetween(yearStart, data.asOf), 1);
    const past = (date: string) =>
        clampPercent(daysBetween(first, date) / pastSpan) * quietFrom / 100;
    const now = (date: string) =>
        50 + clampPercent(daysBetween(yearStart, date) / nowSpan) / 2;

    const marks: Array<{x: number, label: string}> = [];
    // every year when there are few; every other one when there are many
    const step = this.previousYear - firstYear > 5 ? 2 : 1;
    for (let y = this.previousYear - 1; y > firstYear; y -= step) {
      marks.push({x: past(`${y}-01-01`), label: `'${String(y).slice(2)}`});
    }
    this.timeline = {
      segments: [
        {from: 0, width: quietFrom, kind: 'past'},
        {from: quietFrom, width: 50 - quietFrom, kind: 'quiet'},
        {from: 50, width: 50, kind: 'now'},
      ],
      ticks: data.posts.map(post => tick(now(post.date), post.color, post.wasQ)),
      marks,
      quiet: {x: (quietFrom + 50) / 2, label: `${this.previousYear} off`},
      startDate: `${formatDate(first, 'long')}, ${firstYear}`,
      endLabel: live ? 'Today' : 'Year\'s end',
      endDate: formatDate(data.asOf, 'short'),
      said: `A line from your first post on ${formatDate(first, 'long')}, ${
          firstYear}, across a ${this.previousYear} with no posts, to ${
          plural(totals.posts, 'post')} in ${data.year}.`,
    };

    this.stats = [
      {value: data.yearsIn, label: data.yearsIn === 1 ? 'year in' : 'years in'},
      {value: data.allTimePosts, label: 'posts all time'},
      {value: totals.paxMet, label: 'men this year'},
    ].filter(stat => stat.value > 0);

    this.closing = totals.posts === 1 ?
        'One post after a year away. That\'s how every comeback starts.' :
        `No posts in ${this.previousYear}, ${plural(totals.posts, 'post')} in ${
            data.year}. That's a comeback.`;
  }
}

/** What goes in a row's chip: this year against last. */
function describeDelta(current: number, previous: number):
    {text: string, tone: 'up'|'down'|'even'|'new'} {
  if (current === previous) return {text: 'even', tone: 'even'};
  if (previous === 0) return {text: 'new', tone: 'new'};
  const diff = current - previous;
  const sign = diff > 0 ? '+' : '\u2212';
  const percent = Math.round(Math.abs(diff) / previous * 100);
  // "+300%" of 2 is noise: with small numbers, say how many
  const text = previous < 10 || percent === 0 || percent > 999 ?
      `${sign}${Math.abs(diff).toLocaleString('en-US')}` :
      `${sign}${percent}%`;
  return {text, tone: diff > 0 ? 'up' : 'down'};
}

/** A post on the line, coming up as the line reaches it. */
function tick(x: number, color: string, q: boolean): Tick {
  // the line is drawn ease-in-out: when is it this far along?
  const p = x / 100;
  const t = p < 0.5 ? Math.sqrt(p / 2) : 1 - Math.sqrt((1 - p) / 2);
  return {x, color, q, delay: Math.round(LINE_START + t * LINE_MS)};
}

function clampPercent(share: number): number {
  return Math.min(Math.max(share, 0), 1) * 100;
}

/** Whole days from one 'YYYY-MM-DD' to another. */
function daysBetween(from: string, to: string): number {
  const utc = (date: string) => {
    const [y, m, d] = date.split('-').map(Number);
    return Date.UTC(y || 0, (m || 1) - 1, d || 1);
  };
  return Math.round((utc(to) - utc(from)) / 86400000);
}

/** The year is still going: its last counted day is today, or near it. */
function isToday(asOf: string): boolean {
  const now = new Date();
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${
      pad(now.getDate())}`;
  return Math.abs(daysBetween(asOf, today)) <= 1;
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}
