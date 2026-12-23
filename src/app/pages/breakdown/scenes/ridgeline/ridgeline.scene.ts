import {AfterViewInit, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {ease, fitCanvas, plural, tween} from '../motion';
import {BreakdownScene} from '../scene';

import {ridgeProfile, SAMPLES_PER_MONTH, seeded, smoothed} from './ridge-profile';

interface MonthMark {
  initial: string;
  best: boolean;
  flat: boolean;
  future: boolean;
}

interface DayBar {
  label: string;
  /** "Monday: 20 posts", for a screen reader. */
  spoken: string;
  posts: number;
  best: boolean;
  /** How much of its column it ends up filling, 0 to 1. */
  fill: number;
  /** Where it jumps to on the way there. */
  jumps: [number, number, number, number];
}

/**
 * A month this busy fills the sky. A man whose best month is below it gets
 * hills to match: one post is a little hill, not a mountain.
 */
const FULL_HEIGHT_POSTS = 5;
/** The tallest a bar gets, leaving room above it to overshoot into. */
const BAR_CEILING = 0.86;
/** Room kept above the summit for the flag and its label, in px. */
const FLAG_ROOM = 94;

/** Lands a touch high, then settles: ground heaving up. */
const heave = (t: number) =>
    1 + 1.9 * Math.pow(t - 1, 3) + 0.9 * Math.pow(t - 1, 2);

/**
 * Your rhythm: his twelve months as a ridgeline of the foothills before
 * dawn, a shovel flag planted on the best of them, and his week as seven
 * bars standing in the same ground.
 */
@Component({
  selector: 'app-bb-ridgeline',
  templateUrl: './ridgeline.scene.html',
  styleUrls: ['./ridgeline.scene.scss'],
})
export class RidgelineScene extends BreakdownScene implements OnInit,
                                                              AfterViewInit {
  @ViewChild('range', {static: true}) private range!: ElementRef<HTMLElement>;
  @ViewChild('canvas', {static: true})
  private canvas!: ElementRef<HTMLCanvasElement>;
  @ViewChild('head', {static: true}) private head!: ElementRef<HTMLElement>;
  @ViewChild('summit', {static: true}) private summit!: ElementRef<HTMLElement>;
  @ViewChild('glow', {static: true}) private glow!: ElementRef<HTMLElement>;
  @ViewChild('flag', {static: true}) private flag!: ElementRef<HTMLElement>;
  @ViewChild('tag', {static: true}) private tag!: ElementRef<HTMLElement>;

  /** One small hill, not a range: say so, kindly. */
  sparse = false;
  bestMonth = '';
  bestMonthPosts = '';
  lede = '';
  ridgeLabel = '';
  months: MonthMark[] = [];

  weekBefore = '';
  weekDay = '';
  weekAfter = '';
  weekSub = '';
  bars: DayBar[] = [];

  /** His hills, and two ranges behind them: heights 0 to 1, left to right. */
  private near: number[] = [];
  private far: number[] = [];
  private farther: number[] = [];
  /** Low foothills in front of his, for depth: never as high as his. */
  private front: number[] = [];
  /** Where on {@link near} the flag goes. */
  private summitAt = 0;
  /** The first month that hasn't happened, as a share of the width; or 1. */
  private mistFrom = 1;

  private ctx: CanvasRenderingContext2D|null = null;
  private width = 0;
  private ground = 0;
  private peak = 0;
  private progress = 0;

  constructor(private readonly host: ElementRef<HTMLElement>) {
    super();
  }

  ngOnInit(): void {
    this.readMonths();
    this.readWeek();
  }

  ngAfterViewInit(): void {
    this.layout();
    this.draw(0);
    this.cleanup(tween(2100, progress => {
      this.progress = progress;
      this.draw(progress);
    }, {delay: 150, ease: ease.linear}));

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        this.layout();
        this.draw(this.progress);
      });
      observer.observe(this.range.nativeElement);
      // these two change size when the display face arrives
      observer.observe(this.head.nativeElement);
      observer.observe(this.tag.nativeElement);
      this.cleanup(() => observer.disconnect());
    }
  }

  private readMonths(): void {
    const {months, totals, pax, isFirstYear, year} = this.data;
    const top = Math.max(...months.map(m => m.posts));
    const best = months.find(m => m.best) ?? months.find(m => m.posts === top) ??
        months[0];
    const scale = Math.max(top, FULL_HEIGHT_POSTS);
    const heights = months.map(m => m.future ? 0 : m.posts / scale);

    this.near = ridgeProfile(heights, seeded(pax.name, 1), {
      shift: 0,
      notch: 0.1,
      crag: 0.13,
      grain: 2.4,
      ground: 0.045,
      summit: best.index,
    });
    // The ranges behind are scenery: kept below his own summit, so that a
    // man with one small hill still has the highest ground in the picture.
    const summit = top / scale;
    this.far = ridgeProfile(
        smoothed(heights).map(h => h * 0.84), seeded(pax.name, 2), {
          shift: 0.55,
          notch: 0.12,
          crag: 0.16,
          grain: 1.5,
          ground: Math.min(0.11, summit * 0.4),
        });
    this.farther = ridgeProfile(
        smoothed(heights, 2).map(h => h * 0.66), seeded(pax.name, 5), {
          shift: -0.7,
          notch: 0.1,
          crag: 0.2,
          grain: 1.1,
          ground: Math.min(0.17, summit * 0.55),
        });
    this.front = ridgeProfile(
                         smoothed(heights, 2).map(h => h * 0.46),
                         seeded(pax.name, 6),
                         {shift: 0.3, notch: 0, crag: 0.55, grain: 0.85, ground: 0.02})
                     .map((h, i) => Math.min(h, this.near[i] * 0.72));

    // the flag goes on the highest point over his best month
    const from = best.index * SAMPLES_PER_MONTH;
    this.summitAt = from;
    for (let i = from; i <= from + SAMPLES_PER_MONTH; i++) {
      if (this.near[i] > this.near[this.summitAt]) this.summitAt = i;
    }
    const firstFuture = months.findIndex(m => m.future);
    this.mistFrom = firstFuture < 0 ? 1 : firstFuture / months.length;

    this.months = months.map(m => ({
      initial: m.label.charAt(0),
      best: m === best,
      flat: m.posts === 0 && !m.future,
      future: m.future,
    }));
    this.bestMonth = best.name;
    this.bestMonthPosts = plural(best.posts, 'post');

    // A rookie's year starts at his first post: the months before it
    // aren't flat ground, they're before the trailhead.
    const firstActive = months.findIndex(m => m.posts > 0);
    const counted = months.filter(
        m => !m.future && (!isFirstYear || m.index >= firstActive));
    const climbing = counted.filter(m => m.posts > 0).length;
    const flat = counted.length - climbing;
    this.sparse = climbing <= 1 || totals.posts <= 3;
    if (this.sparse) {
      this.lede = 'More ground to cover.';
    } else if (flat === 0) {
      this.lede = isFirstYear && firstActive > 0 ?
          'Not one flat month since you showed up.' :
          'Not one flat month all year.';
    } else {
      this.lede = `${plural(climbing, 'month')} of climbing, ${flat} on the flat.`;
    }

    this.ridgeLabel = `Your posts by month in ${year}, drawn as a ridgeline: ` +
        months.filter(m => !m.future)
            .map(m => `${m.name} ${m.posts}`)
            .join(', ') +
        '.';
  }

  private readWeek(): void {
    const {weekdays, totals, pax} = this.data;
    const top = Math.max(...weekdays.map(d => d.posts), 1);
    const best = weekdays.find(d => d.best) ??
        weekdays.find(d => d.posts === top) ?? weekdays[0];
    const tied = weekdays.filter(d => d !== best && d.posts === best.posts);

    this.weekDay = best.name;
    if (totals.posts === 1) {
      this.weekBefore = 'A ';
      this.weekAfter = ' man, so far';
      this.weekSub = `Your one post landed on a ${best.name}.`;
    } else if (tied.length) {
      this.weekAfter = ', in a dead heat';
      const others = tied.length > 3 ?
          `${tied.length} other days` :
          tied.map(d => d.label).join(', ').replace(/, ([^,]+)$/, ' and $1');
      this.weekSub = `Tied with ${others}, ${best.share}% each.`;
    } else {
      this.weekBefore = 'You\'re a ';
      this.weekAfter = ' man';
      this.weekSub = `${best.share}% of your posts`;
    }

    const random = seeded(pax.name, 3);
    const jump = () => 0.14 + random() * 0.78;
    this.bars = weekdays.map(d => ({
      label: d.label,
      spoken: `${d.name}: ${plural(d.posts, 'post')}`,
      posts: d.posts,
      best: d === best,
      fill: d.posts / top * BAR_CEILING,
      jumps: [jump(), jump(), jump(), jump()],
    }));
  }

  /** Measure the stage, and put the flag and the light where the summit is. */
  private layout(): void {
    const canvas = this.canvas.nativeElement;
    this.ctx = fitCanvas(canvas).ctx;
    // The scene is scaled a little as it comes in, and fitCanvas measures
    // it scaled: draw in layout pixels, which is what the flag is placed in.
    const width = canvas.offsetWidth || 1;
    const height = canvas.offsetHeight || 1;
    this.ctx.setTransform(
        canvas.width / width, 0, 0, canvas.height / height, 0, 0);

    const head = this.head.nativeElement;
    const clear = head.offsetTop + head.offsetHeight;
    this.width = width;
    this.ground = height;
    this.peak = Math.max(56, Math.min(height - clear - FLAG_ROOM, height * 0.7));

    const x = this.summitAt / (this.near.length - 1) * width;
    const y = height - this.peak * this.near[this.summitAt];
    const place = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    this.summit.nativeElement.style.transform = place;
    this.glow.nativeElement.style.left = `${x.toFixed(1)}px`;
    this.glow.nativeElement.style.top = `${y.toFixed(1)}px`;
    // the cloth flies right, unless that would take it off the edge
    this.flag.nativeElement.classList.toggle('flag--left', x > width - 40);
    const tag = this.tag.nativeElement;
    const tagWidth = tag.offsetWidth;
    const tagLeft =
        Math.max(12, Math.min(x - tagWidth / 2, width - 12 - tagWidth));
    tag.style.left = `${(tagLeft - x).toFixed(1)}px`;
    this.host.nativeElement.style.setProperty(
        '--rl-summit', `${(x / width * 100).toFixed(1)}%`);
  }

  /**
   * Draw both ranges with the rise `t` of the way through (0 to 1): the
   * ground heaves up from the left, the far range a step ahead of the near.
   */
  private draw(t: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const {width, ground, peak} = this;
    const farther = this.risen(this.farther, t, 0, 0.42, ease.outCubic);
    const far = this.risen(this.far, t, 0.02, 0.38, ease.outCubic);
    const near = this.risen(this.near, t, 0.06, 0.34, heave);
    const front = this.risen(this.front, t, 0.1, 0.34, ease.outCubic);
    ctx.clearRect(0, 0, width, ground);
    ctx.lineJoin = 'round';

    // Two ranges behind, each fainter than the one in front of it
    this.fill(ctx, farther, 'rgba(34, 32, 64, 0.9)', 'rgba(52, 32, 52, 0.9)');
    this.fill(ctx, far, 'rgba(44, 34, 66, 0.97)', 'rgba(46, 26, 40, 0.97)');
    this.trace(ctx, far);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(246, 242, 234, 0.1)';
    ctx.stroke();

    // Dawn haze lying between the two
    const haze = ctx.createLinearGradient(0, ground - peak * 0.5, 0, ground);
    haze.addColorStop(0, 'rgba(255, 122, 61, 0)');
    haze.addColorStop(1, `rgba(255, 122, 61, ${(0.22 * t).toFixed(3)})`);
    ctx.fillStyle = haze;
    ctx.fillRect(0, ground - peak * 0.5, width, peak * 0.5);

    // His months
    this.fill(ctx, near, '#1c1626', '#0d0b12');

    // First light catching the ridge, brightest at the summit
    const at = this.summitAt / (this.near.length - 1);
    const rim = ctx.createLinearGradient(0, 0, width, 0);
    const dim = 'rgba(255, 179, 71, 0.2)';
    rim.addColorStop(0, dim);
    rim.addColorStop(Math.max(0, at - 0.34), dim);
    rim.addColorStop(at, 'rgba(255, 210, 140, 1)');
    rim.addColorStop(Math.min(1, at + 0.34), dim);
    rim.addColorStop(1, dim);
    this.trace(ctx, near);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = rim;
    ctx.stroke();

    // Mist pooled at the foot of his range, behind the last low hills
    ctx.save();
    this.trace(ctx, near);
    ctx.lineTo(width, ground);
    ctx.lineTo(0, ground);
    ctx.closePath();
    ctx.clip();
    const mistTop = ground - peak * 0.62;
    const pool = ctx.createLinearGradient(0, mistTop, 0, ground);
    pool.addColorStop(0, 'rgba(255, 122, 61, 0)');
    pool.addColorStop(0.7, `rgba(226, 104, 70, ${(0.13 * t).toFixed(3)})`);
    pool.addColorStop(1, `rgba(255, 140, 80, ${(0.2 * t).toFixed(3)})`);
    ctx.fillStyle = pool;
    ctx.fillRect(0, mistTop, width, ground - mistTop);
    ctx.restore();

    // The foothills at his feet, running down into the ground
    this.fill(ctx, front, '#0c0a11', '#07090d');
    this.trace(ctx, front);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 150, 92, 0.1)';
    ctx.stroke();

    // The months that haven't happened: lost in mist, the trail dotted in
    if (this.mistFrom < 1) {
      const from = (this.mistFrom - 0.02) * width;
      const mist = ctx.createLinearGradient(from, 0, from + width * 0.14, 0);
      mist.addColorStop(0, 'rgba(0, 0, 0, 0)');
      mist.addColorStop(1, 'rgba(0, 0, 0, 0.88)');
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = mist;
      ctx.fillRect(from, 0, width - from, ground);
      ctx.globalCompositeOperation = 'source-over';
      this.trace(ctx, near, Math.round(this.mistFrom * (near.length - 1)));
      ctx.setLineDash([2, 6]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(246, 242, 234, 0.4)';
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  /**
   * How high each point of a range stands `t` of the way through the rise,
   * as a y on the canvas.
   * @param lead How far into the rise this range starts moving
   * @param span How long any one point takes to come up
   */
  private risen(
      profile: number[], t: number, lead: number, span: number,
      easing: (t: number) => number): number[] {
    const last = profile.length - 1;
    const sweep = 1 - lead - span;
    return profile.map((height, i) => {
      const local =
          Math.min(Math.max((t - lead - i / last * sweep) / span, 0), 1);
      return this.ground - this.peak * height * easing(local);
    });
  }

  /** Paint a range as a solid shape, down to the ground. */
  private fill(
      ctx: CanvasRenderingContext2D, ys: number[], top: string,
      bottom: string): void {
    this.trace(ctx, ys);
    ctx.lineTo(this.width, this.ground);
    ctx.lineTo(0, this.ground);
    ctx.closePath();
    const paint =
        ctx.createLinearGradient(0, this.ground - this.peak, 0, this.ground);
    paint.addColorStop(0, top);
    paint.addColorStop(1, bottom);
    ctx.fillStyle = paint;
    ctx.fill();
  }

  /** Start a path along the top of a range. */
  private trace(ctx: CanvasRenderingContext2D, ys: number[], from = 0): void {
    const step = this.width / (ys.length - 1);
    ctx.beginPath();
    ctx.moveTo(from * step, ys[from]);
    for (let i = from + 1; i < ys.length; i++) ctx.lineTo(i * step, ys[i]);
  }
}
