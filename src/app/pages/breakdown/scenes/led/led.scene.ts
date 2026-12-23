import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {BreakdownBeatdown, BreakdownQ, BreakdownRank} from '../../data/breakdown-data';
import {countUp, ease, fitCanvas, formatDate, loop, reducedMotion} from '../motion';
import {BreakdownScene} from '../scene';

/** One beatdown he led, as a ticket stub in the set list. */
interface Stub {
  title: string;
  ao: string;
  month: string;
  day: string;
  color: string;
}

interface Medal {
  rank: number;
  tier: 'gold'|'silver'|'bronze';
  /** "in the valley", "at Gem" */
  where: string;
}

interface MonthBar {
  label: string;
  /** Percent of the tallest bar. */
  height: number;
  peak: boolean;
}

/** One little man in the ranks. */
interface Figure {
  /** Where he stands. */
  x: number;
  y: number;
  /** Where he jogs in from. */
  sx: number;
  sy: number;
  /** When he sets off, in ms after the scene appears. */
  at: number;
  color: string;
  /** How far he stands from the man out front. */
  dist: number;
  /** 0 to 1: the light from out front falls off with distance. */
  shade: number;
}

/** When the first man sets off, how long each takes to reach his spot. */
const STREAM_START = 550;
const TRAVEL = 800;
/** How often the count goes out through the ranks, and how long a hop is. */
const WAVE_EVERY = 3800;
const HOP = 420;
/** Row pitch and figure height, in cells. */
const PITCH = 1.3;
const FIGURE_HEIGHT = 1.12;
/** Below this a figure stops reading as a man, so each stands for more. */
const MIN_CELL = 7;
const PER_STEPS = [1, 2, 5, 10, 20, 50, 100];
/** How many ranks wait on a man who hasn't taken the Q this year. */
const WAITING_RANKS = 7;
/** The set list is a taste of a big year, not a nine-minute scroll. */
const MAX_STUBS = 40;
const INK = 'rgb(246, 242, 234)';

/**
 * You Led: the men at his Qs form up in ranks facing him and his shovel
 * flag, one figure for every man at every beatdown he led, with his set
 * list, his biggest crowd and any podiums he made. A man who didn't Q this
 * year sees the same ranks facing an open, lit spot, and a way to take it.
 */
@Component({
  selector: 'app-bb-led',
  templateUrl: './led.scene.html',
  styleUrls: ['./led.scene.scss'],
})
export class LedScene extends BreakdownScene implements OnInit, AfterViewInit {
  @ViewChild('canvas') private canvasRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('front') private frontRef?: ElementRef<HTMLElement>;
  @ViewChild('leader') private leaderRef?: ElementRef<HTMLElement>;
  @ViewChild('count') private countRef?: ElementRef<HTMLElement>;
  @ViewChild('tally') private tallyRef?: ElementRef<HTMLElement>;
  @ViewChild('scale') private scaleRef?: ElementRef<HTMLElement>;
  @ViewChild('setView') private setViewRef?: ElementRef<HTMLElement>;
  @ViewChild('podium') private podiumRef?: ElementRef<HTMLElement>;
  @ViewChild('stamp') private stampRef?: ElementRef<HTMLElement>;
  @ViewChild('confetti') private confettiRef?: ElementRef<HTMLCanvasElement>;

  q!: BreakdownQ;
  /** He took the Q at least once this year. */
  led = false;
  nextYear = 0;

  digits = 1;
  timesWord = 'times';
  tallyDigits = 1;
  /** "About 5 a Q." */
  average = '';

  /** His first Q ever was this year: when, long and short. */
  vqLong = '';
  vqMonth = '';
  vqDay = '';
  vqAfter = '';

  stubs: Stub[] = [];
  /** There are more stubs than fit, so they roll by. */
  marquee = false;
  tickerSeconds = 60;

  showFacts = false;
  biggest: {men: string, what: string}|null = null;
  favorite: {count: string, label: string, color: string}|null = null;
  months: MonthBar[] = [];
  busiest = '';

  medals: Medal[] = [];
  moreMedals = 0;

