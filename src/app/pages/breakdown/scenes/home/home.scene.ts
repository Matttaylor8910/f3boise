import {AfterViewInit, Component, ElementRef, HostBinding, OnInit, QueryList, ViewChild, ViewChildren} from '@angular/core';

import {ease, formatDate, plural, reducedMotion, tween} from '../motion';
import {BreakdownScene} from '../scene';

interface RaceRow {
  name: string;
  color: string;
  /** Posts there through the end of each week. */
  cumulative: number[];
  total: number;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'
];

/** A second-place this close to the leader made it a race. */
const CLOSE = 0.85;
/** A share of his posts this big is loyalty. */
const LOYAL = 80;

/**
 * Home base: his AOs race through the year as a bar chart, week by week,
 * and the one he posted at most gets the flag. A man with one AO has no
 * race, so his one bar charges up instead.
 */
@Component({
  selector: 'app-bb-home',
  templateUrl: './home.scene.html',
  styleUrls: ['./home.scene.scss'],
})
export class HomeScene extends BreakdownScene implements OnInit, AfterViewInit {
  /** The AOs in the race, the one that wins first. */
  rows: RaceRow[] = [];
  /** One AO: a bar charging up, not a race. */
  solo = false;
  /** Two or three AOs: room for bigger rows. */
  few = false;
  /** Posts as cells in the one bar, when there are few enough to count. */
  cells = 0;
  /** The winner gets a crown: not for one AO, or a dead heat. */
  crowned = false;

  kind: 'home'|'solo'|'tie' = 'home';
  titleClass = '';
  caption = '';
  chartLabel = '';
  lede = '';
  stats: Array<{value: string, label: string}> = [];
  region = '';
  first = '';

  @HostBinding('style.--home') homeColor = '';

  @ViewChildren('row') private rowEls!: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('count') private countEls!: QueryList<ElementRef<HTMLElement>>;
  @ViewChild('month') private monthEl?: ElementRef<HTMLElement>;
  @ViewChild('flag') private flagEl?: ElementRef<SVGElement>;
  @ViewChild('sparks') private sparksEl?: ElementRef<HTMLCanvasElement>;

  // The race as it stands, kept out of the template: it changes every frame
  private els: HTMLElement[] = [];
  private bodies: HTMLElement[] = [];
  private bars: HTMLElement[] = [];
  private counts: HTMLElement[] = [];
  /** Row indices, the leader first. */
  private order: number[] = [];
  private rank: number[] = [];
  private shown: boolean[] = [];
  private count: number[] = [];
  private leader = -1;
  private month = '';
  /** Where the clock stands (0 to 1) at the end of each week. */
  private clock: number[] = [];
  private weekMonth: string[] = [];
  private top = 1;
  /** The scene has been left: nothing more should start. */
  private gone = false;

  constructor(private readonly host: ElementRef<HTMLElement>) {
    super();
  }

