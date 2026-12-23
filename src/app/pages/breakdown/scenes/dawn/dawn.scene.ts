import {AfterViewInit, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {clockLabel} from '../../data/sun';
import {countUp, ease, fitCanvas, formatDate, loop, plural, reducedMotion} from '../motion';
import {BreakdownScene} from '../scene';

/** When each part of the entrance starts, in ms after the scene appears. */
const CURVE_AT = 250;
const CURVE_MS = 1500;
const POSTS_AT = 1750;
const POSTS_MS = 2000;
const POP_MS = 520;
const SUNS_AT = 3900;
const SUNS_MS = 800;
const FLARE_MS = 900;
/** Once it has all landed: a shooting star, now and then. */
const SHOOT_AT = 6600;
const SHOOT_EVERY = 12000;
const SHOOT_MS = 750;

const MONTH_INITIALS = 'JFMAMJJASOND';
const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five'];

/** One beatdown on the chart. */
interface Mark {
  day: number;
  start: number;
  end: number;
  sunrise: number;
  /** Over before sunrise, the sun came up during it, or started in daylight. */
  kind: 'dark'|'sunup'|'day';
  /** When it lights up, and when its sun flares. */
  litAt: number;
  flareAt: number;
  phase: number;
  speed: number;
  // where it is on the canvas, worked out by layout()
  x: number;
  yStart: number;
  yEnd: number;
  ySun: number;
}

interface Fact {
  icon: 'sun'|'star'|'clock';
  pre: string;
  strong: string;
  post: string;
  delay: number;
}

/** The plot's box inside the scene, in CSS pixels. */
interface Geometry {
  w: number;
  h: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** A small seeded random number generator, so a man's sky stays his. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/** A soft round glow to stamp with drawImage. */
function glowSprite(stops: Array<[number, string]>): HTMLCanvasElement {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient =
      ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return canvas;
}

/** A one pixel wide strip, graded from its bottom (0) to its top (1). */
function stripSprite(
    height: number, stops: Array<[number, string]>): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = Math.max(2, Math.round(height));
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, canvas.height, 0, 0);
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1, canvas.height);
  return canvas;
}

/** "3 hours", "52 minutes", "3 hr 4 min". */
function span(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return plural(rest, 'minute');
  if (!rest) return plural(hours, 'hour');
  return `${hours} hr ${rest} min`;
}

