import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, NgZone, OnInit, QueryList, ViewChild, ViewChildren} from '@angular/core';

import {BreakdownTrophy} from '../../data/breakdown-data';
import {reducedMotion} from '../motion';
import {BreakdownScene} from '../scene';

type Tier = BreakdownTrophy['tier'];

/** One place in the case: a trophy, and when its medal drops in. */
interface Medal {
  trophy: BreakdownTrophy;
  index: number;
  /** Milliseconds after the scene appears that the medal starts to fall. */
  delay: number;
  /** The icon as a line drawing, for the empty socket. */
  ghost: string;
  /** One of the easy ones, pointed out to a man with an empty case. */
  starter: boolean;
  /** Said over its caption. */
  kicker: string;
  /** The whole of it in words, for a screen reader. */
  label: string;
}

interface TierCount {
  tier: Tier;
  count: number;
}

/** The easiest to earn, easiest first: where an empty case starts. */
const STARTERS = ['double-down', 'road-warrior', 'fifty', 'numbers'];

/** When the first medal drops, after the case has come up. */
const FIRST_DROP = 720;
/** How long a medal takes to fall and settle (the CSS animation). */
const DROP = 660;
/** How far into its fall a medal hits the socket. */
const LAND = 360;
/** How long each caption stays up. */
const CAPTION = 2600;
/** How long a medal he picked himself stays up before the cycle resumes. */
const PICK_HOLD = 6500;

/**
 * Trophy Case: a cabinet of fifteen sockets. The medals he earned drop
 * into theirs one after another, the count ticking up with them, and then
 * a caption walks through what each one was for.
 */