  ngOnInit(): void {
    const data = this.data;
    const home = data.home;
    const weeks = data.aoRace.weekStarts.length;

    this.rows = data.aoRace.series.map(s => ({
      name: s.name,
      color: s.color,
      cumulative: s.cumulative,
      total: s.cumulative[weeks - 1] ?? 0,
    }));
    if (!this.rows.length) {
      // never expected, but a scene with nothing in it helps nobody
      this.rows = [
        {name: home.name, color: home.color, cumulative: [], total: home.posts}
      ];
    }
    this.top = Math.max(1, this.rows[0].total);
    this.homeColor = home.color;
    this.solo = this.rows.length === 1;
    this.few = !this.solo && this.rows.length <= 3;
    this.cells = this.solo && this.top <= 12 ? this.top : 0;

    this.clock = buildClock(this.rows.map(r => r.cumulative), weeks);
    this.weekMonth =
        data.aoRace.weekStarts.map(start => monthOf(start, data.year));

    const posts = data.totals.posts;
    const second = data.aos[1];
    const tie = !!second && second.posts === home.posts;
    this.kind = this.solo ? 'solo' : tie ? 'tie' : 'home';
    this.crowned = this.kind === 'home';

    const headline = `${home.name} is home.`.length;
    this.titleClass = this.kind === 'tie' ? 'title--long' :
        this.kind === 'solo' || headline <= 17 ? '' :
        headline <= 24 ? 'title--long' :
                         'title--xl';

    if (this.solo) {
      this.caption = `Your ${data.year}, post by post.`;
      this.chartLabel = `Your posts at ${home.name} through ${data.year}`;
      this.lede = posts === 1 ?
          `One post, and it was at ${home.name}. The flag's planted, and the PAX there know your name.` :
          posts <= 3 ?
          `All ${posts} of your posts, at ${home.name}. The flag's planted, and the PAX there know your name.` :
          `All ${posts.toLocaleString('en-US')} of your posts, at ${home.name}. You know where you belong.`;
    } else {
      this.caption = data.totals.aos > this.rows.length ?
          `Your top ${this.rows.length} of ${data.totals.aos} AOs, post by post.` :
          'Your AOs, post by post.';
      this.chartLabel = `Your top AOs by posts through ${data.year}`;
      if (tie && second) {
        this.lede = `${home.name} and ${second.name} finished dead even at ${plural(home.posts, 'post')}. ${home.name} gets the flag, for now.`;
      } else if (home.share >= LOYAL) {
        this.lede = 'You know where you belong.';
      } else if (second && second.posts >= home.posts * CLOSE) {
        this.lede = `${second.name} made it a race. ${home.name} held on by ${plural(home.posts - second.posts, 'post')}.`;
      } else if (posts <= 3) {
        this.lede = `${home.posts} of your ${posts} posts. That's how a home starts.`;
      } else {
        this.lede = `${plural(data.totals.aos, 'AO')} this year, and one you kept coming back to.`;
      }
    }

    // The bar already says how many for a man with a post or three
    const brief = this.solo && posts <= 3 && !home.qs;
    if (!brief) {
      this.stats.push({
        value: home.posts.toLocaleString('en-US'),
        label: home.posts === 1 ? 'post there' : 'posts there',
      });
      if (!this.solo) {
        this.stats.push({value: `${home.share}%`, label: 'of your posts'});
      }
      if (home.qs) {
        this.stats.push({
          value: home.qs.toLocaleString('en-US'),
          label: home.qs === 1 ? 'Q there' : 'Qs there',
        });
      }
    }

    this.region = home.regionLabel ?? '';
    const date = formatDate(home.firstDate);
    this.first = !date ? '' :
        home.posts === 1 ? `Posted ${date}` :
        data.isFirstYear ? `First post there ${date}` :
                           `First ${data.year} post there ${date}`;
  }

  ngAfterViewInit(): void {
    this.els = this.rowEls.map(ref => ref.nativeElement);
    this.counts = this.countEls.map(ref => ref.nativeElement);
    this.bodies =
        this.els.map(el => el.querySelector<HTMLElement>('.ao-body') ?? el);
    this.bars =
        this.els.map(el => el.querySelector<HTMLElement>('.ao-bar') ?? el);
    this.cleanup(() => this.gone = true);
    this.makeRoom();
    this.order = this.rows.map((_, i) => i);
    this.rank = this.rows.map((_, i) => i);
    this.shown = this.rows.map(() => this.solo);
    this.count = this.rows.map(() => 0);

    // A man with a handful of posts doesn't need five seconds of calendar
    const quick = this.solo || this.data.totals.posts <= 3;
    this.cleanup(tween(quick ? 2800 : 4800, progress => this.frame(progress), {
      delay: 350,
      ease: ease.linear,
      done: () => this.finish(),
    }));
  }

  /**
   * On the shortest stages six rows don't fit under everything else, so the
   * small print gives way: first the caption, then the line of where and
   * when.
   */
  private makeRoom(): void {
    const host = this.host.nativeElement;
    const hero = host.querySelector<HTMLElement>('.hero');
    if (!hero || this.solo) return;
    const cramped = () => hero.clientHeight / this.rows.length < 38;
    if (!cramped()) return;
    host.classList.add('is-tight');
    if (cramped()) host.classList.add('is-tighter');
  }

