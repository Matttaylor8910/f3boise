import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {REGION, REGION_LABELS} from '../../../../../../constants';
import {milesBetween} from '../../../../util/geo';
import {ease, fitCanvas, loop, reducedMotion} from '../motion';
import {BreakdownScene} from '../scene';

import {Box, clamp01, colorPrefix, fitPoints, hashString, median, placeBeside, placeNear, seededRandom, spread, textWidth} from './roam-layout';

/** One AO on the map. Positions are relative to the map's own box. */
interface Star {
  key: string;
  name: string;
  /** Its colour, ready for an alpha: see colorPrefix. */
  c: string;
  color: string;
  region?: REGION;
  posts: number;
  visited: boolean;
  home: boolean;
  /** Its place among the nearest he hasn't been to (a lone flag), or -1. */
  invite: number;
  x: number;
  y: number;
  r: number;
  /** When it joins the dim sky, and when it lights; ms into the scene. */
  skyAt: number;
  litAt: number;
  /** What the count reads once it has lit. */
  count: number;
  phase: number;
}

interface MapLabel {
  key: string;
  name: string;
  /**
   * The edge of the name that faces its star, and which edge that is: the
   * name is hung from there, so it sits tight against the star however
   * wide the text turns out to be.
   */
  x: number;
  y: number;
  shift: '0'|'-50%'|'-100%';
  home: boolean;
  invite: boolean;
  color: string|null;
}

interface RegionMark {
  label: string;
  x: number;
  y: number;
  visited: boolean;
}

interface NearAo {
  key: string;
  name: string;
  color: string;
  miles: string;
}

const TAU = Math.PI * 2;
/** The dim sky has faded in. */
const SKY_MS = 900;
/** His first AO lights, and the tracing takes this long at most. */
const ROUTE_AT = 800;
const ROUTE_MS = 2800;
const SEGMENT_MAX_MS = 650;
/** With one AO: it blazes, then the lines go out to the nearest ones. */
const BLAZE_AT = 900;
const INVITE_AT = 2300;
const INVITE_LINE_MS = 450;
/** "Time" for a picture that doesn't move: everything has landed. */
const STILL = 1e9;

const LABEL_FONT = '600 11px "Barlow Condensed", "Arial Narrow", sans-serif';
const HOME_FONT = '700 14px "Barlow Condensed", "Arial Narrow", sans-serif';
const REGION_FONT = '700 12px "Barlow Condensed", "Arial Narrow", sans-serif';

const COUNT_WORDS = ['No', 'One', 'Two', 'Three'];

/**
 * Where You Roamed: the valley's AOs as a night sky, with the ones he
 * posted at lit and his way between them traced like a constellation.
 * A man with a single AO gets his one star blazing, and the nearest ones
 * he hasn't been to yet pointed out.
 */
@Component({
  selector: 'app-bb-roam',
  templateUrl: './roam.scene.html',
  styleUrls: ['./roam.scene.scss'],
})
export class RoamScene extends BreakdownScene implements OnInit, AfterViewInit {
  @ViewChild('sky') private skyRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('map') private mapRef!: ElementRef<HTMLElement>;
  @ViewChild('count') private countRef?: ElementRef<HTMLElement>;

  /** Fewer than two of his AOs can be drawn: there is no route. */
  solo = false;
  /** The headline is "13 of 29 AOs" (otherwise a sentence). */
  showCount = true;
  title = '';
  aosCount = 0;
  totalAos = 0;
  regions: Array<{label: string, posts: number}> = [];
  regionLine = '';
  allFour = false;
  spanMiles = 0;
  /** AOs left to find, when it is only a few. */
  leftToFind = -1;
  /** The chip for AOs of his that have no place on a map. */
  offMap = '';
  /** A lone flag: what the sentence under the map says, and who's near. */
  soloLead = '';
  soloHome = '';
  soloHomeColor = '';
  soloTail = '';
  near: NearAo[] = [];
  /** For a screen reader: the map, in words. */
  inWords = '';
  factsDelay = '0ms';

  labels: MapLabel[] = [];
  regionMarks: RegionMark[] = [];

