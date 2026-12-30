import {ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild} from '@angular/core';

import {Cue, EmomSound} from '../emom/emom-sound';

type Phase = 'setup'|'ready'|'run'|'done';
type Field = 'top'|'perRep'|'floor';

const STORAGE_KEY = 'tools-ladder';
/** The get-ready count before the first round, in ms. */
const LEAD_MS = 10000;
/** The ring's circumference, for r=46 in its 100-wide viewBox. */
const RING = 2 * Math.PI * 46;
/** How far each setting can go, and how much a tap moves it. */
const LIMITS: Record<Field, {min: number; max: number; step: number}> = {
  top: {min: 3, max: 15, step: 1},
  perRep: {min: 3, max: 12, step: 1},
  floor: {min: 5, max: 60, step: 5},
};

/** One rung: "9 rounds of 9", and how long each of its rounds runs. */
interface Rung {
  reps: number;
  /** Seconds a round of this rung lasts. */
  round: number;
  /** "0:54" */
  roundLabel: string;
  /** "8:06": the whole rung. */
  timeLabel: string;
  /** Merkins done once this rung is finished. */
  running: number;
}

/** One round on the clock. */
interface Round {
  reps: number;
  /** Which round of its rung, from 1. */
  index: number;
  /** ms from the start that it begins, and how long it runs. */
  start: number;
  span: number;
  /** Merkins done once this round's are in. */
  done: number;
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * A merkin ladder on a shrinking clock: 10 rounds of 10, then 9 rounds of
 * 9, down to 1 round of 1. Run as a straight EMOM that is 55 minutes, most
 * of the back half spent standing around, so here a round lasts only as
 * long as its merkins need: so many seconds a merkin, and never shorter
 * than a floor. At 6 seconds each the 10s get their full minute, the 5s get
 * 30 seconds, and the whole thing is done in under 40.
 *
 * Time is always read off the clock, never counted in ticks, so a phone that
 * dozes or drops frames comes back to the right second.
 */
@Component({
  selector: 'app-ladder',
  templateUrl: './ladder.page.html',
  styleUrls: [
    '../emom/emom.page.scss', '../tabata/tabata.page.scss', './ladder.page.scss'
  ],
})
export class LadderPage implements OnInit, OnDestroy {
  readonly ring = RING;

  /** Merkins on the top rung, and rounds of it. */
  top = 10;
  /** Seconds of clock each merkin in a round earns. */
  perRep = 6;
  /** The shortest a round may be, in seconds. */
  floor = 10;
  soundOn = true;
  /** The phone is holding the beeps until the screen is tapped. */
  soundBlocked = false;

  rungs: Rung[] = [];
  /** "38:45" */
  total = '';
  totalReps = 0;

  phase: Phase = 'setup';
  paused = false;

  // what the running screen shows; only touched when a second turns over
  big = '';
  reps = 0;
  roundOfRung = 1;
  done = 0;
  left = '';
  /** The rung after this one, when this is its last round; else 0. */
  nextReps = 0;
  /** The last three seconds before a round, or of the get-ready. */
  hot = false;
  /** Flips each time a round starts, to replay the flash. */
  flash = 0;

  @ViewChild('ringFill') ringFill?: ElementRef<SVGCircleElement>;
  @ViewChild('totalFill') totalFill?: ElementRef<HTMLElement>;

  private readonly sound = new EmomSound();
  private rounds: Round[] = [];
  private totalMs = 0;
  /** When the first round starts (or started), on Date.now()'s clock. */
  private zeroAt = 0;
  /** Where the timer stood when it was paused, in ms from the first round. */
  private pausedAt = 0;
  private frame = 0;
  private lastSecond = NaN;
  /** The second whose beep (if it has one) is already booked. */
  private plannedSecond = NaN;
  private wakeLock?: {release: () => Promise<void>};
  private readonly onVisible = () => {
    if (document.visibilityState === 'visible' && this.ticking) {
      this.keepAwake();
      // the phone takes the sound away while the app is left
      this.sound.wake();
    }
  };
  /** A tap anywhere hands back sound the phone was holding. */
  private readonly onTap = () => {
    if (!this.sound.blocked) return;
    this.restoredAt = Date.now();
    this.sound.unlock();
  };
  /** When a tap last got the sound back from the phone. */
  private restoredAt = 0;

  constructor(
      private readonly zone: NgZone,
      private readonly changes: ChangeDetectorRef,
  ) {}

