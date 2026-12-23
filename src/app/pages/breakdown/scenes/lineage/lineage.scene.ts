import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, OnInit, ViewChild} from '@angular/core';

import {BreakdownLineage, BreakdownPerson, BreakdownRecruit} from '../../data/breakdown-data';
import {countUp, plural, reducedMotion} from '../motion';
import {BreakdownScene} from '../scene';

type NodeKind = 'origin'|'ancestor'|'gap'|'me'|'recruit'|'more'|'empty';

/** One thing hung on the tree: a face, or a chip standing in for some. */
export interface TreeNode {
  key: string;
  kind: NodeKind;
  /** The middle of it, in px from the tree's top left. */
  x: number;
  y: number;
  /** How wide its face is. */
  d: number;
  /** When it pops in, ms after the scene appears. */
  delay: number;
  /** Where its words go. */
  side: 'left'|'right'|'below';
  /** The most room those words may take. */
  maxW: number;
  person: BreakdownPerson|null;
  name: string;
  sub: string;
  /** A recruit whose first post was this year. */
  fresh: boolean;
  /** A recruit who didn't post this year. */
  dim: boolean;
  /** The man who brought him out. */
  lead: boolean;
  /** A name long enough to want smaller type. */
  long: boolean;
}

/** A line from one generation to the next. */
export interface Branch {
  key: string;
  d: string;
  delay: number;
  dur: number;
  width: number;
  stroke: string;
  /** When the light that runs down the tree first reaches it. */
  pulse: number;
  /** The dotted one to the empty spot: fades in, isn't drawn. */
  ghost: boolean;
}

interface Slot {
  recruit: BreakdownRecruit|null;
  /** For the chip that stands for the rest: how many. */
  more: number;
}

interface Row {
  kind: 'origin'|'ancestor'|'gap'|'me'|'recruits'|'empty';
  /** Room above it and its own height: both stretch with the stage. */
  gap: number;
  h: number;
  /** Room under it for words, which doesn't stretch. */
  below: number;
  /** Which ancestor, or how many a gap stands for. */
  index: number;
  slots: Slot[];
}

const clamp = (n: number, lo: number, hi: number) =>
    Math.min(Math.max(n, lo), hi);

/** How long the light takes to run one branch, and to come round again. */
const PULSE_STEP = 520;

/**
 * Your F3 family: the men above him in the region's family tree, him, and
 * the men he brought out, drawn as a tree that grows down the stage.
 *
 * The tree is laid out in px from the size of its own box (and again if
 * that changes), so that it can choose what fits: a long line of ancestors
 * folds its middle into a "+3" link, and a big brood shows its first seven
 * faces and a chip for the rest.
 */
