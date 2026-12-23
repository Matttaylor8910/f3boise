import {AfterViewInit, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {BreakdownCrewMate} from '../../data/breakdown-data';
import {countUp, ease, fitCanvas, loop, plural, reducedMotion} from '../motion';
import {BreakdownScene} from '../scene';

/** One orbit's place in the system, in fractions of its diameter. */
interface RingSpec {
  /** Radius of the orbit. */
  r: number;
  /** Diameter of a face on it. */
  size: number;
  /** The most faces it holds. */
  cap: number;
  /** Its men carry their name and count. */
  label: boolean;
}

interface Layout {
  /** Diameter of the sun: his own face. */
  sun: number;
  /** The closest orbit of all, kept for the man who isn't named yet. */
  mystery?: {r: number, size: number};
  rings: RingSpec[];
}

/**
 * Hand-set systems for one, two and three orbits of men, with and without
 * the secret one inside them. Every band of faces clears the next, the
 * outermost stays inside the stage, and a labelled orbit keeps room for
 * its chips.
 */
const OPEN: Layout[] = [
  {sun: 0.3, rings: [{r: 0.34, size: 0.16, cap: 5, label: true}]},
  {
    sun: 0.2,
    rings: [
      {r: 0.23, size: 0.113, cap: 4, label: true},
      {r: 0.375, size: 0.105, cap: 7, label: true},
    ],
  },
  {
    sun: 0.19,
    rings: [
      {r: 0.2265, size: 0.113, cap: 4, label: true},
      {r: 0.36, size: 0.08, cap: 5, label: false},
      {r: 0.456, size: 0.068, cap: 7, label: false},
    ],
  },
];

const SECRET: Layout[] = [
  {
    sun: 0.23,
    mystery: {r: 0.2, size: 0.12},
    rings: [{r: 0.37, size: 0.15, cap: 5, label: true}],
  },
  {
    sun: 0.165,
    mystery: {r: 0.137, size: 0.083},
    rings: [
      {r: 0.24, size: 0.1, cap: 4, label: true},
      {r: 0.372, size: 0.095, cap: 7, label: true},
    ],
  },
  {
    sun: 0.15,
    mystery: {r: 0.135, size: 0.08},
    rings: [
      {r: 0.2415, size: 0.103, cap: 4, label: true},
      {r: 0.366, size: 0.074, cap: 5, label: false},
      {r: 0.455, size: 0.066, cap: 7, label: false},
    ],
  },
];

/** Seconds for one turn of each orbit of men, the closest first. */
const TURN = [84, 120, 164];
/** Where the first face of each orbit starts, in degrees. */
const START = [-58, 24, -14];

/** A man (or the mystery) on an orbit. */
interface OrbitBody {
  key: string;
  mate: BreakdownCrewMate|null;
  mystery: boolean;
  name: string;
  count: number;
  angle: number;
  /** Milliseconds before he flies in. */
  delay: number;
  label: boolean;
  /** New to him this year, and worth saying so. */
  marked: boolean;
  aria: string;
}

interface OrbitRing {
  key: string;
  r: number;
  size: number;
  /** Seconds per turn, as CSS. */
  dur: string;
  /** Turns anticlockwise. */
  back: boolean;
  mystery: boolean;
  z: number;
  bodies: OrbitBody[];
}

/** A man who isn't shown as a face: a spark in the belt. */
interface Mote {
  /** Distance from the sun, in diameters of the system. */
  r: number;
  angle: number;
  /** Radians a second. */
  speed: number;
  size: number;
  alpha: number;
  twinkle: number;
  phase: number;
  color: string;
  delay: number;
}

interface Star {
  x: number;
  y: number;
  size: number;
  alpha: number;
  twinkle: number;
  phase: number;
}

const WARM = '246, 242, 234';
const EMBER = '255, 179, 71';
const ICE = '127, 208, 255';

/** The same "random" picture for the same man, every time he comes back. */
function seeded(text: string): () => number {
  let a = 2166136261;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
  }
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Share `n` faces over orbits in proportion to what each can hold. */
function distribute(n: number, caps: number[]): number[] {
  const total = caps.reduce((sum, cap) => sum + cap, 0);
  const exact = caps.map(cap => n * cap / total);
  const counts = exact.map(Math.floor);
  let left = n - counts.reduce((sum, c) => sum + c, 0);
  const order = exact.map((value, i) => ({i, frac: value - Math.floor(value)}))
                    .sort((a, b) => b.frac - a.frac || b.i - a.i);
  for (const {i} of order) {
    if (left <= 0) break;
    if (counts[i] < caps[i]) {
      counts[i]++;
      left--;
    }
  }
  return counts;
}

/**
 * Your orbit: the men he posted with as a solar system around him. He is
 * the sun, the men he saw most ride the closest orbits, and every other
 * man he met is a spark in the belt beyond them. When there is one clear
 * bestie, the closest orbit of all holds a man with no face yet: the next
 * scene says who.
 */
@Component({
  selector: 'app-bb-orbit',
  templateUrl: './orbit.scene.html',
  styleUrls: ['./orbit.scene.scss'],
})
export class OrbitScene extends BreakdownScene implements OnInit,
                                                          AfterViewInit {
  @ViewChild('dust') private dustRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('space') private spaceRef?: ElementRef<HTMLElement>;
  @ViewChild('sys') private sysRef?: ElementRef<HTMLElement>;
  @ViewChild('say') private sayRef?: ElementRef<HTMLElement>;
  @ViewChild('head') private headRef?: ElementRef<HTMLElement>;
  @ViewChild('met') private metRef?: ElementRef<HTMLElement>;
  @ViewChild('fresh') private freshRef?: ElementRef<HTMLElement>;

  /** There is one man to keep back for the next scene. */
  secret = false;
  sun = 0.2;
  rings: OrbitRing[] = [];
  /** What to say about the new men: a count, all of them, or nothing. */
  newLine: 'count'|'all'|'rookie'|'none' = 'none';
  legendNew = false;
  legendSparks = false;
  /** When the last face has landed, for what waits on that. */
  landed = 0;
  /** The face he tapped, showing its name for a moment. */
  picked: string|null = null;
  /** The orbit that face is on, brought to the front while it shows. */
  pickedRing: string|null = null;

  private motes: Mote[] = [];
  private stars: Star[] = [];
  private view?: {
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    d: number,
    cx: number,
    cy: number,
    dimAbove: number,
    dimBelow: number,
  };
  private pickTimer?: ReturnType<typeof setTimeout>;

  ngOnInit(): void {
    const crew = this.data.crew;
    const bestie = crew.bestieClear ? crew.bestie : null;
    this.secret = !!bestie;
    const others =
        crew.top.filter(mate => !bestie || mate.name !== bestie.name);

    const layouts = this.secret ? SECRET : OPEN;
    const holds = (l: Layout) => l.rings.reduce((sum, ring) => sum + ring.cap, 0);
    const layout = others.length <= holds(layouts[0]) ? layouts[0] :
        others.length <= holds(layouts[1]) ? layouts[1] :
                                             layouts[2];
    const caps = layout.rings.map(ring => ring.cap);
    const room = caps.reduce((sum, cap) => sum + cap, 0);
    const shown = others.slice(0, room);
    const counts = distribute(shown.length, caps);
    const mark = !this.data.isFirstYear;

    this.sun = layout.sun;
    const rings: OrbitRing[] = [];
    let next = 0;
    layout.rings.forEach((spec, ringIndex) => {
      const n = counts[ringIndex];
      if (!n) return;
      const bodies: OrbitBody[] = [];
      for (let i = 0; i < n; i++) {
        const mate = shown[next];
        const marked = mark && mate.isNew;
        bodies.push({
          key: mate.name,
          mate,
          mystery: false,
          name: mate.displayName,
          count: mate.together,
          angle: Math.round(START[ringIndex] + i * 360 / n),
          delay: 450 + next * 130,
          label: spec.label,
          marked,
          aria: `${mate.displayName}, ${
              plural(mate.together, 'beatdown')} together${
              marked ? ', new this year' : ''}`,
        });
        next++;
      }
      rings.push({
        key: `ring-${ringIndex}`,
        r: spec.r,
        size: spec.size,
        dur: `${TURN[ringIndex]}s`,
        // with a secret orbit inside turning clockwise, the first orbit of
        // men turns against it; without one, it leads off clockwise itself
        back: ringIndex % 2 === (this.secret ? 0 : 1),
        mystery: false,
        z: 4 - ringIndex,
        bodies,
      });
    });
    this.landed = 450 + Math.max(0, next - 1) * 130 + 1500;

    if (layout.mystery) {
      // he appears in the open, down and to the right of the sun, clear of
      // the names: so start his orbit wherever puts him there on cue
      const appears = this.landed - 500;
      const turn = 26;
      rings.push({
        key: 'mystery',
        r: layout.mystery.r,
        size: layout.mystery.size,
        dur: `${turn}s`,
        back: false,
        mystery: true,
        // under the named men: when he slips past one, the name stays whole
        z: 1,
        bodies: [{
          key: '?',
          mate: null,
          mystery: true,
          name: 'Not yet',
          count: 0,
          angle: Math.round(60 - appears / (turn * 1000) * 360),
          delay: appears,
          label: false,
          marked: false,
          aria: 'A man you posted with more than anyone. Not named yet.',
        }],
      });
    }
    this.rings = rings;

    if (this.data.isFirstYear) {
      this.newLine = 'rookie';
    } else if (crew.newFaces <= 0) {
      this.newLine = 'none';
    } else if (crew.newFaces >= crew.totalMet) {
      this.newLine = 'all';
    } else {
      this.newLine = 'count';
    }
    this.legendNew = shown.some(mate => mark && mate.isNew);

    this.scatter(shown.length + (bestie ? 1 : 0), shown, bestie, layout);
  }

  ngAfterViewInit(): void {
    this.measure();
    const space = this.spaceRef?.nativeElement;
    if (space && typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        this.measure();
        if (reducedMotion()) this.draw(0, true);
      });
      observer.observe(space);
      this.cleanup(() => observer.disconnect());
    }

    if (reducedMotion()) {
      this.draw(0, true);
    } else {
      this.cleanup(loop((dt, elapsed) => this.draw(elapsed, false)));
      const met = this.metRef?.nativeElement;
      if (met) met.textContent = '0';
      const fresh = this.freshRef?.nativeElement;
      if (fresh) fresh.textContent = '0';
    }
    this.cleanup(countUp(
        this.metRef?.nativeElement, this.data.crew.totalMet, 1700,
        {delay: 500}));
    this.cleanup(countUp(
        this.freshRef?.nativeElement, this.data.crew.newFaces, 1100,
        {delay: 2500}));
    this.cleanup(() => clearTimeout(this.pickTimer));
  }

  /** Show a tapped man's name and count for a moment. */
  pick(ring: OrbitRing, body: OrbitBody, event: Event): void {
    clearTimeout(this.pickTimer);
    if (this.picked === body.key) {
      this.picked = this.pickedRing = null;
      return;
    }
    this.nudge(event.currentTarget as HTMLElement);
    this.picked = body.key;
    this.pickedRing = ring.key;
    this.pickTimer =
        setTimeout(() => this.picked = this.pickedRing = null, 2800);
  }

  /** Keep a tapped man's chip on the stage when he is out at its edge. */
  private nudge(button: HTMLElement): void {
    const field = this.sysRef?.nativeElement.parentElement;
    const chip = button.querySelector<HTMLElement>('.chip');
    if (!field || !chip) return;
    const bounds = field.getBoundingClientRect();
    const face = button.getBoundingClientRect();
    // the width it opens to, not the clipped one it has now; and he keeps
    // drifting while it shows
    const name = chip.querySelector<HTMLElement>('.chip-name');
    const full = chip.offsetWidth +
        (name ? Math.max(name.scrollWidth - name.clientWidth, 0) : 0);
    const half = Math.min(full, (this.view?.d ?? 390) * 0.4) / 2 + 22;
    const x = face.left + face.width / 2;
    const shift = Math.max(bounds.left + half - x, 0) +
        Math.min(bounds.right - half - x, 0);
    button.style.setProperty('--nx', `${Math.round(shift)}px`);
  }

  trackRing(index: number, ring: OrbitRing): string {
    return ring.key;
  }

  trackBody(index: number, body: OrbitBody): string {
    return body.key;
  }

  /**
   * Make a spark for every man he met who isn't shown as a face, in the
   * ice colour for as many as were new to him, and a few far stars.
   */
  private scatter(
      faces: number, shown: BreakdownCrewMate[],
      bestie: BreakdownCrewMate|null, layout: Layout): void {
    const crew = this.data.crew;
    const random = seeded(`${this.data.pax.name}:${this.data.year}`);
    const count = Math.min(Math.max(crew.totalMet - faces, 0), 420);
    this.legendSparks = count > 0;

    let fresh = 0;
    if (!this.data.isFirstYear) {
      const shownNew = shown.filter(mate => mate.isNew).length +
          (bestie?.isNew ? 1 : 0);
      fresh = Math.min(Math.max(crew.newFaces - shownNew, 0), count);
    }
    // which sparks are the new men: spread through the belt, not bunched
    const isFresh: boolean[] = [];
    for (let i = 0; i < count; i++) isFresh.push(i < fresh);
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const swap = isFresh[i];
      isFresh[i] = isFresh[j];
      isFresh[j] = swap;
    }

    const inner = layout.sun / 2 + 0.05;
    const motes: Mote[] = [];
    for (let i = 0; i < count; i++) {
      // most of them in the belt beyond the faces, some drifting among them
      const among = random() < 0.4;
      const r = among ? inner + (0.5 - inner) * Math.sqrt(random()) :
                        0.5 + 0.3 * Math.pow(random(), 1.5);
      const big = random() < 0.12;
      motes.push({
        r,
        angle: random() * Math.PI * 2,
        speed: 0.022 * Math.pow(0.5 / r, 1.5) * (0.8 + random() * 0.4),
        size: big ? 1.7 + random() * 0.6 : 0.8 + random() * 0.7,
        alpha: (among ? 0.3 : 0.45) + random() * 0.45,
        twinkle: 0.4 + random() * 1.4,
        phase: random() * Math.PI * 2,
        color: isFresh[i] ? ICE : random() < 0.3 ? EMBER : WARM,
        delay: 300 + random() * 2400,
      });
    }
    this.motes = motes;

    const stars: Star[] = [];
    for (let i = 0; i < (count ? 46 : 70); i++) {
      stars.push({
        x: random(),
        y: random(),
        size: 0.5 + random() * 0.5,
        // with no sparks to look at, the far stars come up a little
        alpha: (0.1 + random() * 0.2) * (count ? 1 : 1.7),
        twinkle: 0.3 + random() * 0.9,
        phase: random() * Math.PI * 2,
      });
    }
    this.stars = stars;
  }

  /** Size the system to the room it has, and the canvas to the stage. */
  private measure(): void {
    const space = this.spaceRef?.nativeElement;
    const sys = this.sysRef?.nativeElement;
    const canvas = this.dustRef?.nativeElement;
    if (!space || !sys || !canvas) return;
    // client sizes, not rects: the scene is still scaling in when this runs
    const d = Math.max(
        160, Math.floor(Math.min(space.clientWidth, space.clientHeight)));
    const cx = space.offsetLeft + space.clientWidth / 2;
    const cy = space.offsetTop + space.clientHeight / 2;
    sys.style.setProperty('--od', `${d}px`);
    sys.style.left = `${cx}px`;
    sys.style.top = `${cy}px`;

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    const {ctx} = fitCanvas(canvas);
    ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    this.view = {
      ctx,
      w,
      h,
      d,
      cx,
      cy,
      dimAbove: (this.headRef?.nativeElement.offsetTop ?? 0) +
          (this.headRef?.nativeElement.offsetHeight ?? 0) + 10,
      dimBelow: this.sayRef?.nativeElement.offsetTop ?? h,
    };
  }

  /** The sparks, drifting round the sun; `settled` skips the fly-in. */
  private draw(elapsed: number, settled: boolean): void {
    const view = this.view;
    if (!view) return;
    const {ctx, w, h, d, cx, cy, dimAbove, dimBelow} = view;
    const seconds = elapsed / 1000;
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = `rgb(${WARM})`;
    for (const star of this.stars) {
      ctx.globalAlpha = star.alpha *
          (settled ? 1 : 0.65 + 0.35 * Math.sin(seconds * star.twinkle + star.phase));
      ctx.fillRect(star.x * w, star.y * h, star.size, star.size);
    }

    for (const mote of this.motes) {
      const p = settled ? 1 :
          ease.outCubic(Math.min(Math.max((elapsed - mote.delay) / 1900, 0), 1));
      if (p <= 0) continue;
      const r = (mote.r + (1 - p) * 0.6) * d;
      const angle = mote.angle + mote.speed * seconds - (1 - p) * 1.5;
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r;
      if (x < -3 || x > w + 3 || y < -3 || y > h + 3) continue;
      let alpha = mote.alpha * p *
          (settled ? 1 : 0.72 + 0.28 * Math.sin(seconds * mote.twinkle + mote.phase));
      // behind the words and the frame's own controls, they step back
      if (y > dimBelow - 6) {
        alpha *= 0.4;
      } else if (y < dimAbove - 4) {
        alpha *= 0.3;
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = `rgb(${mote.color})`;
      ctx.beginPath();
      ctx.arc(x, y, mote.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}