  ngOnInit() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      for (const field of ['top', 'perRep', 'floor'] as Field[]) {
        if (Number.isFinite(saved[field])) this.set(field, saved[field]);
      }
      if (typeof saved.soundOn === 'boolean') this.soundOn = saved.soundOn;
    } catch {
      // a first visit, or storage is off: the defaults stand
    }
    this.plan();
    document.addEventListener('visibilitychange', this.onVisible);
    document.addEventListener('pointerdown', this.onTap, true);
    this.sound.onBlocked = () => this.zone.run(() => {
      this.soundBlocked = this.sound.blocked;
      this.changes.detectChanges();
    });
  }

  ngOnDestroy() {
    this.stopTicking();
    this.sound.close();
    document.removeEventListener('visibilitychange', this.onVisible);
    document.removeEventListener('pointerdown', this.onTap, true);
  }

  /** Leaving the page mid-timer holds it rather than beeping from nowhere. */
  ionViewWillLeave() {
    if (this.ticking) this.pause();
  }

  // ----- setup -----

  canStep(field: Field, by: number): boolean {
    const limit = LIMITS[field];
    const next = this[field] + by * limit.step;
    return next >= limit.min && next <= limit.max;
  }

  step(field: Field, by: number) {
    this.set(field, this[field] + by * LIMITS[field].step);
    this.plan();
    this.save();
  }

  private set(field: Field, value: number) {
    const limit = LIMITS[field];
    const stepped = Math.round(value / limit.step) * limit.step;
    this[field] = Math.min(limit.max, Math.max(limit.min, stepped));
  }

  /** Lay the whole ladder out on the clock from the three settings. */
  private plan() {
    const rungs: Rung[] = [];
    const rounds: Round[] = [];
    let at = 0;
    let done = 0;
    for (let reps = this.top; reps >= 1; reps--) {
      const round = Math.max(this.floor, reps * this.perRep);
      for (let index = 1; index <= reps; index++) {
        done += reps;
        rounds.push({reps, index, start: at, span: round * 1000, done});
        at += round * 1000;
      }
      rungs.push({
        reps,
        round,
        roundLabel: clock(round * 1000),
        timeLabel: clock(round * reps * 1000),
        running: done,
      });
    }
    this.rungs = rungs;
    this.rounds = rounds;
    this.totalMs = at;
    this.total = clock(at);
    this.totalReps = done;
  }

  toggleSound() {
    // the phone had taken the sound: this tap was to get it back, and the
    // tap itself already has (see onTap)
    if (this.soundOn && Date.now() - this.restoredAt < 1000) return;
    this.soundOn = !this.soundOn;
    if (this.soundOn) {
      this.sound.unlock();
    } else {
      this.sound.cancel();
    }
    // whatever the next second holds is worked out again
    this.plannedSecond = NaN;
    this.save();
  }

  /** What the count sounds like, so he can check the volume first. */
  testSound() {
    this.sound.unlock();
    this.sound.tick();
    setTimeout(() => this.sound.go(), 450);
    setTimeout(() => this.sound.down(), 1500);
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        top: this.top,
        perRep: this.perRep,
        floor: this.floor,
        soundOn: this.soundOn,
      }));
    } catch {
      // storage is off; it just won't be remembered
    }
  }

  // ----- running -----

  /** Counting right now: get-ready or a round, and not paused. */
  get ticking(): boolean {
    return (this.phase === 'ready' || this.phase === 'run') && !this.paused;
  }

  start() {
    // the tap that starts the timer is what lets the browser play sound
    this.sound.unlock();
    this.paused = false;
    this.phase = 'ready';
    this.zeroAt = Date.now() + LEAD_MS;
    this.lastSecond = NaN;
    this.plannedSecond = NaN;
    this.render(-LEAD_MS);
    this.startTicking();
  }

  pause() {
    if (!this.ticking) return;
    this.pausedAt = Date.now() - this.zeroAt;
    this.paused = true;
    this.sound.cancel();
    this.stopTicking();
  }

  resume() {
    if (!this.paused) return;
    this.sound.unlock();
    this.zeroAt = Date.now() - this.pausedAt;
    this.paused = false;
    this.lastSecond = Math.floor(this.pausedAt / 1000);
    this.plannedSecond = NaN;
    this.startTicking();
  }

  /** Back to the setup screen. */
  end() {
    this.sound.cancel();
    this.stopTicking();
    this.paused = false;
    this.phase = 'setup';
  }

  private startTicking() {
    this.keepAwake();
    this.sound.hold(true);
    this.zone.runOutsideAngular(() => {
      const tick = () => {
        this.frame = requestAnimationFrame(tick);
        this.onFrame();
      };
      this.frame = requestAnimationFrame(tick);
    });
  }

  private stopTicking() {
    cancelAnimationFrame(this.frame);
    this.sound.hold(false);
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = undefined;
  }

  /** The screen stays on while the timer runs, where the browser allows. */
  private keepAwake() {
    const wakeLock = (navigator as any).wakeLock;
    if (!wakeLock || this.wakeLock) return;
    wakeLock.request('screen')
        .then((lock: any) => {
          if (!this.ticking) {
            lock.release().catch(() => {});
            return;
          }
          this.wakeLock = lock;
          // the system drops it when the page is hidden; ask again on return
          lock.addEventListener('release', () => {
            if (this.wakeLock === lock) this.wakeLock = undefined;
          });
        })
        .catch(() => {});
  }

  /**
   * Where `t` (ms from the first round) falls: which round, how long it
   * runs and how much of it is left. Before the start, it's the get-ready
   * ahead of the first round.
   */
  private at(t: number): {round: Round; span: number; toNext: number} {
    if (t < 0) return {round: this.rounds[0], span: LEAD_MS, toNext: -t};
    // the rounds are in order, and there are only a few dozen
    let round = this.rounds[this.rounds.length - 1];
    for (const candidate of this.rounds) {
      if (t < candidate.start + candidate.span) {
        round = candidate;
        break;
      }
    }
    return {
      round,
      span: round.span,
      toNext: Math.max(0, round.start + round.span - t),
    };
  }

  private onFrame() {
    const t = Date.now() - this.zeroAt;
    if (t >= this.totalMs) {
      this.zone.run(() => this.finish());
      return;
    }
    this.drawProgress(t);
    this.book(t);
    const second = Math.floor(t / 1000);
    if (second === this.lastSecond) return;
    this.lastSecond = second;
    const now = this.at(second * 1000);
    // rounds are whole seconds long, so every one starts on a second
    const starts = second >= 0 && second * 1000 === now.round.start;
    if (starts) navigator.vibrate?.(this.steppedDown(now.round) ? [120, 80, 250] : 250);
    this.zone.run(() => {
      if (starts) this.flash++;
      this.render(t);
      this.changes.detectChanges();
    });
  }

  /**
   * Book the beep for the second after this one, on the audio clock. Booked
   * a second ahead it lands on time however late the next frame is.
   */
  private book(t: number) {
    const next = Math.floor(t / 1000) + 1;
    if (next === this.plannedSecond) return;
    this.plannedSecond = next;
    if (!this.soundOn) return;
    const cue = this.cueFor(next * 1000);
    if (cue) this.sound.cue(cue, next * 1000 - t);
  }

  /** The first round of a lower rung: fewer this time. */
  private steppedDown(round: Round): boolean {
    return round.index === 1 && round.start > 0;
  }

  /** The beep that belongs at `ms` from the first round, if any. */
  private cueFor(ms: number): Cue|undefined {
    if (ms >= this.totalMs) return 'finish';
    const then = this.at(ms);
    // rounds are whole seconds long, so every one starts on a second
    if (ms >= 0 && ms === then.round.start) {
      // a lower rung sounds different from another round of the same
      return this.steppedDown(then.round) ? 'down' : 'go';
    }
    // a round too short for a count-in just gets its start beep
    return then.toNext <= 3000 && then.span >= 8000 ? 'tick' : undefined;
  }

  private render(t: number) {
    const now = this.at(t);
    const seconds = Math.ceil(now.toNext / 1000);
    this.phase = t < 0 ? 'ready' : 'run';
    this.big = seconds < 60 ? String(seconds) : clock(now.toNext);
    this.hot = seconds <= 3;
    this.reps = now.round.reps;
    this.roundOfRung = now.round.index;
    // this round's merkins count from its first second: that's when they go
    this.done = t < 0 ? 0 : now.round.done;
    this.nextReps =
        t >= 0 && now.round.index === now.round.reps ? now.round.reps - 1 : 0;
    this.left = clock(this.totalMs - Math.max(0, t));
  }

  /** The ring and the bar move every frame, straight on the elements. */
  private drawProgress(t: number) {
    const now = this.at(t);
    const gone = 1 - now.toNext / now.span;
    this.ringFill?.nativeElement.setAttribute(
        'stroke-dashoffset', String(RING * gone));
    if (this.totalFill) {
      const done = Math.max(0, t) / this.totalMs;
      this.totalFill.nativeElement.style.transform = `scaleX(${done})`;
    }
  }

  private finish() {
    this.stopTicking();
    this.phase = 'done';
    this.paused = false;
    this.done = this.totalReps;
    // already booked, unless the phone was away as the last second began
    const booked = this.plannedSecond * 1000 >= this.totalMs;
    if (this.soundOn && !booked) this.sound.finish();
    navigator.vibrate?.([200, 100, 200, 100, 600]);
    this.changes.detectChanges();
  }
}