  private stars: Star[] = [];
  /** His located AOs in the order he first got to each. */
  private stops: Star[] = [];
  private homeStar: Star|null = null;
  private segmentMs = 0;
  private routeEnd = 0;
  private dust: Array<{
    x: number,
    y: number,
    r: number,
    a: number,
    speed: number,
    phase: number,
  }> = [];

  private ctx: CanvasRenderingContext2D|null = null;
  private w = 0;
  private h = 0;
  private ox = 0;
  private oy = 0;
  private now = 0;
  private still = false;
  private shownCount = -1;
  private labelEls = new Map<string, HTMLElement>();
  private labelOn = new Map<string, boolean>();

  constructor(
      private readonly host: ElementRef<HTMLElement>,
      private readonly cdr: ChangeDetectorRef) {
    super();
  }

  ngOnInit(): void {
    const data = this.data;
    const map = data.map;
    const random = seededRandom(hashString(data.pax.name + data.year));

    this.stars = map.aos.map(ao => ({
      key: ao.key,
      name: ao.name,
      c: colorPrefix(ao.color),
      color: ao.color,
      region: ao.region,
      posts: ao.posts,
      visited: ao.visited,
      home: false,
      invite: -1,
      x: 0,
      y: 0,
      r: 2,
      skyAt: 0,
      litAt: Infinity,
      count: 0,
      phase: random() * TAU,
    }));
    const byKey = new Map(this.stars.map(s => [s.key, s] as [string, Star]));
    const visited = this.stars.filter(s => s.visited)
        .sort((a, b) => b.posts - a.posts);

    // The order he got to them. Anything he posted at that the route
    // doesn't mention goes on the end, so nothing of his stays dark.
    const stops: Star[] = [];
    const offMap: string[] = [];
    map.route.forEach((stop, index) => {
      const star = byKey.get(stop.key);
      if (star && star.visited) {
        if (stops.indexOf(star) < 0) {
          star.count = index + 1;
          stops.push(star);
        }
      } else if (!star) {
        offMap.push(stop.name);
      }
    });
    for (const star of visited) {
      if (stops.indexOf(star) < 0) stops.push(star);
    }
    this.stops = stops;
    this.solo = stops.length < 2;

    this.aosCount = data.totals.aos;
    this.totalAos = Math.max(map.totalAos, data.totals.aos);
    if (stops.length) stops[stops.length - 1].count = this.aosCount;
    for (let i = 1; i < stops.length; i++) {
      stops[i].count = Math.max(stops[i].count, stops[i - 1].count);
    }

    const home = byKey.get(data.home.key);
    this.homeStar = home && home.visited ? home : visited[0] ?? null;
    if (this.homeStar) this.homeStar.home = true;

    this.offMap = this.offMapChip(offMap);
    this.regions = map.regionsVisited.map(r => ({label: r.label, posts: r.posts}));
    this.inWords = 'You posted at ' +
        data.aos.map(ao => `${ao.name} (${ao.posts})`).join(', ') + '.';

    if (this.solo) {
      this.setUpSolo();
    } else {
      this.setUpRoute();
    }
  }

  private setUpRoute(): void {
    const stops = this.stops;
    this.segmentMs = Math.min(SEGMENT_MAX_MS, ROUTE_MS / (stops.length - 1));
    stops.forEach((star, i) => star.litAt = ROUTE_AT + i * this.segmentMs);
    this.routeEnd = ROUTE_AT + (stops.length - 1) * this.segmentMs;
    this.factsDelay = `${Math.round(this.routeEnd - 250)}ms`;

    const regions = this.regions.length;
    this.allFour = regions >= 4;
    this.regionLine = regions >= 4 ? 'All four regions.' :
        regions === 3 ? 'Three of the four regions.' :
        regions === 2 ? 'Two regions.' :
        regions === 1 ? `All in ${this.regions[0].label} country.` : '';
    const span = Math.round(this.data.map.spanMiles);
    this.spanMiles = span > 5 ? span : 0;
    const left = this.totalAos - this.aosCount;
    this.leftToFind = left <= 4 ? left : -1;
  }