  /** Draw the race as it stood `progress` (0 to 1) of the way through. */
  private frame(progress: number): void {
    const weeks = this.clock.length;
    // which week the clock is in, and how far through it
    let week = 0;
    while (week < weeks - 1 && this.clock[week] < progress) week++;
    const from = week ? this.clock[week - 1] : 0;
    const span = this.clock[week] - from;
    const part = progress >= 1 || span <= 0 ?
        1 :
        Math.min(Math.max((progress - from) / span, 0), 1);

    const values = this.rows.map(row => {
      if (progress >= 1) return row.total;
      const before = week ? row.cumulative[week - 1] ?? 0 : 0;
      const after = row.cumulative[week] ?? before;
      return before + (after - before) * part;
    });

    for (let i = 0; i < this.rows.length; i++) {
      const value = values[i];
      const el = this.els[i];
      // a first post still has to be seen at the scale of a hundred
      const nub = 0.035;
      const fraction = value <= 0 ?
          0 :
          nub * Math.min(1, value) + (1 - nub) * value / this.top;
      el.style.setProperty('--f', fraction.toFixed(4));

      const count = value > 0 ? Math.max(1, Math.round(value)) : 0;
      if (count !== this.count[i]) {
        this.count[i] = count;
        this.counts[i].textContent = count.toLocaleString('en-US');
      }
      if (value > 0 && !this.shown[i]) {
        this.shown[i] = true;
        el.classList.add('is-in');
        // its first post there: in it comes
        if (progress < 1) {
          animate(
              this.bodies[i],
              [
                {transform: 'scale(0.6)', opacity: 0},
                {transform: 'scale(1.08)', opacity: 1, offset: 0.6},
                {transform: 'scale(1)', opacity: 1},
              ],
              420);
        }
      }
    }

    // Who's ahead. A tie leaves things as they were, so a row only moves up
    // when it is truly past the one above it; when it's all over, ties fall
    // back to the order the year ended in.
    const order = this.order;
    for (let i = 1; i < order.length; i++) {
      const moving = order[i];
      let j = i - 1;
      while (j >= 0 &&
             (values[order[j]] < values[moving] ||
              (progress >= 1 && values[order[j]] === values[moving] &&
               order[j] > moving))) {
        order[j + 1] = order[j];
        j--;
      }
      order[j + 1] = moving;
    }
    for (let place = 0; place < order.length; place++) {
      const i = order[place];
      if (this.rank[i] === place) continue;
      const up = place < this.rank[i];
      this.rank[i] = place;
      const el = this.els[i];
      el.style.setProperty('--rank', String(place));
      el.classList.toggle('is-up', up);
      if (up && this.shown[i] && progress < 1) {
        // an overtake: a flash as it goes by
        animate(
            this.bars[i],
            [{filter: 'brightness(1.8)'}, {filter: 'brightness(1)'}], 520);
      }
    }
    const leader = this.shown[order[0]] ? order[0] : -1;
    if (leader !== this.leader) {
      if (this.leader >= 0) this.els[this.leader].classList.remove('is-lead');
      if (leader >= 0) this.els[leader].classList.add('is-lead');
      this.leader = leader;
    }

    const month = this.weekMonth[week] ?? '';
    if (month && month !== this.month) {
      const el = this.monthEl?.nativeElement;
      if (el) {
        el.textContent = month;
        if (this.month) {
          animate(
              el,
              [
                {transform: 'translateY(16%)', opacity: 0.35},
                {transform: 'none', opacity: 1},
              ],
              240);
        }
      }
      this.month = month;
    }
  }

  /** The race is run: the flag goes in and the verdict lands. */
  private finish(): void {
    this.host.nativeElement.classList.add('is-done');
    if (reducedMotion()) return;
    // sparks off the flag as it hits the bar
    this.later(() => this.spark(), 420);
  }