  // The ranks, on the canvas
  private ctx?: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private figures: Figure[] = [];
  private cell = 20;
  /** Men each figure stands for. */
  private per = 1;
  private focus = {x: 0, y: 0};
  private reach = 1;
  private settleAt = 0;
  private now = 0;
  private waves = false;
  private atRest = false;
  private shownTally = -1;
  private stopLoop?: () => void;
  private gone = false;

  constructor(private readonly changes: ChangeDetectorRef) {
    super();
  }

  ngOnInit(): void {
    const q = this.q = this.data.q;
    this.led = q.count > 0;
    this.nextYear = this.data.year + 1;
    if (!this.led) return;

    this.digits = String(q.count).length;
    this.timesWord = q.count === 1 ? 'time' : 'times';
    this.tallyDigits = q.paxLed.toLocaleString('en-US').length;
    this.average =
        q.count > 1 && q.avgPax > 0 ? `About ${q.avgPax} a Q.` : '';

    if (q.vqThisYear && q.firstEver) {
      this.vqLong = formatDate(q.firstEver, 'long');
      [this.vqMonth, this.vqDay] = formatDate(q.firstEver, 'short').split(' ');
      this.vqAfter = q.count === 1 ? 'The first one is the hard one.' :
          q.count === 2 ? 'Then you did it again.' :
                          `Then ${q.count - 1} more.`;
    }

    this.stubs = this.buildStubs(q.led, q.biggest);
    this.buildFacts(q);
    this.buildMedals(q.ranks);
  }

  ngAfterViewInit(): void {
    this.cleanup(() => this.gone = true);

    const count = this.countRef?.nativeElement;
    if (count) {
      count.textContent = '0';
      this.cleanup(countUp(count, this.q.count, 1300, {
        delay: 150,
        done: () => count.classList.add('led-count--done'),
      }));
    }

    this.measureSetList();
    this.startRanks();

    if (this.led && !reducedMotion()) {
      if (this.medals.some(medal => medal.tier === 'gold')) {
        this.later(() => this.celebrate(this.podiumRef?.nativeElement), 4500);
      } else if (this.vqLong) {
        this.later(() => this.celebrate(this.stampRef?.nativeElement), 3650);
      }
    }
  }

  // -------------------------------------------------------------------
  // What the template shows
  // -------------------------------------------------------------------

  /** The titles he gave his beatdowns, oldest first, each one once. */
  private buildStubs(led: BreakdownBeatdown[], biggest: BreakdownBeatdown|null):
      Stub[] {
    const seen = new Set<string>();
    const titled = led.filter(bd => {
      const title = (bd.title ?? '').trim();
      if (!title || seen.has(title.toLowerCase())) return false;
      seen.add(title.toLowerCase());
      return true;
    });
    let picked = titled;
    if (titled.length > MAX_STUBS) {
      // a big year: an even sample across it, the biggest one always in
      const keep = new Set<BreakdownBeatdown>();
      for (let i = 0; i < MAX_STUBS; i++) {
        keep.add(titled[Math.floor(i * titled.length / MAX_STUBS)]);
      }
      const big = titled.find(bd => bd.id === biggest?.id);
      if (big) keep.add(big);
      picked = titled.filter(bd => keep.has(bd));
    }
    return picked.map(bd => {
      const [month, day] = formatDate(bd.date, 'short').split(' ');
      return {
        title: (bd.title ?? '').trim(),
        ao: bd.aoName,
        month,
        day,
        color: bd.color,
      };
    });
  }

  private buildFacts(q: BreakdownQ): void {
    this.showFacts = q.count >= 2;
    if (!this.showFacts) return;

    const big = q.biggest;
    if (big && big.paxCount > 1) {
      const title = (big.title ?? '').trim();
      this.biggest = {
        men: (big.paxCount - 1).toLocaleString('en-US'),
        what: title || `${big.aoName}, ${formatDate(big.date)}`,
      };
    }

    const ao = q.favoriteAo;
    if (ao) {
      this.favorite = {
        count: ao.count.toLocaleString('en-US'),
        label: `${ao.count === 1 ? 'Q' : 'Qs'} at ${ao.name}`,
        color: ao.color,
      };
    }

    const most = Math.max(1, ...q.byMonth);
    const peak = q.byMonth.indexOf(most);
    this.months = q.byMonth.map((qs, index) => ({
      label: this.data.months[index]?.label ?? '',
      height: Math.round(qs / most * 100),
      peak: index === peak,
    }));
    this.busiest = peak >= 0 ? (this.data.months[peak]?.name ?? '') : '';
  }

