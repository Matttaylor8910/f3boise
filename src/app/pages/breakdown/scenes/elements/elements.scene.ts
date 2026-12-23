import {AfterViewInit, Component, ElementRef, HostBinding, OnInit, ViewChild} from '@angular/core';

import {BreakdownWeatherPost} from '../../data/breakdown-data';
import {ease, fitCanvas, formatDate, loop, reducedMotion, tween} from '../motion';
import {BreakdownScene} from '../scene';

import {Air, buildFrost, FrostSeg, heroColor, makeAir, Sky, stepAir, stripeColor, strokeFrost} from './elements.draw';

/** One small number under the year. */
interface Fact {
  icon: string;
  value: string;
  label: string;
  sub: string;
  tone: 'ice'|'ember';
}

/** A flag on the year's stripes: where the day is, and where its label sits. */
interface Pin {
  day: number;
  /** Both in percent of the width. */
  at: number;
  label: number;
  text: string;
}

interface Surface {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
}

/** Room above the stripes for the flags, in px. Matches the stylesheet. */
const PIN_ROW = 30;
/** How many days behind the sweep a posted day takes to stand up. */
const RISE_DAYS = 14;

/**
 * The Elements: the coldest morning he posted, as a thermometer that drops
 * and freezes over, above the whole year drawn as one stripe per day by its
 * low, with the days he showed up standing tall.
 */