  private async spark(): Promise<void> {
    const canvas = this.sparksEl?.nativeElement;
    const flag = this.flagEl?.nativeElement;
    if (!canvas || !flag) return;
    try {
      // canvas-confetti is a CJS module: take the callable either way
      const mod: any = await import('canvas-confetti');
      const confetti = (mod.default ?? mod) as typeof import('canvas-confetti');
      if (this.gone) return;
      const box = canvas.getBoundingClientRect();
      const at = flag.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const fire = confetti.create(canvas, {resize: true, useWorker: false});
      this.cleanup(() => fire.reset());
      const home = toHex(this.data.home.color);
      fire({
        particleCount: this.solo ? 46 : 34,
        angle: 115,
        spread: 75,
        startVelocity: this.solo ? 26 : 20,
        gravity: 0.9,
        decay: 0.9,
        scalar: 0.62,
        ticks: 110,
        origin: {
          x: (at.left + at.width * 0.25 - box.left) / box.width,
          y: (at.bottom - at.height * 0.2 - box.top) / box.height,
        },
        colors: [home, home, '#f2c14e', '#ff7a3d', '#f6f2ea'],
        disableForReducedMotion: true,
      });
    } catch (e) {
      // the flag is planted either way
    }
  }
}

/** A one-off Web Animation, where the browser has them. */
function animate(el: HTMLElement, keyframes: Keyframe[], ms: number): void {
  if (reducedMotion() || typeof el.animate !== 'function') return;
  el.animate(keyframes, {duration: ms, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)'});
}

/**
 * The race's clock: how far through its running time (0 to 1) each week
 * ends. A week he posted in gets its time, more for a big one; weeks with
 * nothing in them go by quickly, and never take more than a third of the
 * whole, so a spring on the couch doesn't stall the race.
 */
function buildClock(series: number[][], weeks: number): number[] {
  if (weeks < 1) return [1];
  const gained: number[] = [];
  for (let week = 0; week < weeks; week++) {
    let sum = 0;
    for (const cumulative of series) {
      sum += (cumulative[week] ?? 0) - (week ? cumulative[week - 1] ?? 0 : 0);
    }
    gained.push(Math.max(0, sum));
  }
  const busy = gained.filter(n => n > 0);
  const mean = busy.reduce((a, b) => a + b, 0) / Math.max(1, busy.length);
  const weights =
      gained.map(n => n > 0 ? 0.6 + 0.8 * Math.min(1.5, n / mean) : 0);
  const busyTime = weights.reduce((a, b) => a + b, 0);
  const quiet = weeks - busy.length;
  const quietWeight = !busy.length ? 1 :
      quiet ? Math.min(0.3, 0.5 * busyTime / quiet) :
              0;
  const total = busyTime + quiet * quietWeight;
  const clock: number[] = [];
  let elapsed = 0;
  for (const weight of weights) {
    elapsed += weight || quietWeight;
    clock.push(elapsed / total);
  }
  clock[clock.length - 1] = 1;
  return clock;
}

/**
 * The month a week counts towards: the one its Saturday is in, kept inside
 * the year (the first week starts in last December, the last ends in next
 * January).
 */
function monthOf(weekStart: string, year: number): string {
  const [y, m, d] = weekStart.split('-').map(Number);
  if (!y || !m || !d) return '';
  const saturday = new Date(Date.UTC(y, m - 1, d + 6));
  if (saturday.getUTCFullYear() < year) return MONTHS[0];
  if (saturday.getUTCFullYear() > year) return MONTHS[11];
  return MONTHS[saturday.getUTCMonth()];
}

/** 'hsl(101, 100%, 68%)' as '#rrggbb', which is all the confetti takes. */
function toHex(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  const match = /hsla?\(\s*([\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%/i.exec(color);
  if (!match) return '#ff7a3d';
  const h = Number(match[1]) % 360;
  const s = Number(match[2]) / 100;
  const l = Number(match[3]) / 100;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}
