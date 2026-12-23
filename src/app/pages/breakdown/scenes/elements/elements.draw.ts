/**
 * The drawing behind The Elements: the colour of a temperature, the frost
 * that grows in from the edges of the stage, and what falls through the air.
 * Plain functions on a canvas, so the scene itself stays about the story.
 */

type Rgb = [number, number, number];

const RIME: Rgb = [220, 243, 255];
const ICE: Rgb = [127, 208, 255];
const STEEL: Rgb = [72, 132, 204];
const SLATE: Rgb = [96, 106, 130];
const RUST: Rgb = [196, 98, 58];
const INK: Rgb = [246, 242, 234];
const EMBER: Rgb = [255, 122, 61];
const HOT: Rgb = [255, 179, 71];

function ramp(stops: Array<[number, Rgb]>, value: number): string {
  let from = stops[0];
  let to = stops[stops.length - 1];
  if (value <= from[0]) {
    to = from;
  } else if (value >= to[0]) {
    from = to;
  } else {
    for (let i = 1; i < stops.length; i++) {
      if (value <= stops[i][0]) {
        from = stops[i - 1];
        to = stops[i];
        break;
      }
    }
  }
  const span = to[0] - from[0];
  const t = span > 0 ? (value - from[0]) / span : 0;
  const c = from[1].map((v, i) => Math.round(v + (to[1][i] - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/** A day's stripe: ice for a hard frost, through slate, to ember for heat. */
export function stripeColor(lowF: number): string {
  return ramp(
      [
        [12, RIME], [27, ICE], [40, STEEL], [50, SLATE], [58, RUST],
        [67, EMBER], [78, HOT]
      ],
      lowF);
}

/** The big number on its way down: warm, then plain, then ice. */
export function heroColor(tempF: number): string {
  return ramp([[36, ICE], [48, INK], [62, EMBER], [80, HOT]], tempF);
}

// ---------------------------------------------------------------------
// Frost
// ---------------------------------------------------------------------

export interface FrostSeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** When it starts and finishes growing, 0 to 1. */
  t0: number;
  t1: number;
  depth: number;
}

/** The same frost every time, so going back to the scene doesn't reshuffle. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Frost on the glass of a w by h stage: hundreds of small six-armed ice
 * crystals, thick along the edges and in the corners and thinning out
 * inwards, which grow from the edge in.
 * @param strength 0 to 1: how far in it reaches and how much of it there is
 */
export function buildFrost(w: number, h: number, strength: number): FrostSeg[] {
  const rand = seeded(20260124);
  const segs: FrostSeg[] = [];
  const reach = Math.min(w, h) * (0.05 + 0.06 * strength);
  const third = Math.PI / 3;

  /** One crystal at x, y; `near` is 1 at the edge and 0 at the frost line. */
  const crystal = (x: number, y: number, near: number) => {
    const r = 1.3 + rand() * (1.4 + 5.6 * near * near);
    const depth = near > 0.62 ? 0 : near > 0.3 ? 1 : 2;
    const turn = rand() * third;
    const t0 = (1 - near) * 0.72 + rand() * 0.08;
    for (let k = 0; k < 6; k++) {
      const a = turn + k * third;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      segs.push({
        x1: x,
        y1: y,
        x2: x + cos * r,
        y2: y + sin * r,
        t0,
        t1: t0 + 0.14,
        depth,
      });
      if (r < 6) continue;
      // the bigger ones get barbs, as a snowflake does
      const bx = x + cos * r * 0.55;
      const by = y + sin * r * 0.55;
      for (const side of [-1, 1]) {
        segs.push({
          x1: bx,
          y1: by,
          x2: bx + Math.cos(a + side * third) * r * 0.36,
          y2: by + Math.sin(a + side * third) * r * 0.36,
          t0: t0 + 0.08,
          t1: t0 + 0.2,
          depth,
        });
      }
    }
  };
  /** How far in from the edge, 0 to 1: nearly all of it hugs the edge. */
  const inward = () => Math.min(-Math.log(1 - rand() * 0.98) / 4, 1);

  // along the four edges
  const around = 2 * (w + h);
  const count = Math.round(around / (strength > 0.6 ? 2.2 : 7));
  for (let i = 0; i < count; i++) {
    const p = rand() * around;
    const far = inward();
    const d = far * reach;
    if (p < w) {
      crystal(p, d, 1 - far);
    } else if (p < w + h) {
      crystal(w - d, p - w, 1 - far);
    } else if (p < 2 * w + h) {
      crystal(p - w - h, h - d, 1 - far);
    } else {
      crystal(d, p - 2 * w - h, 1 - far);
    }
  }
  // and banked up in the corners
  const banked = strength > 0.6 ? 70 : 26;
  for (const [cx, cy] of [[0, 0], [w, 0], [0, h], [w, h]]) {
    for (let i = 0; i < banked; i++) {
      const far = inward();
      const angle = rand() * Math.PI / 2;
      const d = far * reach * 2;
      crystal(
          cx + (cx ? -1 : 1) * Math.cos(angle) * d,
          cy + (cy ? -1 : 1) * Math.sin(angle) * d, 1 - far);
    }
  }

  let end = 0;
  for (const seg of segs) end = Math.max(end, seg.t1);
  for (const seg of segs) {
    seg.t0 /= end;
    seg.t1 /= end;
  }
  return segs;
}

const FROST_ALPHA = [0.56, 0.38, 0.24];
const FROST_WIDTH = [0.9, 0.8, 0.7];

/**
 * Draw the part of the frost that grows between two moments, on top of
 * what is already there (so a frame only strokes what is new).
 */
export function strokeFrost(
    ctx: CanvasRenderingContext2D, segs: FrostSeg[], from: number,
    to: number): void {
  if (to <= from) return;
  // butt ends, so a line drawn a little at a time over many frames comes
  // out no heavier than the same line drawn in one go
  ctx.lineCap = 'butt';
  for (let depth = 0; depth < 3; depth++) {
    ctx.strokeStyle = `rgba(206, 236, 255, ${FROST_ALPHA[depth]})`;
    ctx.lineWidth = FROST_WIDTH[depth];
    ctx.beginPath();
    for (const seg of segs) {
      if (seg.depth !== depth || seg.t0 >= to || seg.t1 <= from) continue;
      const span = seg.t1 - seg.t0;
      const a = span > 0 ? Math.max((from - seg.t0) / span, 0) : 0;
      const b = span > 0 ? Math.min((to - seg.t0) / span, 1) : 1;
      ctx.moveTo(
          seg.x1 + (seg.x2 - seg.x1) * a, seg.y1 + (seg.y2 - seg.y1) * a);
      ctx.lineTo(
          seg.x1 + (seg.x2 - seg.x1) * b, seg.y1 + (seg.y2 - seg.y1) * b);
    }
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------
// The air: snow or rain, and the burst of ice when the number lands
// ---------------------------------------------------------------------

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  sway: number;
  phase: number;
  alpha: number;
}

export interface Shard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  ttl: number;
  size: number;
}

export interface Air {
  w: number;
  h: number;
  rain: boolean;
  flakes: Flake[];
  shards: Shard[];
  clock: number;
}

/** What comes down: snow, rain, or on a warm dry year nothing at all. */
export type Sky = 'snow'|'rain'|'clear';

export function makeAir(w: number, h: number, sky: Sky): Air {
  const rand = seeded(349);
  const flakes: Flake[] = [];
  const rain = sky === 'rain';
  const count = sky === 'clear' ? 0 : rain ? 26 : 34;
  for (let i = 0; i < count; i++) {
    const near = rand();
    flakes.push({
      x: rand() * w,
      y: rand() * h,
      r: rain ? 9 + near * 12 : 0.7 + near * 1.7,
      vy: rain ? 420 + near * 260 : 14 + near * 30,
      sway: 0.4 + rand() * 0.8,
      phase: rand() * Math.PI * 2,
      alpha: rain ? 0.07 + near * 0.11 : 0.22 + near * 0.5,
    });
  }
  return {w, h, rain, flakes, shards: [], clock: 0};
}

/**
 * Move everything on by dt milliseconds and draw it.
 * @param presence 0 to 1, for fading the weather in
 */
export function stepAir(
    ctx: CanvasRenderingContext2D, air: Air, dt: number,
    presence: number): void {
  const {w, h} = air;
  const s = dt / 1000;
  air.clock += s;
  ctx.clearRect(0, 0, w, h);

  if (air.rain) {
    ctx.lineCap = 'round';
    ctx.lineWidth = 1;
    for (const f of air.flakes) {
      f.y += f.vy * s;
      f.x -= f.vy * 0.12 * s;
      if (f.y - f.r > h) {
        f.y = -f.r;
        f.x = Math.random() * (w + 40);
      }
      ctx.strokeStyle = `rgba(160, 215, 255, ${f.alpha * presence})`;
      ctx.beginPath();
      ctx.moveTo(f.x, f.y);
      ctx.lineTo(f.x + f.r * 0.12, f.y - f.r);
      ctx.stroke();
    }
  } else {
    for (const f of air.flakes) {
      f.y += f.vy * s;
      f.x += Math.sin(air.clock * f.sway + f.phase) * 9 * s;
      if (f.y - f.r > h) {
        f.y = -f.r;
        f.x = Math.random() * w;
      }
      ctx.fillStyle = `rgba(232, 246, 255, ${f.alpha * presence})`;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (!air.shards.length) return;
  ctx.lineCap = 'round';
  for (let i = air.shards.length - 1; i >= 0; i--) {
    const p = air.shards[i];
    p.life += dt;
    if (p.life >= p.ttl) {
      air.shards.splice(i, 1);
      continue;
    }
    p.vx *= 1 - 2.2 * s;
    p.vy = p.vy * (1 - 2.2 * s) + 160 * s;
    p.x += p.vx * s;
    p.y += p.vy * s;
    const fade = 1 - p.life / p.ttl;
    const speed = Math.hypot(p.vx, p.vy) || 1;
    ctx.strokeStyle = `rgba(226, 245, 255, ${fade})`;
    ctx.lineWidth = 1.6 * fade + 0.4;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x - p.vx / speed * p.size, p.y - p.vy / speed * p.size);
    ctx.stroke();
  }
}