@Component({
  selector: 'app-bb-elements',
  templateUrl: './elements.scene.html',
  styleUrls: ['./elements.scene.scss'],
})
export class ElementsScene extends BreakdownScene implements OnInit,
                                                            AfterViewInit {
  @ViewChild('frost') private frostRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('air') private airRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('stripes') private stripesRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('temp') private tempRef?: ElementRef<HTMLElement>;
  @ViewChild('num') private numRef?: ElementRef<HTMLElement>;
  @ViewChild('mercury') private mercuryRef?: ElementRef<HTMLElement>;
  @ViewChild('bulb') private bulbRef?: ElementRef<HTMLElement>;

  /**
   * How cold his coldest was: frozen (at or below freezing) frosts the
   * whole stage, chilly gets a touch of it, mild gets none.
   */
  @HostBinding('attr.data-mood') mood: 'frozen'|'chilly'|'mild' = 'chilly';

  coldest: BreakdownWeatherPost|null = null;
  /** Where the thermometer starts, and where it lands. */
  startF = 60;
  endF = 60;
  when = '';
  facts: Fact[] = [];
  coldPin: Pin|null = null;
  warmPin: Pin|null = null;
  months: Array<{label: string, days: number}> = [];
  /** Where 32°F sits up the thermometer, in percent. */
  freezeAt = 50;
  showFreeze = false;
  closer: {lead: string, temp: string, tail: string, punch: string}|null = null;
  stripesLabel = '';
  postedDays = 0;

  private colors: string[] = [];
  private scaleLo = 0;
  private scaleHi = 70;
  private sky: Sky = 'snow';
  private frostSegs: FrostSeg[] = [];
  private frostDrawn = 0;
  private frostStarted = false;
  private landed = false;
  private sweep = 0;
  private marks = 0;
  private airState: Air|null = null;
  private frostSurface: Surface|null = null;
  private airSurface: Surface|null = null;
  private stripeSurface: Surface|null = null;

  constructor(private readonly host: ElementRef<HTMLElement>) {
    super();
  }

  ngOnInit(): void {
    const data = this.data;
    const weather = data.weather;
    if (!weather) return;

    const cold = this.coldest = weather.coldest;
    const warm = weather.warmest;
    this.postedDays = data.totals.activeDays;
    this.colors = weather.lows.map(low => low == null ? '' : stripeColor(low));
    this.months = data.months.map(
        m => ({
          label: m.label.charAt(0),
          days: new Date(Date.UTC(data.year, m.index + 1, 0)).getUTCDate(),
        }));
    this.stripesLabel = `Every day of ${data.year} as a stripe coloured by ` +
        `its low temperature, with the ${this.postedDays} ` +
        `${this.postedDays === 1 ? 'day' : 'days'} you posted standing tall.`;

    if (cold) {
      this.endF = cold.lowF;
      this.startF = Math.max(60, cold.lowF + 24);
      this.mood =
          cold.lowF <= 32 ? 'frozen' : cold.lowF <= 45 ? 'chilly' : 'mild';
      this.when = formatDate(cold.date, 'weekday');
      this.scaleLo = Math.min(0, cold.lowF - 12);
      this.scaleHi = this.startF + 6;
      this.freezeAt = this.fraction(32) * 100;
      this.showFreeze = this.freezeAt > 12 && this.freezeAt < 88;
    }
    // snow for a man who posted in the cold, rain for one who only got
    // wet, and nothing falling on a man who only saw summer
    if (this.mood !== 'frozen' && weather.wet > weather.freezing) {
      this.sky = 'rain';
    } else if (this.mood === 'mild') {
      this.sky = 'clear';
    }

    // Flags on the stripes: his coldest and warmest. One morning can be both.
    const sameMorning = !!cold && !!warm && cold.dayOfYear === warm.dayOfYear;
    const pct = (day: number) => (day + 0.5) / data.daysInYear * 100;
    const half = 8;
    const keep = (v: number) => Math.min(Math.max(v, half + 2), 98 - half);
    if (cold) {
      this.coldPin = {
        day: cold.dayOfYear,
        at: pct(cold.dayOfYear),
        label: keep(pct(cold.dayOfYear)),
        text: `${cold.lowF}°`,
      };
    }
    if (warm && !sameMorning) {
      this.warmPin = {
        day: warm.dayOfYear,
        at: pct(warm.dayOfYear),
        label: keep(pct(warm.dayOfYear)),
        text: `${warm.lowF}°`,
      };
    }
    if (this.coldPin && this.warmPin &&
        Math.abs(this.coldPin.label - this.warmPin.label) < half * 2 + 1) {
      // too close to sit side by side over their own days: part them
      const mid = Math.min(
          Math.max((this.coldPin.at + this.warmPin.at) / 2, half * 2 + 3),
          97 - half * 2);
      const side = this.coldPin.at <= this.warmPin.at ? -1 : 1;
      this.coldPin.label = mid + side * (half + 0.5);
      this.warmPin.label = mid - side * (half + 0.5);
    }

    // The few numbers under the year. Nothing that is zero.
    const facts: Fact[] = [];
    const sharper = weather.freezing - weather.bitter;
    if (weather.freezing > 0 && (sharper > 0 || weather.bitter === 0)) {
      facts.push({
        icon: 'thermometer-outline',
        value: String(weather.freezing),
        label: 'Freezing',
        sub: '32° or below',
        tone: 'ice',
      });
    }
    if (weather.bitter > 0) {
      facts.push({
        icon: 'paw-outline',
        value: String(weather.bitter),
        label: 'Polar Bear',
        sub: 'under 20°',
        tone: 'ice',
      });
    }
    if (weather.snowy > 0) {
      facts.push({
        icon: 'snow-outline',
        value: String(weather.snowy),
        label: weather.snowy === 1 ? 'Snow day' : 'Snow days',
        sub: 'posted anyway',
        tone: 'ice',
      });
    }
    if (weather.wet > weather.snowy) {
      facts.push({
        icon: 'rainy-outline',
        value: String(weather.wet),
        label: weather.wet === 1 ? 'Wet day' : 'Wet days',
        sub: 'rain or snow',
        tone: 'ice',
      });
    }
    if (warm && cold && !sameMorning && warm.lowF > cold.lowF) {
      if (facts.length === 4) facts.pop();
      facts.push({
        icon: 'sunny-outline',
        value: `${warm.lowF}°`,
        label: 'Warmest',
        sub: `low, ${formatDate(warm.date, 'short')}`,
        tone: 'ember',
      });
    }
    this.facts = facts;

    // The coldest morning anyone could have posted, and whether he did.
    const worst = weather.yearColdest;
    if (worst) {
      const there = (data.days[worst.dayOfYear]?.posts ?? 0) > 0;
      const temp = `${worst.lowF}°F`;
      const lead = 'The coldest morning of the year was ';
      if (cold && cold.lowF <= worst.lowF) {
        this.closer = {
          lead: 'Nothing all year got colder than that. ',
          temp: '',
          tail: '',
          punch: 'You were there.',
        };
      } else if (there) {
        this.closer = {lead, temp, tail: '. ', punch: 'You were there.'};
      } else if (data.firstPostEver && data.firstPostEver > worst.date) {
        // it came and went before he had ever posted: nothing to tease
        this.closer = {
          lead,
          temp,
          tail: ', before your first post. ',
          punch: 'The next one\'s yours.',
        };
      } else {
        this.closer =
            {lead, temp, tail: '. ', punch: 'The fartsack won that one.'};
      }
    }
  }

  ngAfterViewInit(): void {
    if (!this.data.weather) return;
    this.measure();

    // The stage can change size under us (a desktop window, a rotation)
    if (typeof ResizeObserver === 'function') {
      let first = true;
      const observer = new ResizeObserver(() => {
        if (first) {
          first = false;
          return;
        }
        this.measure();
      });
      observer.observe(this.host.nativeElement);
      this.cleanup(() => observer.disconnect());
    }

    this.startAir();
    this.startDrop();

    // The year, left to right, once the thermometer has landed
    this.cleanup(tween(1900, progress => {
      this.sweep = progress;
      this.drawStripes();
    }, {
      delay: this.coldest ? 2500 : 500,
      ease: ease.inOutCubic,
      done: () => {
        this.cleanup(tween(600, progress => {
          this.marks = progress;
          this.drawStripes();
        }));
      },
    }));
  }

  trackFact(_: number, fact: Fact): string {
    return fact.label;
  }

  /** How far up the thermometer a temperature sits, 0 to 1. */
  private fraction(tempF: number): number {
    const f = (tempF - this.scaleLo) / (this.scaleHi - this.scaleLo);
    return Math.min(Math.max(f, 0.04), 1);
  }

  /** Size the canvases to the stage and repaint whatever has been drawn. */
  private measure(): void {
    this.frostSurface = this.surface(this.frostRef);
    this.airSurface = this.surface(this.airRef);
    this.stripeSurface = this.surface(this.stripesRef);

    const frost = this.frostSurface;
    if (frost && this.mood !== 'mild') {
      this.frostSegs =
          buildFrost(frost.w, frost.h, this.mood === 'frozen' ? 1 : 0.45);
      if (this.frostDrawn > 0) {
        strokeFrost(frost.ctx, this.frostSegs, 0, this.frostDrawn);
      }
    }
    const air = this.airSurface;
    if (air) {
      const shards = this.airState?.shards ?? [];
      this.airState = makeAir(air.w, air.h, this.sky);
      this.airState.shards = shards;
      if (reducedMotion()) stepAir(air.ctx, this.airState, 0, 1);
    }
    this.drawStripes();
  }

  /**
   * A canvas ready to draw on in CSS pixels. The scene is scaled a touch
   * while it fades in, which getBoundingClientRect reports, so the scale
   * is set from the layout size instead.
   */
  private surface(ref?: ElementRef<HTMLCanvasElement>): Surface|null {
    const canvas = ref?.nativeElement;
    if (!canvas) return null;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return null;
    const {ctx} = fitCanvas(canvas);
    ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    return {ctx, w, h};
  }

  /** Snow (or rain) coming down behind everything, and the ice shards. */
  private startAir(): void {
    if (reducedMotion()) return;
    this.cleanup(loop((dt, elapsed) => {
      const air = this.airSurface;
      if (!air || !this.airState) return;
      stepAir(air.ctx, this.airState, dt, Math.min(elapsed / 2000, 1));
    }));
  }

  /** The thermometer falls from mild to his coldest, and freezes there. */
  private startDrop(): void {
    const cold = this.coldest;
    if (!cold) return;
    const temp = this.tempRef?.nativeElement;
    const num = this.numRef?.nativeElement;
    const mercury = this.mercuryRef?.nativeElement;
    const bulb = this.bulbRef?.nativeElement;
    let shown = NaN;

    this.cleanup(tween(2000, progress => {
      const value = this.startF + (this.endF - this.startF) * progress;
      const colour = heroColor(value);
      const rounded = Math.round(value);
      if (rounded !== shown) {
        shown = rounded;
        if (num) num.textContent = String(rounded);
      }
      if (temp) temp.style.color = colour;
      if (mercury) {
        mercury.style.transform = `scaleY(${this.fraction(value).toFixed(4)})`;
        mercury.style.background = colour;
      }
      if (bulb) {
        bulb.style.background = colour;
        bulb.style.color = colour;
      }
      // frost starts to creep the moment it drops through freezing
      if (this.mood === 'frozen' && value <= 32.5) this.startFrost();
      if (rounded === this.endF) this.land();
    }, {delay: 450, ease: ease.outQuart}));
  }

  /** The number has reached his coldest: the payoff. */
  private land(): void {
    if (this.landed) return;
    this.landed = true;
    const host = this.host.nativeElement;
    const temp = this.tempRef?.nativeElement;
    host.classList.add('landed');
    if (this.mood === 'mild') return;

    host.classList.add('frozen');
    this.startFrost();
    if (reducedMotion() || !temp || !this.airState) return;
    // a burst of ice from the middle of the number
    const box = host.getBoundingClientRect();
    const at = temp.getBoundingClientRect();
    const scale = box.width / (host.offsetWidth || box.width);
    const cx = (at.left + at.width * 0.45 - box.left) / scale;
    const cy = (at.top + at.height * 0.5 - box.top) / scale;
    const count = this.mood === 'frozen' ? 26 : 12;
    for (let i = 0; i < count; i++) {
      const angle = Math.PI * 2 * (i / count) + Math.random() * 0.4;
      const speed = 90 + Math.random() * 230;
      this.airState.shards.push({
        x: cx + Math.cos(angle) * at.width * 0.25,
        y: cy + Math.sin(angle) * at.height * 0.3,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 40,
        life: 0,
        ttl: 650 + Math.random() * 550,
        size: 3 + Math.random() * 6,
      });
    }
  }

  private startFrost(): void {
    if (this.frostStarted || this.mood === 'mild') return;
    this.frostStarted = true;
    this.cleanup(tween(2600, progress => {
      const frost = this.frostSurface;
      if (frost) {
        strokeFrost(frost.ctx, this.frostSegs, this.frostDrawn, progress);
      }
      this.frostDrawn = progress;
    }, {ease: ease.outCubic}));
  }

  /**
   * The year: a stripe for every day, coloured by its low. A day he posted
   * stands to the full height with a bright cap; the rest sit low and dim.
   */
  private drawStripes(): void {
    const surface = this.stripeSurface;
    const weather = this.data.weather;
    if (!surface || !weather) return;
    const {ctx, w, h} = surface;
    const days = this.data.days;
    const count = this.data.daysInYear;
    const dw = w / count;
    const bandH = h - PIN_ROW;
    const lowH = bandH * 0.46;
    const tallH = bandH - 5;
    const head = this.sweep * (count + RISE_DAYS);
    const sparse = this.postedDays <= 30;
    ctx.clearRect(0, 0, w, h);
    if (this.sweep <= 0) return;

    const heightOf = (d: number): number => {
      const rise = Math.min(Math.max((head - d) / RISE_DAYS, 0), 1);
      return lowH + (tallH - lowH) * ease.outBack(rise);
    };

    const last = Math.min(count - 1, Math.floor(head));
    for (let d = 0; d <= last; d++) {
      const day = days[d];
      const colour = this.colors[d];
      const x = d * dw;
      if (!colour || !day || day.future) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.1)';
        ctx.fillRect(x, h - 2, dw + 0.3, 2);
        continue;
      }
      ctx.fillStyle = colour;
      if (day.posts > 0) {
        const hh = heightOf(d);
        ctx.globalAlpha = 1;
        ctx.fillRect(x, h - hh, dw + 0.3, hh);
      } else {
        ctx.globalAlpha = sparse ? 0.55 : 0.42;
        ctx.fillRect(x, h - lowH, dw + 0.3, lowH);
      }
    }

    // the caps: one bright mark on every day he posted
    ctx.globalAlpha = 1;
    for (let d = 0; d <= last; d++) {
      const day = days[d];
      if (!day || day.posts <= 0) continue;
      const rise = Math.min(Math.max((head - d) / RISE_DAYS, 0), 1);
      if (rise <= 0) continue;
      const x = d * dw + dw / 2;
      const top = h - heightOf(d);
      if (sparse) {
        ctx.fillStyle = `rgba(255, 255, 255, ${0.16 * rise})`;
        ctx.beginPath();
        ctx.arc(x, top, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(255, 255, 255, ${rise})`;
        ctx.beginPath();
        ctx.arc(x, top, 2.2, 0, Math.PI * 2);
        ctx.fill();
        // a hairline is hard to find on its own: give it some body
        ctx.fillStyle = this.colors[d] || '#fff';
        ctx.fillRect(x - 1, top, 2, h - top);
      } else {
        ctx.fillStyle = `rgba(255, 255, 255, ${0.92 * rise})`;
        ctx.fillRect(x - dw / 2, top - 2, dw + 0.3, 2);
      }
    }

    // the leading edge of the sweep
    if (this.sweep > 0 && this.sweep < 1 && head < count) {
      const x = head * dw;
      const glow = ctx.createLinearGradient(x - 30, 0, x, 0);
      glow.addColorStop(0, 'rgba(255, 255, 255, 0)');
      glow.addColorStop(1, 'rgba(255, 255, 255, 0.28)');
      ctx.fillStyle = glow;
      ctx.fillRect(x - 30, h - lowH, 30, lowH);
      const line = ctx.createLinearGradient(0, PIN_ROW, 0, h);
      line.addColorStop(0, 'rgba(255, 255, 255, 0)');
      line.addColorStop(0.5, 'rgba(255, 255, 255, 0.9)');
      line.addColorStop(1, 'rgba(255, 255, 255, 0.9)');
      ctx.fillStyle = line;
      ctx.fillRect(x - 0.75, PIN_ROW, 1.5, bandH);
    }

    // the flags' stems, down from each label to its own day
    if (this.marks > 0) {
      this.drawStem(ctx, w, h, this.coldPin, '#7fd0ff', tallH);
      this.drawStem(ctx, w, h, this.warmPin, '#ffb347', tallH);
    }
    ctx.globalAlpha = 1;
  }

  private drawStem(
      ctx: CanvasRenderingContext2D, w: number, h: number, pin: Pin|null,
      colour: string, tallH: number): void {
    if (!pin) return;
    const x = pin.at / 100 * w;
    const labelX = pin.label / 100 * w;
    const top = h - tallH;
    ctx.globalAlpha = this.marks;
    // the day itself, lit
    ctx.fillStyle = colour;
    ctx.shadowColor = colour;
    ctx.shadowBlur = 8;
    ctx.fillRect(x - 1.25, top, 2.5, tallH);
    ctx.shadowBlur = 0;
    // and a line up to its label
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.25;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x, top - 1);
    ctx.lineTo(x, top - 4);
    ctx.lineTo(labelX, PIN_ROW - 9);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(x, top, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }
}
