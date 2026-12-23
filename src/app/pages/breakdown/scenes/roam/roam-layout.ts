/**
 * The geometry behind Where You Roamed: turning the valley's AOs into
 * points on the stage, and finding room for their names.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** The same "random" numbers every time for the same seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/**
 * A colour as the start of an rgba()/hsla() call, so that a frame can
 * finish it with an alpha: `prefix + 0.4 + ')'`.
 */
export function colorPrefix(color: string): string {
  const fn = /^(hsl|rgb)a?\(\s*([^)]+?)\s*\)$/i.exec(color.trim());
  if (fn) {
    const parts = fn[2].split(',').slice(0, 3).map(p => p.trim());
    if (parts.length === 3) {
      return `${fn[1].toLowerCase()}a(${parts.join(', ')}, `;
    }
  }
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hex) {
    const n = parseInt(hex[1], 16);
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, `;
  }
  return 'rgba(246, 242, 234, ';
}

/**
 * Positions along one axis, redrawn so that the picture is readable rather
 * than to scale:
 * - empty stretches are squeezed: any gap between neighbours wider than
 *   `maxGapShare` of the whole range keeps only `squeeze` of what is over,
 *   so one AO far out of town sits at the edge of the picture instead of
 *   shrinking everything else into a corner;
 * - and the result is blended with an even spacing (`even`, 0 to 1), which
 *   opens up the crowded middle.
 * The order along the axis never changes: what is west stays west.
 * @returns A position for each value, starting from 0
 */
export function compressGaps(
    values: number[], maxGapShare = 0.07, squeeze = 0.18,
    even = 0.3): number[] {
  const order = values.map((v, i) => ({v, i})).sort((a, b) => a.v - b.v);
  const out = values.map(() => 0);
  if (order.length < 2) return out;
  const range = order[order.length - 1].v - order[0].v;
  if (range <= 0) return out;
  const cap = range * maxGapShare;
  const squeezed = [0];
  for (let k = 1; k < order.length; k++) {
    const gap = order[k].v - order[k - 1].v;
    squeezed.push(
        squeezed[k - 1] + (gap > cap ? cap + (gap - cap) * squeeze : gap));
  }
  const total = squeezed[squeezed.length - 1];
  for (let k = 1; k < order.length; k++) {
    const rank = k / (order.length - 1) * total;
    out[order[k].i] = squeezed[k] * (1 - even) + rank * even;
  }
  return out;
}

/**
 * Lay latitude and longitude out inside a box: equirectangular, squeezed
 * where it is empty, and allowed to stretch a little along one axis so a
 * valley that is wider than it is tall still fills a tall stage.
 */
export function fitPoints(
    coords: Array<{lat: number, lng: number}>, area: Box,
    maxStretch = 1.7): Array<{x: number, y: number}> {
  if (!coords.length) return [];
  const meanLat = coords.reduce((sum, c) => sum + c.lat, 0) / coords.length;
  const kx = Math.cos(meanLat * Math.PI / 180);
  const xs = compressGaps(coords.map(c => c.lng * kx));
  const ys = compressGaps(coords.map(c => -c.lat));
  const rx = Math.max(...xs);
  const ry = Math.max(...ys);
  let sx = rx > 0 ? area.w / rx : 0;
  let sy = ry > 0 ? area.h / ry : 0;
  const s = Math.min(sx || sy, sy || sx);
  sx = Math.min(sx, s * maxStretch);
  sy = Math.min(sy, s * maxStretch);
  const left = area.x + (area.w - rx * sx) / 2;
  const top = area.y + (area.h - ry * sy) / 2;
  return coords.map((_, i) => ({x: left + xs[i] * sx, y: top + ys[i] * sy}));
}

/**
 * Ease apart points that would sit on top of each other (two AOs that meet
 * in the same park), keeping them inside the box.
 */
export function spread(
    points: Array<{x: number, y: number, r: number}>, bounds: Box,
    gap = 1.5): void {
  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i];
        const b = points[j];
        const want = (a.r + b.r) * 0.92 + gap;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.sqrt(dx * dx + dy * dy);
        if (dist >= want) continue;
        if (dist < 0.01) {
          // exactly together: pick a direction that is always the same
          const angle = (i * 7 + j * 13) % 6;
          dx = Math.cos(angle);
          dy = Math.sin(angle);
          dist = 1;
        }
        // the smaller one gives way more
        const push = (want - dist) / dist;
        const shareA = b.r / (a.r + b.r);
        a.x -= dx * push * shareA;
        a.y -= dy * push * shareA;
        b.x += dx * push * (1 - shareA);
        b.y += dy * push * (1 - shareA);
        moved = true;
      }
    }
    for (const p of points) {
      p.x = Math.min(Math.max(p.x, bounds.x + p.r), bounds.x + bounds.w - p.r);
      p.y = Math.min(Math.max(p.y, bounds.y + p.r), bounds.y + bounds.h - p.r);
    }
    if (!moved) break;
  }
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function overlapAll(box: Box, obstacles: Box[]): number {
  let sum = 0;
  for (const o of obstacles) sum += overlap(box, o);
  return sum;
}

function keepInside(box: Box, bounds: Box): Box {
  return {
    x: Math.min(Math.max(box.x, bounds.x), bounds.x + bounds.w - box.w),
    y: Math.min(Math.max(box.y, bounds.y), bounds.y + bounds.h - box.h),
    w: box.w,
    h: box.h,
  };
}

function inside(box: Box, bounds: Box): boolean {
  return box.x >= bounds.x && box.y >= bounds.y &&
      box.x + box.w <= bounds.x + bounds.w &&
      box.y + box.h <= bounds.y + bounds.h;
}

/**
 * Find room for a name beside a star: right, left, under, over, the
 * corners, then the same a little farther out. The first spot that touches
 * nothing wins.
 * @param force Take the least bad spot when none is clear
 * @returns Where it goes, or null when there is no room and it isn't forced
 */
export function placeBeside(
    star: {x: number, y: number, r: number}, w: number, h: number,
    obstacles: Box[], bounds: Box, force: boolean): Box|null {
  const {x, y, r} = star;
  const spots: Box[] = [];
  for (const g of [4, 10, 17]) {
    const d = (r + g) * 0.72;
    spots.push(
        {x: x + r + g, y: y - h / 2, w, h},
        {x: x - r - g - w, y: y - h / 2, w, h},
        {x: x - w / 2, y: y + r + g - 1, w, h},
        {x: x - w / 2, y: y - r - g - h + 1, w, h},
        {x: x + d, y: y + d - 2, w, h},
        {x: x + d, y: y - d - h + 2, w, h},
        {x: x - d - w, y: y + d - 2, w, h},
        {x: x - d - w, y: y - d - h + 2, w, h},
    );
  }
  let best: Box|null = null;
  let bestCost = Infinity;
  for (let i = 0; i < spots.length; i++) {
    const fits = inside(spots[i], bounds);
    if (!fits && !force) continue;
    const spot = fits ? spots[i] : keepInside(spots[i], bounds);
    // a spot that had to be pushed back in may now sit on its own star
    const own = fits ? 0 : overlap(spot, {x: x - r, y: y - r, w: r * 2, h: r * 2});
    const cost = overlapAll(spot, obstacles) + own * 2;
    if (cost === 0) return spot;
    // later spots are farther from the star: only take one if clearly better
    if (cost + i * 0.5 < bestCost) {
      bestCost = cost + i * 0.5;
      best = spot;
    }
  }
  return force ? best : null;
}

/**
 * Find room for a region's name near the middle of its AOs.
 * @returns Where it goes, or null when it would sit on something
 */
export function placeNear(
    cx: number, cy: number, w: number, h: number, obstacles: Box[],
    bounds: Box): Box|null {
  const offsets = [
    [0, 0], [0, -20], [0, 20], [0, -36], [0, 36], [-34, -20], [34, -20],
    [-34, 20], [34, 20], [-60, 0], [60, 0], [0, -54], [0, 54], [-60, -36],
    [60, -36], [-60, 36], [60, 36],
  ];
  for (const [dx, dy] of offsets) {
    const spot = keepInside({x: cx - w / 2 + dx, y: cy - h / 2 + dy, w, h}, bounds);
    if (overlapAll(spot, obstacles) === 0) return spot;
  }
  return null;
}

let measurer: CanvasRenderingContext2D|null = null;

/**
 * How wide a line of capitals in the condensed display face will be,
 * tracking included. Measured when the face has loaded; before that a
 * canvas would measure the fallback face, which is far wider, so it is
 * worked out from the face's average capital instead.
 */
export function textWidth(
    text: string, font: string, sizePx: number,
    letterSpacingPx: number): number {
  const tracking = letterSpacingPx * text.length;
  const estimate = text.length * sizePx * 0.47;
  const fonts = (document as any).fonts;
  let loaded = false;
  try {
    loaded = !!fonts && fonts.check(font);
  } catch (e) {
    loaded = false;
  }
  if (!loaded) return estimate + tracking;
  if (!measurer) measurer = document.createElement('canvas').getContext('2d');
  if (!measurer) return estimate + tracking;
  measurer.font = font;
  return measurer.measureText(text).width + tracking;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