  private setUpSolo(): void {
    const data = this.data;
    const home = this.homeStar;
    this.showCount = data.totals.aos > 1;
    this.factsDelay = `${INVITE_AT - 500}ms`;
    const posts = data.totals.posts;

    if (!home) {
      // everything he posted at moves around: there is no star to light
      this.title = 'A flag on the move.';
      this.soloLead = `${data.home.name} never meets in the same place ` +
          'twice, so it has no star. The whole valley is out there.';
      return;
    }
    home.litAt = BLAZE_AT;
    home.count = this.aosCount;
    this.title = posts > 1 ? 'One flag, planted deep.' : 'One flag, planted.';
    this.soloHome = home.name;
    this.soloHomeColor = home.color;
    this.soloLead = home.posts <= 1 ? 'Your first flag is planted at' :
        home.posts === 2 ? 'Both of your posts were at' :
        home.posts === posts ? `All ${posts} of your posts were at` :
                               'Your flag is planted at';

    const here = this.data.map.aos.find(ao => ao.key === home.key)!.coords;
    const nearest = this.data.map.aos.filter(ao => !ao.visited)
        .map(ao => ({ao, miles: milesBetween(here, ao.coords)}))
        .sort((a, b) => a.miles - b.miles)
        .slice(0, 3);
    this.near = nearest.map(({ao, miles}) => ({
      key: ao.key,
      name: ao.name,
      color: ao.color,
      miles: miles < 9.95 ? miles.toFixed(1) : String(Math.round(miles)),
    }));
    nearest.forEach(({ao}, i) => {
      const star = this.stars.find(s => s.key === ao.key);
      if (!star) return;
      star.invite = i;
      star.litAt = INVITE_AT + i * 320 + INVITE_LINE_MS;
    });
    const n = this.near.length;
    this.soloTail = n === 0 ? '' :
        n === 1 ? 'One more flag is close by:' :
                  `${COUNT_WORDS[n]} more flags are close by:`;
  }

  /** "+ Black Ops, wherever it was" */
  private offMapChip(names: string[]): string {
    if (!names.length) return '';
    // Black Ops first: it is the one everybody knows has no home
    const sorted = names.slice().sort(
        (a, b) => Number(/black ops/i.test(b)) - Number(/black ops/i.test(a)));
    const first = sorted[0];
    if (sorted.length === 1) {
      return /black ops/i.test(first) ? `+ ${first}, wherever it was` :
                                        `+ ${first}, off the map`;
    }
    if (sorted.length === 2 && first.length + sorted[1].length <= 26) {
      return `+ ${first} & ${sorted[1]}, off the map`;
    }
    return `+ ${first} and ${sorted.length - 1} more, off the map`;
  }