@Component({
  selector: 'app-bb-lineage',
  templateUrl: './lineage.scene.html',
  styleUrls: ['./lineage.scene.scss'],
})
export class LineageScene extends BreakdownScene implements OnInit,
                                                            AfterViewInit {
  @ViewChild('tree') private tree?: ElementRef<HTMLElement>;
  @ViewChild('count') private count?: ElementRef<HTMLElement>;

  lin!: BreakdownLineage;
  /** The man who brought him out, or null. */
  parent: BreakdownPerson|null = null;
  hasRecruits = false;
  descendants = 0;
  /** "men trace" */
  traceWords = '';
  /** "201 times", or '' when his branch didn't post. */
  branchPosts = '';
  /** "2 new men", or ''. */
  newMen = '';
  /** A last, smaller line under the rest. */
  footnote = '';
  nextYear = 0;

  width = 0;
  height = 0;
  nodes: TreeNode[] = [];
  branches: Branch[] = [];
  me: TreeNode|null = null;
  /** The middle of his face, from the scene's top left. */
  glowX = 0;
  glowY = 0;
  footDelay = 3600;
  /** A short stage: the last line gives its room to the tree. */
  short = false;

  constructor(
      private readonly cdr: ChangeDetectorRef,
      private readonly host: ElementRef<HTMLElement>) {
    super();
  }

  ngOnInit(): void {
    const lin = this.lin = this.data.lineage;
    const ancestors = lin.ancestors;
    this.parent = ancestors.length ? ancestors[ancestors.length - 1] : null;
    this.hasRecruits = lin.recruits.length > 0;
    this.descendants = Math.max(lin.descendants, lin.recruits.length);
    this.traceWords = this.descendants === 1 ? 'man traces' : 'men trace';
    this.branchPosts =
        lin.descendantPosts > 0 ? plural(lin.descendantPosts, 'time') : '';
    const fresh = lin.recruits.filter(r => r.newThisYear).length;
    this.newMen = fresh ? plural(fresh, 'new man', 'new men') : '';
    this.nextYear = this.data.year + 1;

    if (this.hasRecruits) {
      this.footnote = this.parent ?
          `${this.parent.displayName} brought you out. You paid it forward.` :
          'This line starts with you.';
    } else if (ancestors.length > 1) {
      this.footnote = `You're ${ancestors.length + 1} generations down from ${
          ancestors[0].displayName}.`;
    } else {
      this.footnote = 'Every branch starts with one headlock.';
    }
  }

  ngAfterViewInit(): void {
    const el = this.tree?.nativeElement;
    if (!el) return;
    this.measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => this.measure());
      observer.observe(el);
      this.cleanup(() => observer.disconnect());
    }
    const count = this.count?.nativeElement;
    if (count) {
      if (!reducedMotion()) count.textContent = '0';
      this.cleanup(countUp(count, this.descendants, 1500, {delay: 450}));
    }
  }

  trackKey(_: number, item: {key: string}): string {
    return item.key;
  }

  private measure(): void {
    const el = this.tree?.nativeElement;
    if (!el) return;
    const short = this.host.nativeElement.clientHeight < 700;
    if (short !== this.short) {
      this.short = short;
      this.cdr.detectChanges();
    }
    // client sizes, not the bounding box: the scene scales as it comes in
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!w || !h || (w === this.width && h === this.height)) return;
    this.width = w;
    this.height = h;
    this.layout(w, h);
    if (this.me) {
      this.glowX = el.offsetLeft + this.me.x;
      this.glowY = el.offsetTop + this.me.y;
    }
    this.cdr.detectChanges();
  }

  /** The recruits to show: all of them, or all but a chip's worth. */
  private slots(max: number): Slot[] {
    const recruits = this.lin.recruits;
    if (recruits.length <= max) {
      return recruits.map(recruit => ({recruit, more: 0}));
    }
    const first = recruits.slice(0, max - 1);
    // if he brought a new man out this year, one of them gets a place
    const rookie = recruits.slice(max - 1).find(r => r.newThisYear);
    if (rookie && !first.some(r => r.newThisYear)) {
      first[first.length - 1] = rookie;
    }
    const shown: Slot[] = first.map(recruit => ({recruit, more: 0}));
    shown.push({recruit: null, more: recruits.length - (max - 1)});
    return shown;
  }

  /**
   * The tree as rows, top to bottom, showing `shown` of his ancestors (the
   * oldest, a link for the ones left out, then the nearest) and his
   * recruits in `recruitRows` rows.
   */
  private rows(w: number, shown: number, recruitRows: number): Row[] {
    const ancestors = this.lin.ancestors;
    const faceA = clamp(w * 0.105, 36, 44);
    const faceMe = clamp(w * 0.25, 76, 104);
    const faceR = clamp(w * 0.14, 44, 58);
    const rows: Row[] = [];
    const row = (kind: Row['kind'], gap: number, h: number, below = 0,
                 index = 0, slots: Slot[] = []) =>
        rows.push({kind, gap: rows.length ? gap : 0, h, below, index, slots});

    if (!ancestors.length && this.lin.origin) row('origin', 0, 30);
    const hidden = ancestors.length - shown;
    ancestors.forEach((_, i) => {
      if (hidden > 0 && i >= 1 && i <= hidden) {
        if (i === 1) row('gap', 17, 22, 0, hidden);
        return;
      }
      const last = i === ancestors.length - 1;
      const afterGap = rows.length && rows[rows.length - 1].kind === 'gap';
      row('ancestor', afterGap ? 15 : 16, last ? faceA * 1.2 : faceA, 0, i);
    });
    row('me', 26, faceMe, 14);
    if (recruitRows > 0) {
      const slots = this.slots(recruitRows > 1 ? 8 : 4);
      row('recruits', 38, faceR, 38, 0, slots.slice(0, 4));
      if (slots.length > 4) row('recruits', 36, faceR, 38, 1, slots.slice(4));
    } else {
      row('empty', 34, 54, 20);
    }
    return rows;
  }

  private layout(w: number, h: number): void {
    const lin = this.lin;
    const ancestors = lin.ancestors;

    // The fullest tree that fits without shrinking much: fold ancestors
    // away first, then give up the recruits' second row.
    const rowChoices =
        lin.recruits.length > 4 ? [2, 1] : lin.recruits.length ? [1] : [0];
    const fewest = Math.min(ancestors.length, 2);
    let rows: Row[] = [];
    let scale = -Infinity;
    search: for (const recruitRows of rowChoices) {
      for (let shown = ancestors.length; shown >= fewest; shown--) {
        const tryRows = this.rows(w, shown, recruitRows);
        const stretchy = tryRows.reduce((sum, r) => sum + r.gap + r.h, 0);
        const fixed = tryRows.reduce((sum, r) => sum + r.below, 0);
        const s = (h - fixed) / stretchy;
        if (s > scale) {
          rows = tryRows;
          scale = s;
        }
        if (s >= 0.8) break search;
      }
    }
    // a small tree may grow into the room, up to a point
    scale = clamp(scale, 0.5, 1.5);
    const total = rows.reduce(
        (sum, r) => sum + (r.gap + r.h) * scale + r.below, 0);

    const cx = w / 2;
    // names sit outside the zigzag, and may lean into the stage's padding
    const amp = Math.min(w * 0.1, 44);
    const bleed = 18;
    const shownAncestors = rows.filter(r => r.kind === 'ancestor').length;
    const links = rows.filter(r => r.kind !== 'recruits' && r.kind !== 'empty')
                      .length - 1;
    const linkMs = links > 0 ? clamp(1500 / links, 240, 420) : 0;

    const nodes: TreeNode[] = [];
    const branches: Branch[] = [];
    const node = (n: Partial<TreeNode>&
                  Pick<TreeNode, 'key'|'kind'|'x'|'y'|'d'|'delay'>): TreeNode => {
      const full: TreeNode = {
        side: 'below',
        maxW: w,
        person: null,
        name: '',
        sub: '',
        fresh: false,
        dim: false,
        lead: false,
        long: false,
        ...n,
      };
      nodes.push(full);
      return full;
    };
    /** A line that leaves `a` going down and arrives at `b` going down. */
    const curve = (ax: number, ay: number, bx: number, by: number) => {
      const bend = (by - ay) * 0.55;
      return `M${ax.toFixed(1)} ${ay.toFixed(1)}C${ax.toFixed(1)} ${
          (ay + bend).toFixed(1)} ${bx.toFixed(1)} ${(by - bend).toFixed(1)} ${
          bx.toFixed(1)} ${by.toFixed(1)}`;
    };

    let y = Math.max(0, (h - total) / 2);
    let t = 300;
    let side = -1;
    let link = 0;
    let above: TreeNode|null = null;
    let me: TreeNode|null = null;
    // where his own branches leave from, and when
    let stemY = 0;
    let end = t;
    let pulseAt = 0;

    for (const r of rows) {
      y += r.gap * scale;
      const d = r.h * scale;
      const cy = y + d / 2;
      y += d + r.below;

      if (r.kind === 'origin' || r.kind === 'ancestor' || r.kind === 'gap' ||
          r.kind === 'me') {
        let x = cx;
        let made: TreeNode;
        const first = !above;
        const start = t;
        const delay = first ? t : t + linkMs * 0.72;
        if (r.kind === 'ancestor') {
          const person = ancestors[r.index];
          const lead = r.index === ancestors.length - 1;
          if (shownAncestors > 1) {
            x = cx + side * amp;
            side = -side;
          }
          const left = x < cx;
          made = node({
            key: `a-${person.name}`,
            kind: 'ancestor',
            x,
            y: cy,
            d,
            delay,
            person,
            name: person.displayName,
            sub: lead ? 'brought you out' :
                r.index === 0 ? 'started this line' : '',
            lead,
            side: left ? 'left' : 'right',
            maxW: (left ? x : w - x) - d / 2 - 10 + bleed,
          });
        } else if (r.kind === 'gap') {
          made = node({
            key: 'gap',
            kind: 'gap',
            x,
            y: cy,
            d,
            delay,
            name: `+${r.index} more`,
          });
        } else if (r.kind === 'origin') {
          made = node({
            key: 'origin',
            kind: 'origin',
            x,
            y: cy,
            d,
            delay,
            name: lin.origin ?? '',
            maxW: w - 8,
          });
        } else {
          made = me = node({
            key: 'me',
            kind: 'me',
            x,
            y: cy,
            d,
            delay,
            person: this.data.pax,
            name: this.data.pax.displayName,
            maxW: w * 0.6,
          });
          stemY = cy + d / 2;
        }
        if (above) {
          link++;
          const share = link / links;
          branches.push({
            key: `t-${made.key}`,
            d: curve(above.x, above.y, made.x, made.y),
            delay: start,
            dur: linkMs,
            width: 1.6 + 1.6 * share,
            stroke: `rgba(255, 122, 61, ${(0.3 + 0.7 * share).toFixed(2)})`,
            pulse: (link - 1) * PULSE_STEP,
            ghost: false,
          });
          t += linkMs;
        }
        above = made;
        end = made.delay;
        pulseAt = link * PULSE_STEP;
        continue;
      }

      if (!me) continue;

      if (r.kind === 'empty') {
        branches.push({
          key: 'ghost',
          d: `M${cx} ${stemY}L${cx} ${cy - d / 2}`,
          delay: me.delay + 500,
          dur: 600,
          width: 2,
          stroke: 'rgba(255, 122, 61, 0.55)',
          pulse: 0,
          ghost: true,
        });
        node({
          key: 'empty',
          kind: 'empty',
          x: cx,
          y: cy,
          d,
          delay: me.delay + 800,
          name: String(this.nextYear),
        });
        end = me.delay + 1100;
        continue;
      }

      // His recruits. The first row hangs from him; a second hangs from a
      // stem that runs down between the first row's two halves.
      const n = r.slots.length;
      const second = r.index === 1;
      const spread = n === 1 ? w * 0.6 : n === 2 ? w * 0.4 : w / n;
      const from = stemY;
      let rowStart = me.delay + 480;
      if (second) {
        // the stem, from him to just above this row
        const stemEnd = cy - d / 2 - r.gap * scale + 5;
        branches.push({
          key: 'stem',
          d: `M${cx} ${from}L${cx} ${stemEnd.toFixed(1)}`,
          delay: rowStart + 150,
          dur: 520,
          width: 3,
          stroke: 'rgba(255, 122, 61, 0.9)',
          pulse: pulseAt,
          ghost: false,
        });
        stemY = stemEnd;
        rowStart += 150 + 420;
        pulseAt += PULSE_STEP;
      }
      r.slots.forEach((slot, i) => {
        const x = n === 1 ? cx : n === 2 ? w * (0.3 + 0.4 * i) :
                                           w * (i + 0.5) / n;
        const start = rowStart + i * 100;
        const dur = second ? 480 : 600;
        const recruit = slot.recruit;
        const dim = !!recruit && recruit.postsThisYear === 0;
        const fresh = !!recruit && recruit.newThisYear;
        branches.push({
          key: `r-${recruit ? recruit.name : 'more'}`,
          d: curve(cx, stemY, x, cy - d / 2 + 2),
          delay: start,
          dur,
          width: 2.2,
          stroke: fresh ? '#ffb347' :
              dim || !recruit ? 'rgba(255, 122, 61, 0.38)' :
                                'rgba(255, 122, 61, 0.9)',
          pulse: pulseAt,
          ghost: false,
        });
        node({
          key: recruit ? `r-${recruit.name}` : 'more',
          kind: recruit ? 'recruit' : 'more',
          x,
          y: cy,
          d,
          delay: start + dur * 0.72,
          person: recruit,
          name: recruit ? recruit.displayName : `+${slot.more}`,
          sub: recruit ? plural(recruit.postsThisYear, 'post') : 'more',
          fresh,
          dim,
          long: !!recruit && recruit.displayName.length * 7.4 > spread - 8,
          maxW: spread - 8,
        });
        end = Math.max(end, start + dur);
      });
    }

    // the light sets off once the tree has landed
    const settle = end + 900;
    for (const b of branches) b.pulse += settle;

    this.nodes = nodes;
    this.branches = branches;
    this.me = me;
    this.footDelay = Math.min(end + 250, 5200);
  }
}