@Component({
  selector: 'app-bb-trophies',
  templateUrl: './trophies.scene.html',
  styleUrls: ['./trophies.scene.scss'],
})
export class TrophiesScene extends BreakdownScene implements OnInit,
                                                             AfterViewInit {
  medals: Medal[] = [];
  tiers: TierCount[] = [];
  earned = 0;
  total = 0;
  line = '';
  countLabel = '';
  tiersLabel = '';
  /** When the last medal has settled, ms after the scene appears. */
  done = 0;
  /** The medal whose caption is up, or -1 before the first. */
  active = -1;
  /** That medal, alone in a list, so a new caption is a new element. */
  shown: Medal[] = [];

  @ViewChild('grid') private grid?: ElementRef<HTMLElement>;
  @ViewChild('count') private count?: ElementRef<HTMLElement>;
  @ViewChild('confetti') private confetti?: ElementRef<HTMLCanvasElement>;
  @ViewChildren('cell') private cells?: QueryList<ElementRef<HTMLElement>>;
  @ViewChildren('tierCount')
  private tierCounts?: QueryList<ElementRef<HTMLElement>>;

  /** The medals the caption walks through, in order. */
  private tour: number[] = [];
  private tourAt = -1;
  /** Until when (Date.now()) the cycle leaves his own pick alone. */
  private heldUntil = 0;

  constructor(
      private readonly zone: NgZone,
      private readonly changes: ChangeDetectorRef) {
    super();
  }

  ngOnInit(): void {
    const trophies = this.data.trophies;
    this.total = trophies.length;
    this.earned = trophies.filter(t => t.earned).length;
    const stagger =
        Math.min(190, Math.max(80, 1900 / Math.max(this.earned, 1)));
    const none = this.earned === 0;

    let nth = 0;
    this.medals = trophies.map((trophy, index) => {
      const starter = none && STARTERS.indexOf(trophy.id) >= 0;
      const kicker = trophy.earned ? trophy.tier :
          starter ? 'Start here' :
                    'Up for grabs';
      return {
        trophy,
        index,
        delay: trophy.earned ? Math.round(FIRST_DROP + nth++ * stagger) : 0,
        ghost: /-(outline|sharp)$/.test(trophy.icon) ? trophy.icon :
                                                       `${trophy.icon}-outline`,
        starter,
        kicker,
        label: trophy.earned ?
            `${trophy.title}, ${trophy.tier}, earned: ${trophy.detail}` :
            `${trophy.title}, not earned yet: ${trophy.detail}`,
      };
    });

    const last = this.medals.filter(m => m.trophy.earned).pop();
    this.done = last ? last.delay + DROP : 1100;

    const order: Tier[] = ['gold', 'silver', 'bronze'];
    this.tiers = order.map(
        tier => ({
          tier,
          count: trophies.filter(t => t.earned && t.tier === tier).length,
        }));
    this.countLabel = `${this.earned} of ${this.total} trophies earned`;
    this.tiersLabel =
        this.tiers.map(t => `${t.count} ${t.tier}`).join(', ');
    this.line = this.lineFor(this.earned, this.total);

    if (none) {
      // easiest first, whatever order they sit in the case
      this.tour = STARTERS.map(id => trophies.findIndex(t => t.id === id))
                      .filter(i => i >= 0);
      if (!this.tour.length) {
        this.tour = this.medals.slice(-4).map(m => m.index).reverse();
      }
    } else {
      this.tour = this.medals.filter(m => m.trophy.earned).map(m => m.index);
    }
  }

  ngAfterViewInit(): void {
    this.fit();
    const grid = this.grid?.nativeElement;
    if (grid && typeof ResizeObserver === 'function') {
      const watcher = new ResizeObserver(() => this.fit());
      watcher.observe(grid);
      this.cleanup(() => watcher.disconnect());
    }

    const still = reducedMotion();
    if (still) {
      this.showCount(this.earned);
    } else {
      // the count goes up as each one lands
      const seen: {[tier: string]: number} = {};
      let n = 0;
      for (const medal of this.medals) {
        if (!medal.trophy.earned) continue;
        const nth = ++n;
        const tier = medal.trophy.tier;
        const ofTier = seen[tier] = (seen[tier] ?? 0) + 1;
        this.zone.runOutsideAngular(
            () => this.later(
                () => this.landed(nth, tier, ofTier), medal.delay + LAND));
      }
    }

    // then the captions, one at a time, for as long as he stays
    this.later(() => {
      this.step();
      const timer = setInterval(() => this.step(), CAPTION);
      this.cleanup(() => clearInterval(timer));
    }, still ? 400 : this.done + 250);

    // and, between captions, a glint on some other medal
    if (!still && this.earned > 1) {
      this.zone.runOutsideAngular(() => {
        this.later(() => {
          const timer = setInterval(() => this.wander(), CAPTION * 2);
          this.cleanup(() => clearInterval(timer));
        }, this.done + 250 + CAPTION * 1.5);
      });
    }

    if (this.earned === this.total && this.total > 0 && !still) {
      this.later(() => this.celebrate(), this.done - 150);
    }
  }

  /** He tapped one: show what it's for, and leave it up a while. */
  pick(medal: Medal): void {
    this.heldUntil = Date.now() + PICK_HOLD;
    const at = this.tour.indexOf(medal.index);
    if (at >= 0) this.tourAt = at;
    this.show(medal.index);
  }

  trackMedal(_: number, medal: Medal): string {
    return medal.trophy.id;
  }

  trackTier(_: number, tier: TierCount): string {
    return tier.tier;
  }

  private lineFor(earned: number, total: number): string {
    if (earned === 0) {
      return `The case is empty. ${this.data.year + 1} is wide open.`;
    }
    if (earned >= total) return 'Clean sweep. You need a bigger case.';
    if (earned >= total - 3) return 'Running out of shelf.';
    if (earned >= 8) {
      return `A serious haul. ${total - earned} left to chase.`;
    }
    if (earned >= 4) return 'A solid haul. Shelf space to spare.';
    if (earned === 1) return 'One on the board. It wants company.';
    return 'On the board. Plenty of room for more.';
  }

  /** The next caption in the tour, unless he's reading one he picked. */
  private step(): void {
    if (Date.now() < this.heldUntil || !this.tour.length) return;
    this.tourAt = (this.tourAt + 1) % this.tour.length;
    this.show(this.tour[this.tourAt]);
  }

  private show(index: number): void {
    const medal = this.medals[index];
    if (!medal) return;
    this.active = index;
    this.shown = [medal];
    this.changes.detectChanges();
    this.glint(index, 850);
  }

  /** Sweep light across a medal that has already landed. */
  private glint(index: number, ms: number): void {
    if (reducedMotion()) return;
    const cell = this.cells?.get(index)?.nativeElement;
    const light = cell?.querySelector('.tr-glint');
    if (!light || typeof light.animate !== 'function') return;
    light.animate(
        [
          {transform: 'translateX(-130%) skewX(-16deg)'},
          {transform: 'translateX(130%) skewX(-16deg)'},
        ],
        {duration: ms, easing: 'ease-in-out'});
  }

  private wander(): void {
    const others = this.medals.filter(
        m => m.trophy.earned && m.index !== this.active);
    const pick = others[Math.floor(Math.random() * others.length)];
    if (pick) this.glint(pick.index, 1300);
  }

  /** A medal has hit its socket: count it. */
  private landed(nth: number, tier: Tier, ofTier: number): void {
    this.showCount(nth, tier, ofTier);
    const el = this.count?.nativeElement;
    if (el && typeof el.animate === 'function') {
      el.animate(
          [
            {transform: 'scale(1.16)'},
            {transform: 'scale(1)'},
          ],
          {duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)'});
    }
  }

  private showCount(earned: number, tier?: Tier, ofTier?: number): void {
    const el = this.count?.nativeElement;
    if (el) el.textContent = String(earned);
    this.tierCounts?.forEach((ref, i) => {
      const t = this.tiers[i];
      if (!t) return;
      if (tier === undefined) {
        ref.nativeElement.textContent = String(t.count);
      } else if (t.tier === tier) {
        ref.nativeElement.textContent = String(ofTier);
      }
    });
  }

  /**
   * Size the medals to the case: as big as five rows of them, with their
   * names under them, will go.
   */
  private fit(): void {
    const grid = this.grid?.nativeElement;
    if (!grid || !grid.clientHeight) return;
    const names = Array.from(grid.querySelectorAll<HTMLElement>('.tr-name'));
    let nameRoom = 0;
    for (let row = 0; row * 3 < names.length; row++) {
      nameRoom += Math.max(
          ...names.slice(row * 3, row * 3 + 3).map(n => n.offsetHeight));
    }
    const rows = Math.max(1, Math.ceil(names.length / 3));
    // per row: room above for the lift, the medal, a gap, the name, air
    const byHeight = ((grid.clientHeight - nameRoom) / rows - 11) / 1.17;
    const byWidth = grid.clientWidth / 3 * 0.74;
    const size = Math.floor(Math.max(30, Math.min(byHeight, byWidth, 96)));
    grid.style.setProperty('--m', `${size}px`);
  }

  /** All fifteen. This doesn't happen quietly. */
  private async celebrate(): Promise<void> {
    const canvas = this.confetti?.nativeElement;
    if (!canvas) return;
    let alive = true;
    this.cleanup(() => alive = false);
    try {
      // canvas-confetti is a CJS module; take the callable either way
      const mod: any = await import('canvas-confetti');
      const confetti = (mod.default ?? mod) as typeof import('canvas-confetti');
      if (!alive) return;
      const fire = confetti.create(canvas, {resize: true});
      this.cleanup(() => fire.reset());
      const colors = ['#f2c14e', '#fff2bf', '#c9d1d9', '#c98850', '#ff7a3d'];
      const burst = (x: number, angle: number, count: number) => fire({
        particleCount: count,
        angle,
        spread: 58,
        startVelocity: 46,
        gravity: 1.05,
        ticks: 220,
        scalar: 0.9,
        origin: {x, y: 0.96},
        colors,
        disableForReducedMotion: true,
      });
      this.zone.runOutsideAngular(() => {
        burst(0.02, 68, 70);
        burst(0.98, 112, 70);
        this.later(() => {
          if (!alive) return;
          burst(0.5, 90, 60);
        }, 650);
      });
    } catch (e) {
      // no confetti, then: the case is still full
    }
  }
}