  /**
   * The best three or four podiums. The valley is always among them when
   * he made it: second in the whole valley outranks first at one AO.
   */
  private buildMedals(all: BreakdownRank[]): void {
    const tiers: Array<Medal['tier']> = ['gold', 'silver', 'bronze'];
    const order = {valley: 0, region: 1, ao: 2};
    const ranks = all.filter(r => r.rank >= 1 && r.rank <= 3);
    const shown = ranks.slice(0, ranks.length <= 4 ? 4 : 3);
    const valley = ranks.find(r => r.kind === 'valley');
    if (valley && shown.indexOf(valley) < 0) {
      shown[shown.length - 1] = valley;
    }
    shown.sort((a, b) => a.rank - b.rank || order[a.kind] - order[b.kind]);
    this.medals = shown.map(r => ({
      rank: r.rank,
      tier: tiers[r.rank - 1],
      where: r.kind === 'ao' ? `at ${r.where}` : `in ${r.where}`,
    }));
    this.moreMedals = ranks.length - shown.length;
  }

  /** Roll the set list only when it doesn't all fit. */
  private measureSetList(): void {
    const view = this.setViewRef?.nativeElement;
    const track = view?.firstElementChild as HTMLElement | null | undefined;
    if (!view || !track) return;
    if (track.scrollWidth > view.clientWidth + 1) {
      this.tickerSeconds = Math.max(16, Math.round(track.scrollWidth / 30));
      this.marquee = true;
      this.changes.detectChanges();
    }
  }

  // -------------------------------------------------------------------
  // The ranks
  // -------------------------------------------------------------------

