import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, NgZone, OnInit, QueryList, ViewChild, ViewChildren} from '@angular/core';

import {BreakdownCrewMate} from '../../data/breakdown-data';
import {countUp, ease, formatDate, reducedMotion, tween} from '../motion';
import {BreakdownScene} from '../scene';

/** One day they posted together, as a mark on the strip of the year. */
interface Tick {
  /** Where along the year, 0 to 100. */
  left: number;
  /** When it lights, so the year fills in from January. */
  delay: number;
  first: boolean;
}

interface MonthMark {
  initial: string;
  /** Share of the year it takes up, 0 to 100. */
  width: number;
}

/** The little of canvas-confetti this scene uses. */
type Confetti = ((options: Record<string, unknown>) => unknown)&{
  reset: () => void,
};

const CONFETTI_COLOURS =
    ['#ff7a3d', '#ffb347', '#f2c14e', '#d9481c', '#f6f2ea', '#ffd98a'];

/** How long the verdict sits before the reveal takes over. */
const BEAT = 1300;
/** After a wrong guess, how long before the right card lights up. */
const OWN_UP = 800;
/** With nobody to guess from: how long the question mark rattles. */
const DRUM_ROLL = 1500;
/** How long after the reveal opens a tap is allowed to move on. */
const LANDED = 2000;

/**
 * The size to set a name at so that it fits a width, both in the same unit.
 * Barlow Condensed capitals run a little over half an em each.
 */
function fitName(
    name: string, most: number, room: number, least: number): number {
  const fits = room / (Math.max(name.length, 1) * 0.57);
  return Math.round(Math.max(Math.min(most, fits), least) * 1000) / 1000;
}

/**
 * Bestie: the man he posted with most. First a guess from three faces,
 * dealt like cards, then the reveal: the face, how many beatdowns together,
 * and the year with a mark on every day they shared.
 */