  ngAfterViewInit(): void {
    this.still = reducedMotion();
    this.layout();
    this.cdr.detectChanges();
    this.collectLabels();

    if (this.still) {
      this.draw(STILL);
    } else {
      this.draw(0);
      this.cleanup(loop((_, elapsed) => this.draw(elapsed)));
    }

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        const el = this.host.nativeElement;
        if (el.clientWidth === this.w && el.clientHeight === this.h) return;
        this.layout();
        this.cdr.detectChanges();
        this.collectLabels();
        if (this.still) this.draw(STILL);
      });
      observer.observe(this.host.nativeElement);
      this.cleanup(() => observer.disconnect());
    }
  }

  // -------------------------------------------------------------------
  // Layout: where every star and every name goes
  // -------------------------------------------------------------------

  private layout(): void {
    const host = this.host.nativeElement;
    const mapEl = this.mapRef.nativeElement;
    const canvas = this.skyRef.nativeElement;
    // Layout sizes, not getBoundingClientRect: the scene is still scaling
    // in when this first runs.
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    this.w = w;
    this.h = h;
    const {ctx} = fitCanvas(canvas);
    ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
    this.ctx = ctx;
    this.ox = mapEl.offsetLeft;
    this.oy = mapEl.offsetTop;
    const mw = mapEl.offsetWidth;
    const mh = mapEl.offsetHeight;
    const k = Math.min(Math.max(w / 390, 0.85), 1.15);

    if (!this.dust.length) {
      const random = seededRandom(hashString(this.data.pax.name) + 7);
      for (let i = 0; i < 90; i++) {
        this.dust.push({
          x: random(),
          y: random() * 0.9,
          r: 0.35 + random() * 0.75,
          a: 0.1 + random() * 0.28,
          speed: 0.0006 + random() * 0.0016,
          phase: random() * TAU,
        });
      }
    }

    const stars = this.stars;
    const most = Math.max(1, ...stars.map(s => s.visited ? s.posts : 0));
    for (const s of stars) {
      s.r = !s.visited ? 2 :
          this.solo ? 8 * k :
                      (3 + 7 * Math.pow(s.posts / most, 0.6)) * k;
    }

    const padX = 34 * k;
    const padY = 24;
    const points = fitPoints(
        this.data.map.aos.map(ao => ao.coords),
        // a lone star throws wide rings: keep them off the words below
        {x: padX, y: padY, w: mw - padX * 2, h: mh - padY * (this.solo ? 3 : 2)});
    stars.forEach((s, i) => {
      s.x = points[i].x;
      s.y = points[i].y;
    });
    spread(stars, {x: 10, y: 8, w: mw - 20, h: mh - 16});
    for (const s of stars) s.skyAt = 80 + (s.x / mw) * 500;

    // Names. The ones that matter most get first pick of the room.
    const bounds: Box = {x: 6, y: 0, w: mw - 12, h: mh};
    const obstacles: Box[] = stars.map(s => {
      const r = s.visited || s.invite >= 0 ? s.r + 1.5 : 3;
      return {x: s.x - r, y: s.y - r, w: r * 2, h: r * 2};
    });
    const home = this.homeStar;
    if (this.solo && home) {
      // keep the names off the dotted lines out to the nearest AOs
      for (const s of stars) {
        if (s.invite < 0) continue;
        for (let step = 1; step < 6; step++) {
          const x = home.x + (s.x - home.x) * step / 6;
          const y = home.y + (s.y - home.y) * step / 6;
          obstacles.push({x: x - 3, y: y - 3, w: 6, h: 6});
        }
      }
    }
    const wanted = this.solo ?
        stars.filter(s => s.home || s.invite >= 0)
            .sort((a, b) => Number(b.home) - Number(a.home) ||
                      a.invite - b.invite) :
        stars.filter(s => s.visited)
            .sort((a, b) => Number(b.home) - Number(a.home) ||
                      b.posts - a.posts);
    const labels: MapLabel[] = [];
    wanted.forEach((s, rank) => {
      const font = s.home ? HOME_FONT : LABEL_FONT;
      const size = s.home ? 14 : 11;
      const text = s.name.toUpperCase();
      const tw = Math.ceil(textWidth(text, font, size, size * 0.05) * 1.04) + 2;
      const anchor = {x: s.x, y: s.y, r: s.invite >= 0 ? 7 : s.r};
      const spot = placeBeside(
          anchor, tw, size + 1, obstacles, bounds, this.solo || rank < 3);
      if (!spot) return;
      obstacles.push({x: spot.x - 2, y: spot.y - 1, w: spot.w + 4, h: spot.h + 2});
      const middle = spot.x + spot.w / 2;
      const side = middle < s.x - 3 ? -1 : middle > s.x + 3 ? 1 : 0;
      labels.push({
        key: s.key,
        name: s.name,
        x: Math.round(
            side < 0 ? spot.x + spot.w - 1 : side > 0 ? spot.x + 1 : middle),
        y: Math.round(spot.y * 2) / 2,
        shift: side < 0 ? '-100%' : side > 0 ? '0' : '-50%',
        home: s.home,
        invite: s.invite >= 0,
        color: s.home ? s.color : null,
      });
    });
    this.labels = labels;

    // The regions' names, faint, wherever their AOs gather and there is room
    const visitedRegions = new Set(this.data.map.regionsVisited.map(r => r.region));
    const marks: RegionMark[] = [];
    const regions = [
      REGION.CITY_OF_TREES, REGION.HIGH_DESERT, REGION.SETTLERS, REGION.CANYON
    ];
    for (const region of regions) {
      const members = stars.filter(s => s.region === region);
      if (members.length < 2) continue;
      const label = REGION_LABELS[region];
      const tw = Math.ceil(
          textWidth(label.toUpperCase(), REGION_FONT, 12, 12 * 0.26) * 1.04);
      const spot = placeNear(
          median(members.map(s => s.x)), median(members.map(s => s.y)), tw, 13,
          obstacles, {x: 10, y: 2, w: mw - 20, h: mh - 4});
      if (!spot) continue;
      obstacles.push({x: spot.x - 4, y: spot.y - 3, w: spot.w + 8, h: spot.h + 6});
      marks.push({
        label,
        x: Math.round(spot.x),
        y: Math.round(spot.y),
        visited: visitedRegions.has(region),
      });
    }
    this.regionMarks = marks;
  }

  private collectLabels(): void {
    this.labelEls.clear();
    this.labelOn.clear();
    const els = this.mapRef.nativeElement.querySelectorAll<HTMLElement>(
        '[data-key]');
    for (let i = 0; i < els.length; i++) {
      this.labelEls.set(els[i].getAttribute('data-key') ?? '', els[i]);
    }
    this.syncDom(this.still ? STILL : this.now);
  }

  trackKey(_: number, item: {key: string}): string {
    return item.key;
  }

  trackLabel(_: number, item: {label: string}): string {
    return item.label;
  }

  // -------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------

  private draw(t: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.now = t;
    const still = t >= STILL;
    ctx.clearRect(0, 0, this.w, this.h);

    // The far sky: dust that isn't anybody's AO
    const skyIn = clamp01(t / SKY_MS);
    ctx.fillStyle = '#dfe8ff';
    for (const d of this.dust) {
      const twinkle = still ? 0.85 : 0.7 + 0.3 * Math.sin(t * d.speed + d.phase);
      ctx.globalAlpha = d.a * skyIn * twinkle;
      ctx.beginPath();
      ctx.arc(d.x * this.w, d.y * this.h, d.r, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.save();
    ctx.translate(this.ox, this.oy);
    if (this.solo) {
      this.drawInvites(ctx, t, still);
    } else {
      this.drawRoute(ctx, t, still);
    }
    for (const s of this.stars) {
      if (s.invite >= 0 || !(t >= s.litAt)) this.drawDim(ctx, s, t, still);
    }
    ctx.globalCompositeOperation = 'lighter';
    for (const s of this.stars) {
      if (s.invite < 0 && t >= s.litAt) this.drawGlow(ctx, s, t, still);
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const s of this.stars) {
      if (s.invite < 0 && t >= s.litAt) this.drawCore(ctx, s, t, still);
    }
    ctx.restore();

    this.syncDom(t);
  }

  /** A star nobody has lit: an AO he hasn't been to, or hasn't got to yet. */
  private drawDim(
      ctx: CanvasRenderingContext2D, s: Star, t: number, still: boolean): void {
    const seen = clamp01((t - s.skyAt) / 450);
    if (seen <= 0) return;
    const twinkle = still ? 0.85 : 0.75 + 0.25 * Math.sin(t / 700 + s.phase);
    const invited = s.invite >= 0 && t >= s.litAt;
    // a breath of its own colour, so it is an AO and not just dust
    ctx.fillStyle = s.c + (invited ? 0.16 : 0.08) * seen + ')';
    ctx.beginPath();
    ctx.arc(s.x, s.y, 4.5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = invited ? s.c + '0.95)' :
                              `rgba(206, 216, 236, ${0.6 * seen * twinkle})`;
    ctx.beginPath();
    ctx.arc(s.x, s.y, invited ? 2.6 : 1.6, 0, TAU);
    ctx.fill();
  }

  private drawGlow(
      ctx: CanvasRenderingContext2D, s: Star, t: number, still: boolean): void {
    const k = still ? 1 : clamp01((t - s.litAt) / 700);
    const breathe = still ? 1 : 1 + 0.07 * Math.sin(t / 1100 + s.phase);
    const big = s.home ? (this.solo ? 8 : 4.6) : 3.8;
    const radius = s.r * big * breathe * (0.35 + 0.65 * ease.outCubic(k));
    const glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, radius);
    const heat = s.home && this.solo ? 1.3 : 1;
    glow.addColorStop(0, s.c + Math.min(1, 0.62 * heat) * k + ')');
    glow.addColorStop(0.32, s.c + 0.2 * heat * k + ')');
    glow.addColorStop(1, s.c + '0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(s.x, s.y, radius, 0, TAU);
    ctx.fill();

    // The moment it catches: a ring thrown outwards
    if (k < 1) {
      const reach = s.home ? (this.solo ? 70 : 38) : 20;
      ctx.strokeStyle = s.c + (1 - k) * 0.9 + ')';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r + reach * ease.outCubic(k), 0, TAU);
      ctx.stroke();
      if (s.home && this.solo) {
        const burst = s.r * 9 * ease.outCubic(k);
        const flash = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, burst);
        flash.addColorStop(0, `rgba(255, 255, 255, ${(1 - k) * 0.8})`);
        flash.addColorStop(1, s.c + '0)');
        ctx.fillStyle = flash;
        ctx.beginPath();
        ctx.arc(s.x, s.y, burst, 0, TAU);
        ctx.fill();
      }
    }

    if (!s.home) return;
    // Home: rays like a star through a lens, and a slow pulse
    const since = t - (this.solo ? s.litAt + 150 : this.routeEnd);
    const on = still ? 1 : ease.outCubic(clamp01(since / 900));
    if (on <= 0) return;
    const flicker = still ? 1 : 0.88 + 0.12 * Math.sin(t / 900);
    const reach = s.r * (this.solo ? 7.5 : 4.4) * on * flicker;
    this.ray(ctx, s, reach, 0, 0.85 * on);
    this.ray(ctx, s, reach * 0.82, Math.PI / 2, 0.85 * on);
    if (this.solo) {
      this.ray(ctx, s, reach * 0.42, Math.PI / 4, 0.5 * on);
      this.ray(ctx, s, reach * 0.42, -Math.PI / 4, 0.5 * on);
    }
    ctx.lineWidth = 1.4;
    if (still) {
      ctx.strokeStyle = s.c + '0.4)';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r + 9, 0, TAU);
      ctx.stroke();
      return;
    }
    const period = 2800;
    const far = this.solo ? 46 : 30;
    for (let ring = 0; ring < 2; ring++) {
      const at = since / period - ring / 2;
      if (at < 0) continue;
      const p = at % 1;
      ctx.strokeStyle = s.c + Math.pow(1 - p, 2) * 0.6 + ')';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r + 3 + far * ease.outCubic(p), 0, TAU);
      ctx.stroke();
    }
  }

  private ray(
      ctx: CanvasRenderingContext2D, s: Star, reach: number, angle: number,
      alpha: number): void {
    const dx = Math.cos(angle) * reach;
    const dy = Math.sin(angle) * reach;
    const beam = ctx.createLinearGradient(s.x - dx, s.y - dy, s.x + dx, s.y + dy);
    beam.addColorStop(0, s.c + '0)');
    beam.addColorStop(0.5, `rgba(255, 255, 255, ${alpha})`);
    beam.addColorStop(1, s.c + '0)');
    ctx.strokeStyle = beam;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(s.x - dx, s.y - dy);
    ctx.lineTo(s.x + dx, s.y + dy);
    ctx.stroke();
  }

  private drawCore(
      ctx: CanvasRenderingContext2D, s: Star, t: number, still: boolean): void {
    const k = still ? 1 : clamp01((t - s.litAt) / 600);
    const r = Math.max(0.1, s.r * ease.outBack(k));
    const core = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
    core.addColorStop(0, '#ffffff');
    core.addColorStop(0.3, '#ffffff');
    core.addColorStop(0.75, s.c + '1)');
    core.addColorStop(1, s.c + '0.85)');
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, TAU);
    ctx.fill();
  }

  /** His way from each AO to the next, drawn as he got to them. */
  private drawRoute(
      ctx: CanvasRenderingContext2D, t: number, still: boolean): void {
    const stops = this.stops;
    const bright = Math.min(Math.max(0.98 - stops.length * 0.018, 0.5), 0.85);
    ctx.lineCap = 'round';
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i];
      const b = stops[i + 1];
      const p = still ? 1 : clamp01((t - a.litAt) / this.segmentMs);
      if (p <= 0) break;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const clearA = a.r + 3;
      const clearB = b.r + 3;
      if (dist < clearA + clearB + 2) continue;
      const ux = dx / dist;
      const uy = dy / dist;
      const x1 = a.x + ux * clearA;
      const y1 = a.y + uy * clearA;
      const x2 = b.x - ux * clearB;
      const y2 = b.y - uy * clearB;
      const hx = x1 + (x2 - x1) * p;
      const hy = y1 + (y2 - y1) * p;
      // bright while it is being drawn, then it settles back
      const settle = still ? 0.62 : 1 - 0.38 * clamp01((t - b.litAt) / 1200);
      const alpha = bright * settle;
      const line = ctx.createLinearGradient(x1, y1, x2, y2);
      line.addColorStop(0, a.c + alpha + ')');
      line.addColorStop(1, b.c + alpha + ')');
      ctx.strokeStyle = line;
      ctx.globalAlpha = 0.22;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      if (p < 1) {
        // the spark at the head of the line
        const spark = ctx.createRadialGradient(hx, hy, 0, hx, hy, 9);
        spark.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
        spark.addColorStop(0.25, b.c + '0.6)');
        spark.addColorStop(1, b.c + '0)');
        ctx.fillStyle = spark;
        ctx.beginPath();
        ctx.arc(hx, hy, 9, 0, TAU);
        ctx.fill();
      }
    }
  }

  /** One flag: dotted lines out to the nearest AOs he hasn't been to. */
  private drawInvites(
      ctx: CanvasRenderingContext2D, t: number, still: boolean): void {
    const home = this.homeStar;
    if (!home) return;
    for (const s of this.stars) {
      if (s.invite < 0) continue;
      const p = still ? 1 :
          ease.outCubic(clamp01((t - (s.litAt - INVITE_LINE_MS)) / INVITE_LINE_MS));
      if (p <= 0) continue;
      const dx = s.x - home.x;
      const dy = s.y - home.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const from = home.r + 4;
      const to = dist - 9;
      if (to > from) {
        const reach = from + (to - from) * p;
        ctx.strokeStyle = 'rgba(246, 242, 234, 0.5)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([1.5, 4]);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(home.x + dx / dist * from, home.y + dy / dist * from);
        ctx.lineTo(home.x + dx / dist * reach, home.y + dy / dist * reach);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const k = still ? 1 : clamp01((t - s.litAt) / 500);
      if (k <= 0) continue;
      const breathe = still ? 1 : 1 + 0.08 * Math.sin(t / 800 + s.phase);
      ctx.strokeStyle = s.c + 0.9 * k + ')';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(s.x, s.y, Math.max(0.1, 6.5 * ease.outBack(k) * breathe), 0, TAU);
      ctx.stroke();
    }
  }

  /** What the frame changes outside the canvas: the count, and the names. */
  private syncDom(t: number): void {
    for (const s of this.stars) {
      const el = this.labelEls.get(s.key);
      if (!el) continue;
      const on = t >= s.litAt + 80;
      if (this.labelOn.get(s.key) === on) continue;
      this.labelOn.set(s.key, on);
      el.classList.toggle('on', on);
    }

    const el = this.countRef?.nativeElement;
    if (!el) return;
    let count = 0;
    for (const s of this.stops) {
      if (t >= s.litAt) count = s.count;
    }
    if (this.solo) count = this.aosCount;
    if (count === this.shownCount) return;
    const first = this.shownCount < 0;
    this.shownCount = count;
    el.textContent = String(count);
    if (!first && t < STILL && typeof el.animate === 'function') {
      el.animate(
          [{transform: 'scale(1.09)'}, {transform: 'scale(1)'}],
          {duration: 220, easing: 'ease-out'});
    }
  }
}