  private startRanks(): void {
    if (!this.arrange()) return;

    if (reducedMotion()) {
      this.draw(Number.MAX_SAFE_INTEGER);
    } else {
      this.waves = this.led;
      this.stopLoop = loop((_dt, elapsed) => this.frame(elapsed));
      this.cleanup(() => this.stopLoop?.());
    }

    // the desktop card changes size with the window
    const canvas = this.canvasRef?.nativeElement;
    if (canvas && typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        if (canvas.clientWidth === this.width &&
            canvas.clientHeight === this.height) {
          return;
        }
        if (this.arrange()) {
          this.atRest = false;
          if (!this.stopLoop || this.now >= this.settleAt) {
            this.draw(Math.max(this.now, this.settleAt));
          }
        }
      });
      observer.observe(canvas);
      this.cleanup(() => observer.disconnect());
    }
  }

  /**
   * Work out where every man stands: ranks that widen as they go back,
   * bowed around the man out front, as big as will fit. When there are too
   * many men to draw each one legibly, each figure stands for several.
   */
  private arrange(): boolean {
    const canvas = this.canvasRef?.nativeElement;
    if (!canvas) return false;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return false;
    const {ctx} = fitCanvas(canvas);
    // fitCanvas measures the box mid-entrance, a touch scaled up: draw in
    // the box's own pixels so the ranks line up with the man out front
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    this.ctx = ctx;
    this.width = width;
    this.height = height;

    const front = this.frontRef?.nativeElement;
    const frontBottom =
        front ? front.offsetTop + front.offsetHeight : height * 0.25;
    this.focus = {
      x: width / 2,
      y: front ? front.offsetTop + front.offsetHeight * 0.55 : height * 0.12,
    };

    const total = this.q.paxLed;
    const usable = width - 28;
    const top = frontBottom + Math.min(18, height * 0.05);
    const room = height - top - 6;

    // the ranks fan out from the front: the first is under half the width,
    // the last one there's room for is all of it
    const rowsAt = (cell: number): number => Math.max(
        0, Math.floor((room - cell * FIGURE_HEIGHT) / (cell * PITCH)) + 1);
    const colsIn = (row: number, cell: number): number => {
      const maxCols = Math.max(1, Math.floor(usable / cell));
      const first = Math.min(maxCols, Math.max(3, Math.round(maxCols * 0.42)));
      const rows = rowsAt(cell);
      const back = rows > 1 ? Math.min(1, row / (rows - 1)) : 0;
      return Math.round(first + (maxCols - first) * back);
    };
    const capacity = (cell: number, rows = rowsAt(cell)): number => {
      let holds = 0;
      for (let row = 0; row < rows; row++) holds += colsIn(row, cell);
      return holds;
    };

    let per = 1;
    let count = total;
    let cell = MIN_CELL;
    if (!this.led) {
      // nobody to count: a few full ranks, waiting
      cell = Math.max(22, Math.min(32, usable / 12));
      count = capacity(cell, Math.min(rowsAt(cell), WAITING_RANKS));
    } else {
      let found = false;
      for (const step of PER_STEPS) {
        per = step;
        count = Math.ceil(total / per);
        cell = count <= 12 ? 34 : count <= 40 ? 28 : 24;
        cell = Math.min(cell, usable / 7);
        while (cell >= MIN_CELL && capacity(cell) < count) cell *= 0.97;
        if (cell >= MIN_CELL) {
          found = true;
          break;
        }
      }
      if (!found) {
        // no room to speak of: draw what fits, and say what each stands for
        cell = MIN_CELL;
        count = Math.max(1, Math.min(count, capacity(cell)));
        per = Math.ceil(total / count);
      }
    }
    this.cell = cell;
    this.per = per;

    // each man wears the colour of the AO he came out to
    const colors: string[] = [];
    if (this.led) {
      for (const bd of this.q.led) {
        for (let i = 1; i < bd.paxCount; i++) colors.push(bd.color);
      }
    }

    const random = seeded(this.q.count * 7919 + total);
    const maxCols = Math.floor(usable / cell);
    const bow = Math.min(16, cell * 1.1);
    const stream = Math.min(2100, Math.max(450, count * 45));
    const figures: Figure[] = [];
    let reach = 1;
    for (let row = 0; figures.length < count && row < 400; row++) {
      let inRow = Math.min(colsIn(row, cell), count - figures.length);
      // two men don't make a rank: they fall in with the one ahead
      const left = count - figures.length - inRow;
      if (left > 0 && left <= 2 && inRow + left <= maxCols) inRow += left;
      const rowY = top + cell * 0.62 + row * cell * PITCH;
      for (let j = 0; j < inRow; j++) {
        const index = figures.length;
        const dx = (j - (inRow - 1) / 2) * cell;
        const x = this.focus.x + dx;
        const y = rowY - bow * Math.pow(dx / (usable / 2), 2);
        const dist = Math.hypot(x - this.focus.x, y - this.focus.y);
        reach = Math.max(reach, dist);
        const fromSide = random() < 0.22;
        figures.push({
          x,
          y,
          sx: fromSide ? (random() < 0.5 ? -cell * 2 : width + cell * 2) :
                         x + (random() - 0.5) * width * 0.5,
          sy: fromSide ? y + random() * height * 0.35 :
                         height + cell * 2 + random() * 50,
          at: STREAM_START +
              stream * Math.pow(index / Math.max(1, count - 1), 0.85) +
              random() * 140,
          color: colors[Math.min(colors.length - 1, index * per)] ?? INK,
          dist,
          shade: 1,
        });
      }
    }
    for (const figure of figures) {
      figure.shade = this.led ? 1 - 0.5 * (figure.dist / reach) :
                                0.62 - 0.3 * (figure.dist / reach);
    }
    this.figures = figures;
    this.reach = reach;
    this.settleAt =
        figures.reduce((latest, f) => Math.max(latest, f.at), 0) + TRAVEL;

    const scale = this.scaleRef?.nativeElement;
    if (scale) {
      scale.textContent = per === 1 ? 'One figure for every man at every Q.' :
                                      `Each figure is ${per} men.`;
    }
    return true;
  }

  private frame(elapsed: number): void {
    this.now = elapsed;
    if (elapsed < this.settleAt + 600) {
      this.draw(elapsed);
      return;
    }
    if (!this.waves) {
      // nobody is calling the count: they stand and wait
      this.draw(elapsed);
      this.stopLoop?.();
      this.stopLoop = undefined;
      return;
    }
    const phase = (elapsed - this.settleAt - 600) % WAVE_EVERY;
    const busy = phase < this.reach / this.waveSpeed + HOP * 1.6;
    if (!busy && this.atRest) return;
    this.draw(elapsed);
    this.atRest = !busy;
  }

  private get waveSpeed(): number {
    return Math.max(0.22, this.reach / 900);
  }

  private draw(t: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const cell = this.cell;
    ctx.clearRect(0, 0, this.width, this.height);

    // the count going out from the front, and the ranks answering it
    const calling = this.waves && t >= this.settleAt + 600;
    const phase = calling ? (t - this.settleAt - 600) % WAVE_EVERY : -1;
    const speed = this.waveSpeed;
    const lead = HOP * 0.45;
    if (calling) {
      const radius = (phase - lead) * speed;
      if (radius > 0 && radius < this.reach + 30) {
        ctx.globalAlpha = 0.34 * (1 - radius / (this.reach + 30));
        ctx.strokeStyle = '#ffb347';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(this.focus.x, this.focus.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    const leader = this.leaderRef?.nativeElement;
    if (leader) {
      const local = calling ? phase / HOP : 2;
      leader.style.transform = local > 0 && local < 1 ?
          `translateY(${(-Math.sin(local * Math.PI) * 7).toFixed(2)}px)` :
          '';
    }

    const head = cell * 0.2;
    const half = cell * 0.27;
    let landed = 0;
    let color = '';
    for (const figure of this.figures) {
      const p = (t - figure.at) / TRAVEL;
      if (p <= 0) continue;
      let x = figure.x;
      let y = figure.y;
      let alpha = figure.shade;
      if (p < 1) {
        const e = ease.outCubic(p);
        x = figure.sx + (figure.x - figure.sx) * e;
        y = figure.sy + (figure.y - figure.sy) * e -
            Math.abs(Math.sin(p * Math.PI * 4)) * cell * 0.2 * (1 - p);
        alpha *= Math.min(1, p * 2.5);
      } else {
        landed++;
        if (calling) {
          const local = (phase - lead - figure.dist / speed) / HOP;
          if (local > 0 && local < 1) {
            y -= Math.sin(local * Math.PI) * cell * 0.32;
            alpha = Math.min(1, alpha + 0.3 * Math.sin(local * Math.PI));
          }
        }
      }
      if (figure.color !== color) ctx.fillStyle = color = figure.color;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(x, y - cell * 0.42, head, 0, Math.PI * 2);
      ctx.moveTo(x - half, y + cell * 0.5);
      ctx.lineTo(x - half, y + cell * 0.1);
      ctx.arc(x, y + cell * 0.1, half, Math.PI, 0);
      ctx.lineTo(x + half, y + cell * 0.5);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // the tally keeps pace with the men arriving
    if (this.led) {
      const tally = landed >= this.figures.length ?
          this.q.paxLed :
          Math.min(this.q.paxLed, landed * this.per);
      if (tally !== this.shownTally) {
        this.shownTally = tally;
        const el = this.tallyRef?.nativeElement;
        if (el) el.textContent = tally.toLocaleString('en-US');
      }
    }
  }

  /** A handful of gold from where the brag is. */
  private async celebrate(anchor: HTMLElement|undefined): Promise<void> {
    const canvas = this.confettiRef?.nativeElement;
    if (!canvas || !anchor) return;
    try {
      // canvas-confetti is a CJS module; grab the callable whatever the interop
      const mod: any = await import('canvas-confetti');
      const confetti = (mod.default ?? mod) as typeof import('canvas-confetti');
      if (this.gone) return;
      const fire = confetti.create(canvas, {resize: true, useWorker: false});
      this.cleanup(() => fire.reset());
      const stage = canvas.getBoundingClientRect();
      const from = anchor.getBoundingClientRect();
      fire({
        particleCount: 70,
        spread: 75,
        startVelocity: 30,
        gravity: 0.95,
        ticks: 150,
        scalar: 0.75,
        origin: {
          x: (from.left + from.width / 2 - stage.left) / stage.width,
          y: (from.top + from.height * 0.3 - stage.top) / stage.height,
        },
        colors: ['#f2c14e', '#ffb347', '#ff7a3d', '#f6f2ea'],
      });
    } catch (e) {
      // it's only confetti
    }
  }
}

/** The same shuffle every time for the same man, so a resize doesn't. */
function seeded(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