@Component({
  selector: 'app-bb-bestie',
  templateUrl: './bestie.scene.html',
  styleUrls: ['./bestie.scene.scss'],
})
export class BestieScene extends BreakdownScene implements OnInit,
                                                          AfterViewInit {
  @ViewChild('confetti') private confettiRef?: ElementRef<HTMLCanvasElement>;
  @ViewChild('heroFace') private heroFaceRef?: ElementRef<HTMLElement>;
  @ViewChild('num') private numRef?: ElementRef<HTMLElement>;
  @ViewChildren('cardFace')
  private cardFaces?: QueryList<ElementRef<HTMLElement>>;

  bestie: BreakdownCrewMate|null = null;
  /** The three to guess from, or none. */
  cards: BreakdownCrewMate[] = [];
  /** Each card's name, sized so the longest F3 name still fits on it. */
  cardNameSizes: string[] = [];
  rightIndex = -1;

  phase: 'guess'|'reveal' = 'reveal';
  /** The guess is still on stage (it stays a moment to fade out). */
  showGuess = false;
  picked: number|null = null;
  verdict: ''|'right'|'wrong' = '';
  /** The right card is lit. */
  lit = false;
  leaving = false;

  /** The reveal is waiting behind its question mark. */
  drum = false;
  /** The reveal has started: everything in it may come in. */
  open = false;
  /** The face flips in from the question mark (it flies in from a card). */
  popIn = false;

  nameSize = 'name--m';
  shareLine = '';
  firstDate = '';
  storyLead = '';
  storyTail = '';
  stripLabel = '';
  ticks: Tick[] = [];
  months: MonthMark[] = [];
  runners: BreakdownCrewMate[] = [];
  runnerNameSizes: string[] = [];

  private fire?: Confetti;
  private gone = false;

  constructor(
      private readonly cdr: ChangeDetectorRef, private readonly zone: NgZone) {
    super();
  }

  ngOnInit(): void {
    const crew = this.data.crew;
    const man = crew.bestie ?? crew.top[0] ?? null;
    this.bestie = man;
    this.cleanup(() => this.gone = true);
    if (!man) return;

    const length = man.displayName.length;
    this.nameSize = length <= 7 ? 'name--l' : length <= 11 ? 'name--m' : 'name--s';
    this.shareLine = man.share >= 100 ? '' : `${man.share}%`;
    this.firstDate = formatDate(man.firstTogether, 'long');
    if (man.isNew) {
      this.storyLead = 'First post together:';
      this.storyTail = this.data.isFirstYear ?
          'Rookie year, and you already found your guy.' :
          'You\'d never posted together before this year.';
    } else {
      this.storyLead = 'First one this year:';
      this.storyTail = 'Not your first year side by side.';
    }
    this.runners =
        crew.top.filter(mate => mate.name !== man.name).slice(0, 2);
    // a pill has room for about 25 stage units of name
    this.runnerNameSizes = this.runners.map(
        mate => `calc(var(--bb-u) * ${fitName(mate.displayName, 5.2, 25, 3.3)})`);
    this.buildStrip(man);

    const right = crew.guess.findIndex(mate => mate.name === man.name);
    if (crew.guess.length === 3 && right >= 0) {
      this.cards = crew.guess;
      // a card is 85% name-width inside its padding
      this.cardNameSizes = this.cards.map(
          mate =>
              `calc(var(--card) * ${fitName(mate.displayName, 0.17, 0.85, 0.1)})`);
      this.rightIndex = right;
      this.phase = 'guess';
      this.showGuess = true;
      // his move: a stray tap shouldn't skip the game
      this.hold.emit(true);
    } else {
      this.drum = !reducedMotion();
      this.open = !this.drum;
      this.popIn = true;
    }
  }

  ngAfterViewInit(): void {
    void this.loadConfetti();
    if (this.phase !== 'reveal' || !this.bestie) return;
    if (this.drum) {
      this.later(() => this.openReveal(null), DRUM_ROLL);
    } else {
      this.landReveal();
    }
  }

  pick(index: number): void {
    if (this.picked !== null || this.phase !== 'guess') return;
    this.picked = index;
    const right = index === this.rightIndex;
    this.verdict = right ? 'right' : 'wrong';
    // first, the way out: whatever else happens, the reveal follows
    const ownUp = right ? 0 : OWN_UP;
    this.later(() => this.openReveal(this.faceBox(this.rightIndex)), ownUp + BEAT);
    if (ownUp) {
      this.later(() => this.lit = true, ownUp);
    } else {
      this.lit = true;
    }
    if (right) {
      const from = this.faceBox(index);
      if (from) this.burst(from, true);
    }
  }

  /** Where a card's face is on the screen right now. */
  private faceBox(index: number): DOMRect|null {
    return this.cardFaces?.get(index)?.nativeElement.getBoundingClientRect() ??
        null;
  }

  /**
   * Start the reveal.
   * @param from The winning card's face, to fly up from; null to flip in
   *     from the question mark
   */
  private openReveal(from: DOMRect|null): void {
    if (this.gone) return;
    const fromGuess = this.phase === 'guess';
    this.phase = 'reveal';
    this.drum = false;
    this.open = true;
    this.popIn = !from;
    this.leaving = fromGuess;
    try {
      this.cdr.detectChanges();
      if (from) this.fly(from);
    } catch (e) {
      // a missed flourish mustn't leave the story held
    }
    if (fromGuess) this.later(() => this.showGuess = false, 450);
    this.landReveal();
  }

  /** The reveal is on stage: count the number up, then let a tap move on. */
  private landReveal(): void {
    const man = this.bestie;
    if (!man) return;
    // behind the face when it has to fly up from a card first
    const lag = this.popIn ? 0 : 300;
    this.cleanup(countUp(
        this.numRef?.nativeElement, man.together, 1200, {delay: 700 + lag}));
    this.later(() => this.hold.emit(false), reducedMotion() ? 0 : LANDED);
    // a right guess has had its confetti; anyone else gets a few sparks
    // when the ring closes
    if (this.verdict !== 'right') {
      this.later(() => {
        const at = this.heroFaceRef?.nativeElement.getBoundingClientRect();
        if (at) this.burst(at, false);
      }, 1500 + lag);
    }
  }

  /** Carry the face from the card he was dealt up to where it ends. */
  private fly(from: DOMRect): void {
    const el = this.heroFaceRef?.nativeElement;
    if (!el || reducedMotion()) return;
    const to = el.getBoundingClientRect();
    if (!to.width || !from.width) return;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const scale = from.width / to.width;
    const place = (left: number) => {
      el.style.transform = left <= 0 ?
          '' :
          `translate(${dx * left}px, ${dy * left}px) scale(${
              1 + (scale - 1) * left})`;
    };
    place(1);
    this.cleanup(tween(
        850, progress => place(1 - progress), {ease: ease.inOutCubic}));
  }

  private buildStrip(man: BreakdownCrewMate): void {
    const year = this.data.year;
    const total = this.data.daysInYear || 365;
    const first = man.days.length ? man.days[0] : -1;
    // the year fills in over about a second and a half, January first
    this.ticks = man.days.map(day => ({
                                left: (day + 0.5) / total * 100,
                                delay: 1750 + Math.round(day / total * 1500),
                                first: day === first,
                              }));
    this.months = this.data.months.map(month => {
      const days =
          new Date(Date.UTC(year, month.index + 1, 0)).getUTCDate() || 30;
      return {initial: month.label.charAt(0), width: days / total * 100};
    });
    this.stripLabel = `${year}, with a mark on each of the ${
        man.days.length} days you posted together`;
  }

  private async loadConfetti(): Promise<void> {
    try {
      // canvas-confetti is a CJS module; take the callable either way
      const mod: any = await import('canvas-confetti');
      const confetti = mod.default ?? mod;
      const canvas = this.confettiRef?.nativeElement;
      if (this.gone || !canvas) return;
      const fire: Confetti = confetti.create(
          canvas,
          {resize: true, useWorker: false, disableForReducedMotion: true});
      this.fire = fire;
      this.cleanup(() => fire.reset());
    } catch (e) {
      // no confetti, then: the scene is fine without it
    }
  }

  /** Throw confetti from a spot on the screen, inside the stage only. */
  private burst(at: DOMRect, big: boolean): void {
    const fire = this.fire;
    const canvas = this.confettiRef?.nativeElement;
    if (!fire || !canvas || this.gone) return;
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const origin = {
      x: (at.left + at.width / 2 - box.left) / box.width,
      y: (at.top + at.height / 2 - box.top) / box.height,
    };
    // sized to the stage, which is a good deal smaller than a window
    const size = Math.min(Math.max(box.width / 420, 0.75), 1.25);
    this.zone.runOutsideAngular(() => {
      try {
        if (big) {
          fire({
            particleCount: 80,
            spread: 80,
            startVelocity: 30 * size,
            gravity: 1.05,
            ticks: 170,
            scalar: 0.9 * size,
            colors: CONFETTI_COLOURS,
            origin,
          });
          fire({
            particleCount: 36,
            spread: 150,
            startVelocity: 18 * size,
            gravity: 0.8,
            ticks: 150,
            scalar: 0.7 * size,
            colors: CONFETTI_COLOURS,
            origin,
          });
        } else {
          fire({
            particleCount: 34,
            spread: 360,
            startVelocity: 15 * size,
            gravity: 0.55,
            decay: 0.9,
            ticks: 110,
            scalar: 0.65 * size,
            colors: CONFETTI_COLOURS,
            origin,
          });
        }
      } catch (e) {
        // decoration only
      }
    });
  }
}