/** "once", "twice", "5 times". */
function times(count: number): string {
  if (count === 1) return 'once';
  if (count === 2) return 'twice';
  return `${count.toLocaleString('en-US')} times`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Before the sun: every beatdown of his year against Boise's sunrise. The
 * chart is a picture of the sky: the days run left to right, the morning
 * runs bottom to top, and the sunrise curve is the horizon between night
 * below and day above. His beatdowns are the stars under it; the few the
 * sun came up during reach across it and get a sun of their own.
 */
@Component({
  selector: 'app-bb-dawn',
  templateUrl: './dawn.scene.html',
  styleUrls: ['./dawn.scene.scss'],
})
export class DawnScene extends BreakdownScene implements OnInit,
                                                         AfterViewInit {
  @ViewChild('day') private dayRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('marks') private marksRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('plot') private plotRef!: ElementRef<HTMLElement>;
  @ViewChild('num') private numRef!: ElementRef<HTMLElement>;

  // What the template shows
  title = '';
  headline = {value: 0, unit: '', caption: ''};
  headlineSpoken = '';
  /** Room for the finished number, so its unit doesn't slide as it counts. */
  headlineDigits = 1;
  chartSpoken = '';
  facts: Fact[] = [];
  tease = '';
  hours: Array<{label: string, top: number}> = [];
  months: Array<{label: string, left: number}> = [];
  changes: Array<{label: string, left: number}> = [];
  dayTag: {left: number, top: number}|null = null;
  gloomTag: {left: number, top: number}|null = null;
  starTag: {label: string, left: number, top: number, flip: boolean}|null =
      null;

  // The chart
  private days = 365;
  private tMin = 285;
  private tMax = 525;
  /** Sunrise by day, with the minute-by-minute steps smoothed out. */
  private curve: number[] = [];
  /** Days the clocks changed on: the first day on the new time. */
  private jumps: number[] = [];
  private marks: Mark[] = [];
  private sunUps: Mark[] = [];
  private geo: Geometry|null = null;
  private geoKey = '';
  private ctx: CanvasRenderingContext2D|null = null;
  private still = false;
  private drawn = false;
  private frameCount = 0;
  /** Shrinks the big stars of a man with a few posts when they crowd. */
  private fewScale = 1;
  /** Shrinks every mark a little when the plot is short (a small phone). */
  private scale = 1;

  private starGlow!: HTMLCanvasElement;
  private sunGlow!: HTMLCanvasElement;
  private beam!: HTMLCanvasElement;
  private goldBeam!: HTMLCanvasElement;

  constructor(private readonly host: ElementRef<HTMLElement>) {
    super();
  }

  ngOnInit(): void {
    this.buildChart();
    this.buildWords();
  }

  ngAfterViewInit(): void {
    this.still = reducedMotion();
    this.starGlow = glowSprite([
      [0, 'rgba(255,255,255,1)'], [0.16, 'rgba(255,255,255,0.95)'],
      [0.3, 'rgba(190,226,255,0.42)'], [0.6, 'rgba(127,208,255,0.1)'],
      [1, 'rgba(127,208,255,0)']
    ]);
    this.sunGlow = glowSprite([
      [0, 'rgba(255,244,214,1)'], [0.14, 'rgba(255,214,130,0.95)'],
      [0.34, 'rgba(255,150,70,0.4)'], [0.65, 'rgba(255,122,61,0.1)'],
      [1, 'rgba(255,122,61,0)']
    ]);
    this.beam = stripSprite(48, [
      [0, 'rgba(214,234,255,0.9)'], [0.35, 'rgba(170,210,255,0.42)'],
      [1, 'rgba(150,196,255,0.06)']
    ]);
    this.goldBeam = stripSprite(48, [
      [0, 'rgba(255,224,150,1)'], [1, 'rgba(255,170,80,0.55)']
    ]);

    this.layout();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => this.layout());
      observer.observe(this.host.nativeElement);
      observer.observe(this.plotRef.nativeElement);
      this.cleanup(() => observer.disconnect());
    }

    this.cleanup(countUp(this.numRef.nativeElement, this.headline.value, 2100, {
      delay: 1500,
      ease: ease.outCubic,
      format: n => String(n),
    }));

    if (this.still) {
      this.finishWipe();
      this.paint(1e7);
      return;
    }
    this.cleanup(loop((_dt, elapsed) => this.paint(elapsed)));
  }

  // -------------------------------------------------------------------
  // Working it out
  // -------------------------------------------------------------------

  private buildChart(): void {
    const dawn = this.data.dawn;
    const posts = this.data.posts;
    const days = this.days = this.data.daysInYear || dawn.sunrise.length || 365;

    let firstStart = Infinity;
    let lastEnd = -Infinity;
    for (const post of posts) {
      firstStart = Math.min(firstStart, post.startMinutes);
      lastEnd = Math.max(lastEnd, post.startMinutes + post.durationMinutes);
    }
    if (!posts.length) {
      firstStart = 315;
      lastEnd = 360;
    }
    // From a little before his earliest start to a little after the latest
    // sunrise, on quarter hours; a stray evening beatdown doesn't get to
    // squash the morning flat.
    const low = Math.min(firstStart, dawn.earliestSunrise - 45) - 16;
    const high = Math.max(dawn.latestSunrise, Math.min(lastEnd, 570)) + 20;
    const tMin = this.tMin = Math.max(240, Math.floor(low / 15) * 15);
    const tMax = this.tMax = Math.min(600, Math.ceil(high / 15) * 15);
    const range = tMax - tMin;
    const top = (minutes: number) => (tMax - minutes) / range * 100;
    const left = (day: number) => (day + 0.5) / days * 100;

    // The sunrise curve, a piece for each stretch between clock changes
    const raw: number[] = [];
    for (let d = 0; d < days; d++) {
      raw.push(dawn.sunrise[Math.min(d, dawn.sunrise.length - 1)] ?? 420);
    }
    const jumps: number[] = [];
    for (let d = 1; d < days; d++) {
      if (Math.abs(raw[d] - raw[d - 1]) > 20) jumps.push(d);
    }
    const curve: number[] = [];
    const edges = [0, ...jumps, days];
    for (let s = 0; s < edges.length - 1; s++) {
      const from = edges[s];
      const to = edges[s + 1];
      for (let d = from; d < to; d++) {
        let sum = 0;
        let count = 0;
        for (let k = Math.max(from, d - 4); k <= Math.min(to - 1, d + 4); k++) {
          sum += raw[k];
          count++;
        }
        curve.push(sum / count);
      }
    }
    this.curve = curve;
    this.jumps = jumps;

    // His beatdowns
    const random = seeded(hash(this.data.pax.name + this.data.year));
    const marks: Mark[] = posts.map(post => {
      const start = post.startMinutes;
      const end = start + post.durationMinutes;
      const sunrise = post.sunriseMinutes;
      const kind: Mark['kind'] =
          start >= sunrise ? 'day' : end > sunrise ? 'sunup' : 'dark';
      return {
        day: post.dayOfYear,
        start: Math.min(Math.max(start, tMin + 4), tMax - 4),
        end: Math.min(Math.max(end, tMin + 4), tMax - 2),
        sunrise,
        kind,
        litAt: POSTS_AT + post.dayOfYear / days * POSTS_MS,
        flareAt: 0,
        phase: random() * Math.PI * 2,
        speed: 0.0011 + random() * 0.0016,
        x: 0,
        yStart: 0,
        yEnd: 0,
        ySun: 0,
      };
    });
    this.marks = marks;
    const sunUps = this.sunUps = marks.filter(mark => mark.kind === 'sunup');
    sunUps.forEach((mark, i) => {
      mark.flareAt = SUNS_AT + (sunUps.length > 1 ? i / (sunUps.length - 1) : 0) * SUNS_MS;
    });

    // The quiet axes
    for (let hour = Math.ceil((tMin + 10) / 60); hour * 60 <= tMax - 15; hour++) {
      const h = hour % 12 === 0 ? 12 : hour % 12;
      this.hours.push({label: `${h} ${hour < 12 ? 'AM' : 'PM'}`, top: top(hour * 60)});
    }
    let day = 0;
    for (let m = 0; m < 12; m++) {
      const length = new Date(Date.UTC(this.data.year, m + 1, 0)).getUTCDate();
      this.months.push({label: MONTH_INITIALS[m], left: (day + length / 2) / days * 100});
      day += length;
    }
    this.changes = jumps.map(d => ({
      label: raw[d] > raw[d - 1] ? 'spring forward' : 'fall back',
      left: d / days * 100,
    }));

    // Name the two halves of the sky: the daylight over midsummer, where
    // the horizon dips lowest, and the dark under the January mornings
    let summer = 0;
    for (let d = 1; d < days; d++) {
      if (curve[d] < curve[summer]) summer = d;
    }
    if (tMax - curve[summer] > 60) {
      this.dayTag = {left: left(summer), top: top(tMax - (tMax - curve[summer]) * 0.3)};
    }
    const winter = Math.round(days * 0.07);
    const floor = Math.max(lastEnd, 420);
    if (curve[winter] - floor > 40) {
      this.gloomTag = {left: left(winter), top: top((curve[winter] + floor) / 2 - 4)};
    }

    // A man with one post gets his star named
    if (posts.length === 1) {
      const only = posts[0];
      const x = left(only.dayOfYear);
      this.starTag = {
        label: `${formatDate(only.date)} \u00b7 ${clockLabel(only.startMinutes)}`,
        left: x,
        top: top(marks[0].start),
        flip: x > 62,
      };
    }
  }

  private buildWords(): void {
    const dawn = this.data.dawn;
    const posts = this.data.posts;
    const n = posts.length;

    this.title = n === 1 ? 'One light in the gloom' :
        n <= 5 ? `${NUMBER_WORDS[n]} lights in the gloom` :
                 'You vs. the sunrise';

    const dark = Math.round(dawn.darkMinutes);
    if (dark <= 0) {
      this.headline = {
        value: n,
        unit: n === 1 ? 'beatdown' : 'beatdowns',
        caption: 'and the sun beat you to every one',
      };
    } else if (dark >= 300) {
      this.headline = {
        value: Math.round(dark / 60),
        unit: 'hours',
        caption: 'of beatdown before the sun was even up',
      };
    } else {
      this.headline = {
        value: dark,
        unit: dark === 1 ? 'minute' : 'minutes',
        caption: 'of beatdown before the sun was even up',
      };
    }
    this.headlineDigits = String(this.headline.value).length;
    this.headlineSpoken =
        `${this.headline.value.toLocaleString('en-US')} ${this.headline.unit} ${this.headline.caption}.`;

    const facts: Fact[] = [];
    if (n === 1) {
      const only = posts[0];
      const mark = this.marks[0];
      facts.push({
        icon: 'star',
        pre: '',
        strong: formatDate(only.date, 'long'),
        post: `, ${clockLabel(only.startMinutes)} at ${only.aoName}.`,
        delay: POSTS_AT + POSTS_MS + 300,
      });
      const off = only.sunriseMinutes - only.startMinutes;
      facts.push(
          mark.kind === 'dark' ?
              {icon: 'sun', pre: 'The sun was still ', strong: span(off), post: ' off. You weren\u2019t.', delay: SUNS_AT + 500} :
              mark.kind === 'sunup' ?
              {icon: 'sun', pre: 'The sun caught you ', strong: 'mid-beatdown', post: '.', delay: SUNS_AT + 500} :
              {icon: 'sun', pre: 'The sun beat you there by ', strong: span(-off), post: '. It happens.', delay: SUNS_AT + 500});
    } else {
      facts.push(
          dawn.sunUps > 0 ?
              {icon: 'sun', pre: 'The sun caught you ', strong: times(dawn.sunUps), post: '.', delay: SUNS_AT} :
              {icon: 'sun', pre: 'The sun ', strong: 'never once', post: ' caught you.', delay: SUNS_AT});
      const done = dawn.finishedInDark;
      if (done > 0) {
        facts.push({
          icon: 'star',
          pre: '',
          strong: done < n ? capitalize(times(done)) :
              n === 2 ? 'Both times' : `All ${n.toLocaleString('en-US')} times`,
          post: ' you were done before sunup.',
          delay: SUNS_AT + 500,
        });
      }
      facts.push({
        icon: 'clock',
        pre: 'Earliest start: ',
        strong: clockLabel(dawn.earliestMinutes),
        post: '.',
        delay: SUNS_AT + 950,
      });
      if (dawn.after > 0) {
        this.tease = `${plural(dawn.after, 'beatdown')} started after sunup. Practically brunch.`;
      }
    }
    this.facts = facts;

    this.chartSpoken = `Chart: ${n === 1 ? 'your beatdown' : `each of your ${n.toLocaleString('en-US')} beatdowns`} ` +
        `of ${this.data.year} against sunrise in Boise, which ran from ` +
        `${clockLabel(dawn.earliestSunrise)} in summer to ${clockLabel(dawn.latestSunrise)} in winter.`;
  }

  // -------------------------------------------------------------------
  // Drawing it
  // -------------------------------------------------------------------

  /** Minutes after midnight to a y on the canvas. */
  private y(minutes: number, geo: Geometry): number {
    return geo.y1 - (minutes - this.tMin) / (this.tMax - this.tMin) * (geo.y1 - geo.y0);
  }

  private x(day: number, geo: Geometry): number {
    return geo.x0 + (day + 0.5) / this.days * (geo.x1 - geo.x0);
  }

  /** Sunrise at an x on the canvas, held flat past either end of the year. */
  private sunriseAt(x: number, geo: Geometry): number {
    const d = (x - geo.x0) / (geo.x1 - geo.x0) * this.days - 0.5;
    const last = this.days - 1;
    if (d <= 0) return this.curve[0];
    if (d >= last) return this.curve[last];
    const i = Math.floor(d);
    const f = d - i;
    const a = this.curve[i];
    const b = this.curve[i + 1];
    if (Math.abs(b - a) > 20) return f < 0.5 ? a : b;
    return a + (b - a) * f;
  }

  /**
   * Measure the plot and (re)draw everything that depends on its size.
   * Offsets rather than bounding boxes: the scene is still scaling in when
   * this first runs.
   */
  private layout(): void {
    const host = this.host.nativeElement;
    const plot = this.plotRef.nativeElement;
    const w = host.offsetWidth;
    const h = host.offsetHeight;
    if (!w || !h || !plot.offsetWidth || !plot.offsetHeight) return;
    let x0 = 0;
    let y0 = 0;
    let el: HTMLElement|null = plot;
    while (el && el !== host) {
      x0 += el.offsetLeft;
      y0 += el.offsetTop;
      el = el.offsetParent as HTMLElement | null;
    }
    const geo: Geometry =
        {w, h, x0, x1: x0 + plot.offsetWidth, y0, y1: y0 + plot.offsetHeight};
    const key = [w, h, geo.x0, geo.x1, geo.y0, geo.y1].join(',');
    if (key === this.geoKey) return;
    this.geoKey = key;
    this.geo = geo;

    for (const mark of this.marks) {
      mark.x = this.x(mark.day, geo);
      mark.yStart = this.y(mark.start, geo);
      mark.yEnd = this.y(mark.end, geo);
      mark.ySun = this.y(mark.sunrise, geo);
    }

    let gap = Infinity;
    for (let i = 1; i < this.marks.length; i++) {
      const apart = Math.abs(this.marks[i].x - this.marks[i - 1].x);
      if (apart > 0.5) gap = Math.min(gap, apart);
    }
    this.fewScale = Math.min(1, Math.max(0.5, gap / 16));
    this.scale = Math.min(1, Math.max(0.6, (geo.y1 - geo.y0) / 230));

    const fitted = fitCanvas(this.marksRef.nativeElement);
    const canvas = this.marksRef.nativeElement;
    fitted.ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    this.ctx = fitted.ctx;

    this.paintDay(geo);
    this.paintStars(geo);
    if (this.still) this.paint(1e7);
  }

  /** The daylight above the horizon and the horizon itself: drawn once. */
  private paintDay(geo: Geometry): void {
    const canvas = this.dayRef.nativeElement;
    const {ctx} = fitCanvas(canvas);
    const W = canvas.width;
    const H = canvas.height;
    const k = W / geo.w;
    const ky = H / geo.h;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Dawn, a column at a time, so that it hugs the horizon all year
    const plotH = (geo.y1 - geo.y0) * ky;
    // the morning sky itself, the same for every day: warm low down where
    // the summer sun comes up, cooling to a pale blue by mid-morning
    const sky = document.createElement('canvas');
    sky.width = 1;
    sky.height = H;
    const skyCtx = sky.getContext('2d')!;
    const skyFrom = this.y(this.data.dawn.earliestSunrise, geo) * ky;
    const skyTo = geo.y0 * ky;
    const skyFill = skyCtx.createLinearGradient(0, skyFrom, 0, skyTo);
    skyFill.addColorStop(0, 'rgba(214,92,52,0.44)');
    skyFill.addColorStop(0.4, 'rgba(170,78,96,0.4)');
    skyFill.addColorStop(0.75, 'rgba(118,96,160,0.38)');
    skyFill.addColorStop(1, 'rgba(98,120,196,0.38)');
    skyCtx.fillStyle = skyFill;
    skyCtx.fillRect(0, 0, 1, H);
    // and the glow that sits on the horizon
    const glowH = Math.round(plotH * 0.36);
    const glow = stripSprite(glowH, [
      [0, 'rgba(255,226,168,0.95)'], [0.07, 'rgba(255,186,88,0.8)'],
      [0.24, 'rgba(255,130,64,0.5)'], [0.55, 'rgba(226,84,38,0.2)'],
      [1, 'rgba(226,84,38,0)']
    ]);
    const hazeH = Math.round(22 * ky);
    // (graded top to bottom: drawn below the horizon)
    const haze = stripSprite(hazeH, [
      [0, 'rgba(255,150,80,0)'], [1, 'rgba(255,170,96,0.3)']
    ]);
    const ys: number[] = [];
    for (let i = 0; i < W; i++) {
      ys.push(this.y(this.sunriseAt((i + 0.5) / k, geo), geo) * ky);
    }
    const breaks = this.jumps.map(d => Math.round((this.x(d, geo) - (geo.x1 - geo.x0) / this.days / 2) * k));
    for (let i = 0; i < W; i++) {
      const yc = ys[i];
      if (yc > 0) ctx.drawImage(sky, 0, 0, 1, yc, i, 0, 1, yc);
      ctx.drawImage(glow, i, yc - glowH, 1, glowH);
      ctx.drawImage(haze, i, yc, 1, hazeH);
    }

    // It fades out above the plot, under the heading
    const fadeFrom = (geo.y0 - 34) * ky;
    const fadeTo = (geo.y0 + 8) * ky;
    const fade = ctx.createLinearGradient(0, fadeFrom, 0, fadeTo);
    fade.addColorStop(0, 'rgba(0,0,0,0)');
    fade.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';

    // The horizon, broken where the clocks change
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const stroke = (width: number, color: string, blur: number) => {
      ctx.lineWidth = width * k;
      ctx.strokeStyle = color;
      ctx.shadowColor = 'rgba(255,170,80,0.9)';
      ctx.shadowBlur = blur * k;
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < W; i++) {
        if (breaks.indexOf(i) >= 0) pen = false;
        if (pen) {
          ctx.lineTo(i + 0.5, ys[i]);
        } else {
          ctx.moveTo(i + 0.5, ys[i]);
          pen = true;
        }
      }
      ctx.stroke();
    };
    stroke(2.4, 'rgba(255,190,110,0.5)', 14);
    stroke(1.4, '#ffe9c4', 6);
    ctx.shadowBlur = 0;

    // The clock changes: the hour the horizon jumps, and a tick up to its name
    ctx.setLineDash([1.5 * k, 3 * k]);
    ctx.lineWidth = 1 * k;
    for (const at of breaks) {
      if (at < 1 || at >= W) continue;
      const a = ys[at - 1];
      const b = ys[at];
      ctx.strokeStyle = 'rgba(255,233,196,0.7)';
      ctx.beginPath();
      ctx.moveTo(at, a);
      ctx.lineTo(at, b);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(246,242,234,0.28)';
      ctx.beginPath();
      ctx.moveTo(at, Math.min(a, b) - 3 * ky);
      ctx.lineTo(at, (geo.y0 - 4) * ky);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  /** Scatter the night's own stars: three sets, twinkling out of step. */
  private paintStars(geo: Geometry): void {
    const layers = this.host.nativeElement.querySelectorAll<HTMLElement>('.stars');
    if (!layers.length) return;
    const random = seeded(hash(this.data.pax.name) ^ 0x51f15e);
    const images: string[][] = [];
    for (let i = 0; i < layers.length; i++) images.push([]);
    const avoid = this.wordBoxes(geo);
    const count = Math.round(geo.w * geo.h / 3000);
    for (let i = 0; i < count; i++) {
      const sx = random() * geo.w;
      const sy = geo.y0 + random() * (geo.h - geo.y0);
      const size = random() < 0.2 ? 1.5 : 1;
      let alpha = 0.28 + random() * 0.5;
      // only where it is night: below the horizon
      if (sy < this.y(this.sunriseAt(sx, geo), geo) + 12) continue;
      // and never behind a word, where a star reads as a stray full stop
      if (avoid.some(box => sx > box[0] && sx < box[2] && sy > box[1] && sy < box[3])) continue;
      // and fainter behind the words
      if (sy > geo.y1 + 20) alpha *= 0.6;
      images[i % layers.length].push(
          `radial-gradient(${size}px ${size}px at ${sx.toFixed(1)}px ${sy.toFixed(1)}px, ` +
          `rgba(255,255,255,${alpha.toFixed(2)}), transparent)`);
    }
    for (let i = 0; i < layers.length; i++) {
      layers[i].style.backgroundImage = images[i].join(',');
    }
  }

  /**
   * Where the scene's words are, as [left, top, right, bottom] boxes. From
   * offsets, which don't move while the words are still animating in.
   */
  private wordBoxes(geo: Geometry): number[][] {
    const host = this.host.nativeElement;
    const boxes: number[][] = [];
    const words = host.querySelectorAll<HTMLElement>(
        '.headline-num, .headline-text, .facts li > span, .tease');
    for (let i = 0; i < words.length; i++) {
      let left = 0;
      let top = 0;
      let el: HTMLElement|null = words[i];
      while (el && el !== host) {
        left += el.offsetLeft;
        top += el.offsetTop;
        el = el.offsetParent as HTMLElement | null;
      }
      // (a fact's icon sits to the left of its words)
      boxes.push([left - 36, top - 6, left + words[i].offsetWidth + 14, top + words[i].offsetHeight + 6]);
    }
    const px = (left: number) => geo.x0 + left / 100 * (geo.x1 - geo.x0);
    const py = (top: number) => geo.y0 + top / 100 * (geo.y1 - geo.y0);
    // the month initials under the plot, and the hours down its side
    boxes.push([0, geo.y1 + 1, geo.w, geo.y1 + 24]);
    for (const hour of this.hours) {
      boxes.push([0, py(hour.top) - 10, geo.x0 + 6, py(hour.top) + 10]);
    }
    if (this.gloomTag) {
      const cx = px(this.gloomTag.left);
      const cy = py(this.gloomTag.top);
      boxes.push([cx - 42, cy - 20, cx + 42, cy + 20]);
    }
    if (this.starTag) {
      const cx = px(this.starTag.left);
      const cy = py(this.starTag.top);
      boxes.push(this.starTag.flip ? [cx - 150, cy - 18, cx, cy + 18] : [cx, cy - 18, cx + 150, cy + 18]);
    }
    return boxes;
  }

  private finishWipe(): void {
    if (this.drawn) return;
    this.drawn = true;
    this.dayRef.nativeElement.classList.add('is-drawn');
  }

  /**
   * One frame of the marks canvas, `t` ms after the scene appeared: the
   * spark that draws the horizon, his beatdowns coming out, and the suns.
   */
  private paint(t: number): void {
    const geo = this.geo;
    const ctx = this.ctx;
    if (!geo || !ctx) return;
    const still = this.still;

    // The horizon draws itself across the year
    let head = -1;
    if (!this.drawn) {
      const p = clamp01((t - CURVE_AT) / CURVE_MS);
      const wipe = ease.inOutCubic(p) * 118;
      this.dayRef.nativeElement.style.setProperty('--wipe', `${wipe.toFixed(2)}%`);
      head = (wipe - 5) / 100 * geo.w;
      if (p >= 1) this.finishWipe();
    }

    // Once everything has landed there is only twinkling left: half the
    // frames are plenty for that
    const settled = t > SUNS_AT + SUNS_MS + FLARE_MS + 200;
    const shoot = still || t < SHOOT_AT ? -1 : ((t - SHOOT_AT) % SHOOT_EVERY) / SHOOT_MS;
    const shooting = shoot >= 0 && shoot < 1;
    if (settled && !still && !shooting && (this.frameCount++ & 1)) return;

    ctx.clearRect(0, 0, geo.w, geo.h);
    const n = this.marks.length;
    const few = n <= 5;
    const dot = (few ? 30 * this.fewScale : n <= 40 ? 19 : n <= 150 ? 14 : 10) * this.scale;
    const beamWidth = few ? 1.6 : n <= 150 ? 1.3 : 1.1;
    const beamAlpha = few ? 0.8 : n <= 150 ? 0.7 : 0.55;

    // The beams: each beatdown from its start up to its end
    for (const mark of this.marks) {
      const lit = still ? 1 : clamp01((t - mark.litAt) / POP_MS);
      if (lit <= 0) continue;
      const height = (mark.yStart - mark.yEnd) * ease.outCubic(lit);
      if (mark.kind === 'day') {
        ctx.globalAlpha = 0.8;
        ctx.drawImage(this.goldBeam, mark.x - beamWidth / 2, mark.yStart - height, beamWidth, height);
        continue;
      }
      ctx.globalAlpha = beamAlpha;
      ctx.drawImage(this.beam, mark.x - beamWidth / 2, mark.yStart - height, beamWidth, height);
      if (mark.kind === 'sunup') {
        const flare = still ? 1 : clamp01((t - mark.flareAt) / FLARE_MS);
        if (flare > 0 && mark.ySun > mark.yEnd) {
          ctx.globalAlpha = flare;
          ctx.drawImage(this.goldBeam, mark.x - 0.9, mark.yEnd, 1.8, mark.ySun - mark.yEnd);
        }
      }
    }

    ctx.globalCompositeOperation = 'lighter';

    // The stars: where each one started, in the dark
    for (const mark of this.marks) {
      const lit = still ? 1 : clamp01((t - mark.litAt) / POP_MS);
      if (lit <= 0) continue;
      const twinkle = still ? 1 : 0.8 + 0.2 * Math.sin(t * mark.speed + mark.phase);
      const size = dot * (1 + (1 - lit) * 1.9);
      ctx.globalAlpha = Math.min(1, lit * 1.6) * twinkle;
      ctx.drawImage(
          mark.kind === 'day' ? this.sunGlow : this.starGlow, mark.x - size / 2,
          mark.yStart - size / 2, size, size);
      if (few) {
        // a lone star gets a glint, and a slow halo to find it by
        const breath = still ? 0.5 : 0.5 + 0.5 * Math.sin(t * 0.0016 + mark.phase);
        const reach = (9 + 5 * breath) * this.fewScale * this.scale * ease.outBack(lit);
        ctx.globalAlpha = (0.5 + 0.3 * breath) * lit;
        ctx.strokeStyle = 'rgba(220,238,255,1)';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(mark.x - reach, mark.yStart);
        ctx.lineTo(mark.x + reach, mark.yStart);
        ctx.moveTo(mark.x, mark.yStart - reach * 1.25);
        ctx.lineTo(mark.x, mark.yStart + reach * 1.25);
        ctx.stroke();
        if (n === 1) {
          const halo = dot * (1.7 + 0.5 * breath);
          ctx.globalAlpha = 0.3 * lit;
          ctx.drawImage(this.starGlow, mark.x - halo, mark.yStart - halo, halo * 2, halo * 2);
        }
      }
    }

    // The suns: where the horizon caught him still at it
    const suns = this.sunUps.length;
    const radius = (suns <= 8 ? 3.1 : suns <= 20 ? 2.6 : 2.2) * this.scale;
    for (const mark of this.sunUps) {
      const flare = still ? 1 : clamp01((t - mark.flareAt) / FLARE_MS);
      if (flare <= 0) continue;
      const grow = ease.outBack(Math.min(1, flare * 1.6));
      const pulse = still ? 1 : 1 + 0.1 * Math.sin(t * 0.0026 + mark.phase);
      const r = radius * grow;
      const glow = radius * 9 * grow * pulse * (1 + (1 - flare) * 1.4);
      ctx.globalAlpha = 1;
      ctx.drawImage(this.sunGlow, mark.x - glow / 2, mark.ySun - glow / 2, glow, glow);
      ctx.fillStyle = '#fff3d6';
      ctx.beginPath();
      ctx.arc(mark.x, mark.ySun, r, 0, Math.PI * 2);
      ctx.fill();
      // rays, turning slowly
      const turn = still ? mark.phase : mark.phase + t * 0.00035;
      ctx.strokeStyle = 'rgba(255,206,120,0.9)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const angle = turn + i * Math.PI / 4;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const from = r + 1.3;
        const to = r + 1.3 + radius * (i % 2 ? 0.7 : 1.05) * grow * pulse;
        ctx.moveTo(mark.x + cos * from, mark.ySun + sin * from);
        ctx.lineTo(mark.x + cos * to, mark.ySun + sin * to);
      }
      ctx.stroke();
      if (flare < 1) {
        ctx.globalAlpha = (1 - flare) * 0.8;
        ctx.strokeStyle = 'rgba(255,214,130,1)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(mark.x, mark.ySun, r + ease.outCubic(flare) * 16, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // A shooting star through the late-winter dark, under the horizon
    if (shooting) {
      const fromX = this.x(this.days * 0.01, geo);
      const toX = this.x(this.days * 0.29, geo);
      const fromY = this.y(this.curve[0] - 58, geo);
      const toY = this.y(this.curve[0] - 118, geo);
      const p = ease.outCubic(shoot);
      const hx = fromX + (toX - fromX) * p;
      const hy = fromY + (toY - fromY) * p;
      const tail = Math.max(0, p - 0.34);
      const tx = fromX + (toX - fromX) * tail;
      const ty = fromY + (toY - fromY) * tail;
      const streak = ctx.createLinearGradient(tx, ty, hx, hy);
      streak.addColorStop(0, 'rgba(200,228,255,0)');
      streak.addColorStop(1, 'rgba(255,255,255,0.95)');
      ctx.globalAlpha = Math.sin(Math.PI * Math.min(1, shoot * 1.05)) * 0.9;
      ctx.strokeStyle = streak;
      ctx.lineWidth = 1.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.drawImage(this.starGlow, hx - 5, hy - 5, 10, 10);
    }

    // The spark at the tip of the horizon while it draws
    if (head > -20 && head < geo.w + 20 && !this.drawn) {
      const p = clamp01((t - CURVE_AT) / CURVE_MS);
      const size = 46;
      const hy = this.y(this.sunriseAt(head, geo), geo);
      ctx.globalAlpha = Math.min(1, p * 8, (1 - p) * 6);
      ctx.drawImage(this.sunGlow, head - size / 2, hy - size / 2, size, size);
    }

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }
}
