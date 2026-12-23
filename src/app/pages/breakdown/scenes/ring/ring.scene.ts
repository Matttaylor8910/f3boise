import {AfterViewInit, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {ease, fitCanvas, formatDate, loop, reducedMotion, tween} from '../motion';
import {BreakdownScene} from '../scene';

/** A fact under the dial. */
interface Fact {
  value: string;
  label: string;
  note: string;
  /** The note is "still alive": show it lit. */
  alive: boolean;
}

/** A day he posted, ready to draw. */
interface Spoke {
  day: number;
  color: string;
  q: boolean;
}

/** A pulsing ring on a lit spoke, for a year with only a few of them. */
interface Beacon {
  left: number;
  top: number;
  color: string;
  at: string;
}

const TAU = Math.PI * 2;
const TOP = -Math.PI / 2;

// The frame's colours, for the canvas (which can't read the CSS tokens)
const EMBER = '#ff7a3d';
const EMBER_HOT = '#ffb347';
const INK = '246, 242, 234';
const FONT = '"Barlow Condensed", "Arial Narrow", sans-serif';

/** Radii, in thousandths of the ring's box (so 500 is its edge). */
const R = {
  month: 258,
  monthTick: 281,
  axle: 291,
  inner: 298,
  tick: 311,
  post: 404,
  q: 432,
  streak: 454,
  labelInner: 469,
  labelOuter: 493,
  handFrom: 277,
  handTo: 462,
};

/** The streak's name: its size, in the same units. */
const LABEL_SIZE = 31;

/** The storyboard, in ms after the scene appears. */
const SWEEP_AT = 450;
const SWEEP_MS = 2800;
const SWEEP_END = SWEEP_AT + SWEEP_MS;
const HAND_FADE = 600;
const SETTLED = SWEEP_END + 1100;

const NUMBER_WORDS =
    ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;

/** How far round the hand is: eases off the mark and into the finish. */
const sweepEase = (p: number) => 0.45 * p + 0.55 * ease.inOutCubic(p);

/**
 * Year Ring: his whole year as one dial, a spoke for every day, January 1st
 * at twelve o'clock. A hand sweeps once round it, lighting the days he
 * posted in their AO's colour; then his longest streak draws on outside.
 */
@Component({
  selector: 'app-bb-ring',
  templateUrl: './ring.scene.html',
  styleUrls: ['./ring.scene.scss'],
})
export class RingScene extends BreakdownScene implements OnInit, AfterViewInit {
  @ViewChild('wrap') private wrapRef!: ElementRef<HTMLElement>;
  @ViewChild('ring') private ringRef!: ElementRef<HTMLElement>;
  @ViewChild('bloom') private bloomRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('dial') private dialRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('streak') private streakRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('hub') private hubRef!: ElementRef<HTMLElement>;
  @ViewChild('num') private numRef!: ElementRef<HTMLElement>;

  // What the template shows
  eyebrow = '';
  title = '';
  /** What the spokes mean, in words; empty when the legend says it. */
  key = '';
  /** Few enough lit spokes that each gets a glow and a beacon. */
  sparse = false;
  hasQs = false;
  homeColor = EMBER;
  hubLabel = '';
  hubValue = '';
  hubOf = '';
  hubOfColor: string|null = null;
  hubNote = '';
  /** The middle is the date of his one post, not a count. */
  hubIsDate = false;
  /** On a quiet ring the middle waits for the hand to find his first. */
  hubWaits = false;
  facts: Fact[] = [];
  ledeLead = '';
  ledeRest = '';
  beacons: Beacon[] = [];

  // The dial
  private n = 365;
  /** The day the hand stops at: today, or the top again for a year gone. */
  private sweepTo = 365;
  private spokes: Spoke[] = [];
  /** Lit spokes are wider on a ring with few of them, so each one reads. */
  private spokeWidth = 0.64;
  private monthStarts: number[] = [];
  /** The days on which the number in the middle goes up by one. */
  private countDays: number[] = [];
  private countTo = 0;
  /** When each day was lit, in ms on the scene's clock; -1 while dark. */
  private litAt = new Float32Array(366).fill(-1);

  // The streak's arc
  private hasStreak = false;
  private streakFrom = 0;
  private streakTo = 0;
  private streakReachesBack = false;
  private streakText = '';
  private streakDrawn = 0;
  private streakLabelAlpha = 0;

  // Drawing state
  private dial: CanvasRenderingContext2D|null = null;
  private bloom: CanvasRenderingContext2D|null = null;
  private over: CanvasRenderingContext2D|null = null;
  /** The canvas's side in the px it is drawn in. */
  private side = 0;
  private boxSize = 0;
  /** How far from the middle the drawing gets sideways, in ring units. */
  private reach = 450;
  private clock = 0;
  private shown = -1;

  ngOnInit(): void {
    const data = this.data;
    const {totals, streak, posts, days} = data;
    this.n = days.length || data.daysInYear;
    this.sweepTo = Math.min(Math.max(data.daysElapsed, 1), this.n);
    this.litAt = new Float32Array(this.n).fill(-1);

    this.spokes = [];
    for (const day of days) {
      if (day.posts > 0 && !day.future) {
        this.spokes.push(
            {day: day.dayOfYear, color: day.color ?? EMBER, q: day.q});
      }
    }
    const lit = this.spokes.length;
    this.sparse = lit <= 6;
    this.spokeWidth = this.sparse ? 1.9 : lit <= 30 ? 1.15 : 0.64;

    this.monthStarts = [];
    for (const day of days) {
      if (this.monthStarts.length <= day.month) {
        this.monthStarts.push(day.dayOfYear);
      }
    }

    const rookie = data.isFirstYear;
    const first = posts[0];
    const one = lit === 1 && !!first;

    // ---- the middle of the dial ----
    if (one) {
      this.hubIsDate = true;
      this.hubLabel = rookie ? 'Day one' : 'Lit on';
      this.hubValue = formatDate(first.date);
      this.hubOf = `at ${first.aoName}`;
      this.hubOfColor = first.color;
    } else if (this.sparse) {
      this.hubLabel = 'Showed up';
      this.countDays = this.spokes.map(s => s.day);
      this.countTo = totals.activeDays;
      this.hubOf = 'mornings';
    } else {
      const seen = new Set<number>();
      for (const post of posts) {
        if (!seen.has(post.week)) {
          seen.add(post.week);
          this.countDays.push(post.dayOfYear);
        }
      }
      this.countTo = totals.activeWeeks;
      this.hubLabel = 'Posted in';
      this.hubOf = `of ${this.weeksCounted} ${
          this.weeksCounted === 1 ? 'week' : 'weeks'}`;
      if (this.weeksCounted < totals.totalWeeks) {
        this.hubNote = 'since day one';
      }
    }
    if (!one) this.hubValue = String(this.countTo);
    this.hubWaits = this.sparse;

    // ---- the streak ----
    this.hasStreak =
        streak.weeks >= 2 && streak.endDayOfYear >= streak.startDayOfYear;
    this.streakFrom = this.edge(streak.startDayOfYear);
    this.streakTo = Math.min(
        this.edge(streak.endDayOfYear + 1), this.streakFrom + TAU * 0.9985);
    this.streakReachesBack = streak.start < `${data.year}-01-01`;
    this.streakText = `${streak.weeks} weeks straight`.toUpperCase();
    if (this.hasStreak) {
      // the arc and its glow, and as much of its name as sits out sideways
      const middle = (this.streakFrom + this.streakTo) / 2;
      const half = this.streakText.length * LABEL_SIZE * 0.58 / 2 / 480;
      this.reach = Math.max(
          470, (R.labelOuter + 3) * widestCos(middle - half, middle + half));
    }

    const alive = streak.current > 1 && streak.current === streak.weeks;
    if (this.hasStreak) {
      this.facts.push({
        value: String(streak.weeks),
        label: 'week streak',
        note: alive ? 'still alive' :
            this.streakReachesBack ? `since ${monthAndYear(streak.start)}` :
                                     `${formatDate(streak.start)} to ${
                                         formatDate(streak.end)}`,
        alive,
      });
    }
    if (streak.current > 1 && !alive) {
      this.facts.push({
        value: String(streak.current),
        label: 'weeks running',
        note: 'still alive',
        alive: true,
      });
    }
    if (streak.bestWeekPosts >= 2) {
      this.facts.push({
        value: String(streak.bestWeekPosts),
        label: 'posts in a week',
        note: `week of ${formatDate(streak.bestWeekStart)}`,
        alive: false,
      });
    }

    // ---- the words ----
    this.eyebrow = `${this.n} days, one dial`;
    this.hasQs = totals.qs > 0;
    this.homeColor = data.home.color;
    this.key = this.sparse ? 'One spoke for every day. Watch for yours.' : '';
    this.write(rookie, one);

    // ---- a beacon on his latest, on a ring with only a few lit ----
    if (this.sparse) {
      this.beacons = this.spokes.slice(-1).map(spoke => {
        const a = this.mid(spoke.day);
        const r = (spoke.q ? R.q : R.post) / 10;
        return {
          left: 50 + Math.cos(a) * r,
          top: 50 + Math.sin(a) * r,
          color: spoke.color,
          at: `${Math.round(this.passesAt(spoke.day))}ms`,
        };
      });
    }
  }

  ngAfterViewInit(): void {
    this.layout();
    if (typeof ResizeObserver === 'function') {
      const watcher = new ResizeObserver(() => this.layout());
      watcher.observe(this.wrapRef.nativeElement);
      this.cleanup(() => watcher.disconnect());
    }

    // The month labels are drawn, so they need the face to have arrived
    let gone = false;
    this.cleanup(() => gone = true);
    const fonts = (document as any).fonts;
    if (fonts?.load) {
      fonts.load(`700 12px ${FONT}`)
          .then(() => {
            if (!gone) this.repaint();
          })
          .catch(() => undefined);
    }

    if (reducedMotion()) {
      for (const spoke of this.spokes) this.litAt[spoke.day] = -1e6;
      this.clock = 1e6;
      this.hubRef.nativeElement.classList.add('hub--lit');
      this.streakDrawn = this.streakLabelAlpha = 1;
      this.repaint();
      return;
    }

    if (!this.hubIsDate) this.setCount(0);
    const stop = loop((_dt, elapsed) => {
      this.clock = elapsed;
      this.sweep(elapsed);
      this.paintDial();
      if (elapsed >= SETTLED) {
        stop();
        this.setCount(this.countTo);
      }
    });
    this.cleanup(stop);

    if (this.hasStreak) {
      const total = 1500;
      this.cleanup(tween(total, progress => {
        const ms = progress * total;
        this.streakDrawn = ease.inOutCubic(clamp01(ms / 950));
        this.streakLabelAlpha = clamp01((ms - 800) / 600);
        this.paintStreak();
      }, {delay: SWEEP_END + 150, ease: ease.linear}));
    }
  }

  /** Weeks the middle counts out of: all so far, or since his first post. */
  private get weeksCounted(): number {
    const {totals, posts} = this.data;
    if (!this.data.isFirstYear || !posts.length) return totals.totalWeeks;
    return Math.max(totals.totalWeeks - posts[0].week, totals.activeWeeks, 1);
  }

  /** The headline and the line under the dial: kind about the gaps. */
  private write(rookie: boolean, one: boolean): void {
    const {totals, streak, posts, months, days} = this.data;
    const lit = this.spokes.length;
    const first = posts[0];
    this.title = `The shape of ${this.data.year}`;

    if (one) {
      this.title = rookie ? 'It starts with one' : 'One on the board';
      this.ledeLead = 'One spoke, lit.';
      this.ledeRest = rookie ?
          'Every full ring out there started exactly like this.' :
          'You know the way back, and the gloom kept your spot.';
      return;
    }

    if (this.sparse) {
      this.title = 'A few good mornings';
      if (!rookie && first && first.dayOfYear >= 60) {
        this.ledeLead = `Quiet until ${months[first.month].name}.`;
        this.ledeRest =
            'And then you came back. Showing up again is the hard part.';
      } else {
        this.ledeLead = `${NUMBER_WORDS[lit] ?? lit} mornings on the dial.`;
        this.ledeRest = rookie ?
            `They're yours for good, and there's a whole ring of room for more.` :
            'The gloom kept your spot. Come light a few more.';
      }
      return;
    }

    const of = this.weeksCounted;
    const missed = of - totals.activeWeeks;
    const span = of < totals.totalWeeks ? 'since day one' : 'all year';
    if (missed <= 0) {
      this.title = 'Not one week off';
      this.ledeLead = 'Not one empty week.';
      this.ledeRest =
          'The hand went looking for a gap and came back with nothing.';
      return;
    }
    if (missed <= 2) {
      this.title = 'Barely a gap';
      this.ledeLead = `${NUMBER_WORDS[missed]} ${
          missed === 1 ? 'week' : 'weeks'} off ${span}.`;
      this.ledeRest = `We'll allow it.`;
      return;
    }

    // A long dark stretch, and the comeback after it
    const gap = this.longestGap();
    const lead = !rookie && first ? first.dayOfYear : 0;
    if (lead >= 45 && lead >= streak.longestGapDays) {
      this.ledeLead = `Quiet until ${months[first.month].name}.`;
      this.ledeRest = 'And then you came back, and the ring shows it.';
      return;
    }
    if (streak.longestGapDays >= 45 && gap) {
      this.ledeLead = `${streak.longestGapDays} days dark`;
      this.ledeRest = `from ${months[days[gap.from].month].name} to ${
          months[days[gap.to].month].name}. And then you came back.`;
      return;
    }

    if (totals.activeWeeks / of >= 0.7) {
      this.ledeLead = 'More lit than dark.';
      this.ledeRest = `That's not luck. That's a habit.`;
      return;
    }
    this.ledeLead = `Gaps and all, it's yours.`;
    this.ledeRest = 'Every lit spoke is a morning you beat the fartsack.';
  }

  /** The two posts either side of his longest stretch away, or null. */
  private longestGap(): {from: number, to: number}|null {
    let best: {from: number, to: number}|null = null;
    for (let i = 1; i < this.spokes.length; i++) {
      const from = this.spokes[i - 1].day;
      const to = this.spokes[i].day;
      if (!best || to - from > best.to - best.from) best = {from, to};
    }
    return best;
  }

  // -------------------------------------------------------------------
  // Geometry
  // -------------------------------------------------------------------

  /** The angle where a day begins: January 1st starts at twelve o'clock. */
  private edge(day: number): number {
    return TOP + (day / this.n) * TAU;
  }

  /** The angle through the middle of a day. */
  private mid(day: number): number {
    return this.edge(day + 0.5);
  }

  /** When the hand passes a day, in ms on the scene's clock. */
  private passesAt(day: number): number {
    const target = clamp01((day + 0.5) / this.sweepTo);
    let low = 0;
    let high = 1;
    for (let i = 0; i < 22; i++) {
      const middle = (low + high) / 2;
      if (sweepEase(middle) < target) {
        low = middle;
      } else {
        high = middle;
      }
    }
    return SWEEP_AT + high * SWEEP_MS;
  }

  /** The day the hand is over at a moment on the scene's clock. */
  private handDay(t: number): number {
    return sweepEase(clamp01((t - SWEEP_AT) / SWEEP_MS)) * this.sweepTo;
  }

  // -------------------------------------------------------------------
  // The sweep
  // -------------------------------------------------------------------

  /** Light what the hand has passed, and keep the middle's count in step. */
  private sweep(t: number): void {
    if (t < SWEEP_AT) return;
    const reached = this.handDay(t);
    for (const spoke of this.spokes) {
      if (spoke.day + 0.5 > reached) break;
      if (this.litAt[spoke.day] < 0) {
        this.litAt[spoke.day] = t;
        if (this.hubWaits) {
          this.hubRef.nativeElement.classList.add('hub--lit');
        }
      }
    }
    if (this.hubIsDate) return;
    let count = 0;
    for (const day of this.countDays) {
      if (day + 0.5 > reached) break;
      count++;
    }
    this.setCount(Math.min(count, this.countTo));
  }

  private setCount(count: number): void {
    if (this.hubIsDate || count === this.shown) return;
    this.shown = count;
    this.numRef.nativeElement.textContent = String(count);
  }

  // -------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------

  /** Fit the ring to the room it has: the biggest square, in whole px. */
  private layout(): void {
    const wrap = this.wrapRef.nativeElement;
    // The box may run past the stage's sides: only its empty corners and
    // whatever the streak's name doesn't need are out there.
    const across = (wrap.clientWidth / 2 - 8) * 1000 / this.reach;
    const size = Math.floor(Math.min(across, wrap.clientHeight) / 2) * 2;
    if (size <= 0 || size === this.boxSize) return;
    this.boxSize = size;
    this.ringRef.nativeElement.style.setProperty('--ring', `${size}px`);
    const dial = fitCanvas(this.dialRef.nativeElement);
    this.dial = dial.ctx;
    this.side = dial.width;
    this.bloom = fitCanvas(this.bloomRef.nativeElement).ctx;
    this.over = fitCanvas(this.streakRef.nativeElement).ctx;
    this.repaint();
  }

  private repaint(): void {
    this.paintDial();
    this.paintStreak();
  }

  /** A day's slot between two radii, `width` slots wide. */
  private wedge(
      ctx: CanvasRenderingContext2D, day: number, from: number, to: number,
      width: number): void {
    const k = this.side / 1000;
    const c = this.side / 2;
    const a = this.mid(day);
    const half = (TAU / this.n) * width / 2;
    const cos0 = Math.cos(a - half);
    const sin0 = Math.sin(a - half);
    const cos1 = Math.cos(a + half);
    const sin1 = Math.sin(a + half);
    ctx.moveTo(c + cos0 * from * k, c + sin0 * from * k);
    ctx.lineTo(c + cos0 * to * k, c + sin0 * to * k);
    ctx.lineTo(c + cos1 * to * k, c + sin1 * to * k);
    ctx.lineTo(c + cos1 * from * k, c + sin1 * from * k);
    ctx.closePath();
  }

  private paintDial(): void {
    const ctx = this.dial;
    if (!ctx || !this.side) return;
    const t = this.clock;
    const side = this.side;
    const k = side / 1000;
    const c = side / 2;
    const n = this.n;
    const days = this.data.days;
    ctx.clearRect(0, 0, side, side);
    const bloom = this.bloom;
    bloom?.clearRect(0, 0, side, side);

    // The empty dial wipes on clockwise before the hand sets off
    const intro = clamp01((t - 40) / 520);
    const revealed = ease.outCubic(intro) * n * 1.02;

    // the track the spokes stand in: an axle, a rim, and the room between,
    // so even an empty year reads as a ring waiting to be filled
    const wiped = TOP + TAU * ease.outCubic(intro);
    ctx.globalAlpha = intro;
    ctx.fillStyle = `rgba(${INK}, 0.028)`;
    ctx.beginPath();
    ctx.arc(c, c, R.post * k, TOP, wiped);
    ctx.arc(c, c, R.inner * k, wiped, TOP, true);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = Math.max(1, 1.6 * k);
    ctx.strokeStyle = `rgba(${INK}, 0.1)`;
    ctx.beginPath();
    ctx.arc(c, c, R.axle * k, TOP, wiped);
    ctx.stroke();
    ctx.strokeStyle = `rgba(${INK}, 0.07)`;
    ctx.beginPath();
    ctx.arc(c, c, R.post * k, TOP, wiped);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // days gone by with no post (and posts the hand hasn't reached yet)
    ctx.beginPath();
    for (let d = 0; d < n && d <= revealed; d++) {
      if (days[d]?.future || this.litAt[d] >= 0 || this.litAt[d] < -1) continue;
      this.wedge(ctx, d, R.inner, R.tick, 0.5);
    }
    ctx.fillStyle = `rgba(${INK}, 0.24)`;
    ctx.fill();

    // days still to come: just a dot each
    ctx.beginPath();
    for (let d = 0; d < n && d <= revealed; d++) {
      if (!days[d]?.future) continue;
      const a = this.mid(d);
      const x = c + Math.cos(a) * (R.inner + 4) * k;
      const y = c + Math.sin(a) * (R.inner + 4) * k;
      ctx.moveTo(x + 1.7 * k, y);
      ctx.arc(x, y, Math.max(0.6, 1.7 * k), 0, TAU);
    }
    ctx.fillStyle = `rgba(${INK}, 0.2)`;
    ctx.fill();

    // months: a notch where each begins, and its name inside
    const months = this.data.months;
    ctx.font = `700 ${Math.max(9, 31 * k)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = Math.max(1, 1.6 * k);
    for (let m = 0; m < this.monthStarts.length; m++) {
      const start = this.monthStarts[m];
      const end = m + 1 < this.monthStarts.length ? this.monthStarts[m + 1] : n;
      const month = months[m];
      const seen = clamp01((revealed - start) / 12);
      if (seen <= 0) break;

      const notch = this.edge(start);
      ctx.strokeStyle = `rgba(${INK}, ${0.28 * seen})`;
      ctx.beginPath();
      ctx.moveTo(
          c + Math.cos(notch) * R.monthTick * k,
          c + Math.sin(notch) * R.monthTick * k);
      ctx.lineTo(
          c + Math.cos(notch) * R.axle * k, c + Math.sin(notch) * R.axle * k);
      ctx.stroke();

      const a = this.edge((start + end) / 2);
      const ink = month?.future ? 0.3 : month?.posts ? 0.82 : 0.46;
      ctx.fillStyle = `rgba(${INK}, ${ink * seen})`;
      ctx.fillText(
          (month?.label ?? '').toUpperCase(), c + Math.cos(a) * R.month * k,
          c + Math.sin(a) * R.month * k);
    }

    // the days he posted, lit
    const width = this.spokeWidth;
    for (const spoke of this.spokes) {
      const at = this.litAt[spoke.day];
      if (at === -1) continue;
      const age = t - at;
      const grown = ease.outBack(clamp01(age / 460));
      const reach = spoke.q ? R.q : R.post;
      const tip = R.inner + (reach - R.inner) * grown;
      const flash = 1 - clamp01(age / 700);

      // its glow, on the blurred layer underneath
      if (bloom) {
        bloom.fillStyle = spoke.color;
        bloom.beginPath();
        this.wedge(
            bloom, spoke.day, R.inner - 4, tip + 8,
            width * (this.sparse ? 1.25 : 1.7));
        bloom.fill();
      }

      ctx.fillStyle = spoke.color;
      if (this.sparse) {
        ctx.shadowColor = spoke.color;
        ctx.shadowBlur = 7 + 16 * flash;
      }
      ctx.beginPath();
      this.wedge(ctx, spoke.day, R.inner, tip, width);
      ctx.fill();
      ctx.shadowBlur = 0;

      // the Q: a bright cap on a taller spoke
      if (spoke.q) {
        const a = this.mid(spoke.day);
        ctx.fillStyle = `rgba(${INK}, 0.95)`;
        ctx.beginPath();
        ctx.arc(
            c + Math.cos(a) * (tip + 7) * k, c + Math.sin(a) * (tip + 7) * k,
            Math.max(1, (this.sparse ? 5 : 3.4) * k), 0, TAU);
        ctx.fill();
      }

      // white-hot as the hand passes, then its own colour
      if (flash > 0) {
        ctx.globalAlpha = flash * 0.9;
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        this.wedge(ctx, spoke.day, R.inner, tip, width * 1.35);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // on a quiet ring, each one lands with a ripple
      if (this.sparse && age < 900) {
        const a = this.mid(spoke.day);
        const out = ease.outCubic(age / 900);
        ctx.globalAlpha = 1 - age / 900;
        ctx.strokeStyle = spoke.color;
        ctx.lineWidth = Math.max(1, 3 * k);
        ctx.beginPath();
        ctx.arc(
            c + Math.cos(a) * reach * k, c + Math.sin(a) * reach * k,
            (12 + 90 * out) * k, 0, TAU);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    this.paintHand(ctx, t, k, c);
  }

  /** The sweep hand, its afterglow, and where it comes to rest. */
  private paintHand(
      ctx: CanvasRenderingContext2D, t: number, k: number, c: number): void {
    if (t < SWEEP_AT) return;
    const a = this.edge(this.handDay(t));
    // In a year still running it comes to rest at today, drawn back to a
    // notch inside the dial; in a year gone by it has come full circle.
    const parks = this.sweepTo < this.n;
    const rest =
        t < SWEEP_END ? 0 : ease.outCubic(clamp01((t - SWEEP_END) / HAND_FADE));
    const strength = t < SWEEP_END ? clamp01((t - SWEEP_AT) / 180) :
        parks ? 1 - 0.1 * rest :
                1 - rest;
    if (strength <= 0) return;
    const handFrom = R.handFrom - 7 * rest;
    const handTo = parks ? R.handTo + (R.axle - R.handTo) * rest : R.handTo;

    // afterglow, trailing behind
    const trail = t < SWEEP_END ? 1 : 1 - clamp01((t - SWEEP_END) / HAND_FADE);
    const span = Math.min(a - TOP, 0.66);
    if (trail > 0 && span > 0.01) {
      const slices = 22;
      ctx.fillStyle = EMBER;
      for (let i = 0; i < slices; i++) {
        const from = a - span * (i + 1) / slices;
        const to = a - span * i / slices;
        ctx.globalAlpha = 0.24 * trail * Math.pow(1 - i / slices, 2);
        ctx.beginPath();
        ctx.arc(c, c, (R.q + 6) * k, from, to + 0.002);
        ctx.arc(c, c, R.axle * k, to + 0.002, from, true);
        ctx.closePath();
        ctx.fill();
      }
    }

    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const line = (width: number, alpha: number, color: string) => {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(c + cos * handFrom * k, c + sin * handFrom * k);
      ctx.lineTo(c + cos * handTo * k, c + sin * handTo * k);
      ctx.stroke();
    };
    line(Math.max(5, 12 * k), 0.22 * strength * trail, EMBER);
    line(Math.max(1.5, 4 * k), strength, EMBER_HOT);
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  /** His longest streak: an arc outside the ring, named along its back. */
  private paintStreak(): void {
    const ctx = this.over;
    if (!ctx || !this.side) return;
    const side = this.side;
    ctx.clearRect(0, 0, side, side);
    if (!this.hasStreak || this.streakDrawn <= 0) return;
    const k = side / 1000;
    const c = side / 2;
    const from = this.streakFrom;
    const whole = this.streakTo - from;
    const to = from + whole * this.streakDrawn;
    const r = R.streak * k;

    const arc = (width: number, alpha: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      let solidFrom = from;
      // It began before January: it comes in out of the dark
      if (this.streakReachesBack) {
        const fade = Math.min(0.34, whole * 0.35);
        const steps = 14;
        ctx.lineCap = 'butt';
        for (let i = 0; i < steps; i++) {
          const a0 = from + fade * i / steps;
          const a1 = Math.min(from + fade * (i + 1) / steps + 0.004, to);
          if (a1 <= a0) break;
          ctx.globalAlpha = alpha * Math.pow((i + 0.5) / steps, 1.5);
          ctx.beginPath();
          ctx.arc(c, c, r, a0, a1);
          ctx.stroke();
        }
        solidFrom = from + fade;
      }
      if (to > solidFrom) {
        ctx.globalAlpha = alpha;
        ctx.lineCap = this.streakReachesBack ? 'butt' : 'round';
        ctx.beginPath();
        ctx.arc(c, c, r, solidFrom, to);
        ctx.stroke();
      }
    };
    arc(Math.max(7, 24 * k), 0.16, EMBER);
    arc(Math.max(4, 13 * k), 0.22, EMBER);
    arc(Math.max(2, 6.5 * k), 1, EMBER_HOT);

    // the head of it, white-hot while it draws and an ember once it's on
    ctx.globalAlpha = 1;
    ctx.lineCap = 'butt';
    ctx.fillStyle = this.streakDrawn < 1 ? '#fff' : EMBER_HOT;
    ctx.beginPath();
    ctx.arc(
        c + Math.cos(to) * r, c + Math.sin(to) * r, Math.max(2, 6.5 * k), 0,
        TAU);
    ctx.fill();

    if (this.streakLabelAlpha <= 0) return;

    // Its name, set round the outside and kept the right way up
    const size = Math.max(10, LABEL_SIZE * k);
    const spacing = size * 0.13;
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = EMBER_HOT;
    ctx.globalAlpha = this.streakLabelAlpha;
    const chars = this.streakText.split('');
    const widths = chars.map(ch => ctx.measureText(ch).width);
    const length =
        widths.reduce((sum, w) => sum + w, 0) + spacing * (chars.length - 1);
    const middle = from + whole / 2;
    const below = Math.sin(middle) > 0;
    // clockwise over the top; anticlockwise underneath, so it isn't upside down
    const turn = below ? -1 : 1;
    const radius = (below ? R.labelOuter : R.labelInner) * k;
    let at = middle - turn * length / 2 / radius;
    for (let i = 0; i < chars.length; i++) {
      const a = at + turn * widths[i] / 2 / radius;
      ctx.save();
      ctx.translate(c + Math.cos(a) * radius, c + Math.sin(a) * radius);
      ctx.rotate(a + turn * Math.PI / 2);
      ctx.fillText(chars[i], 0, 0);
      ctx.restore();
      at += turn * (widths[i] + spacing) / radius;
    }
    ctx.globalAlpha = 1;
  }
}

/** The most |cos| gets between two angles: 1 when they straddle a side. */
function widestCos(from: number, to: number): number {
  if (Math.floor(from / Math.PI) !== Math.floor(to / Math.PI)) return 1;
  return Math.max(Math.abs(Math.cos(from)), Math.abs(Math.cos(to)));
}

/** "Jan 2024" from '2024-01-05'. */
function monthAndYear(date: string): string {
  return `${formatDate(date).split(' ')[0]} ${date.slice(0, 4)}`;
}
