import {ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild} from '@angular/core';

import {EmomSound} from '../emom/emom-sound';

type Phase = 'setup'|'ready'|'run'|'done';
type Field = 'work'|'rest'|'rounds';

const STORAGE_KEY = 'tools-tabata';
/** The get-ready count before the first round, in ms. */
const LEAD_MS = 10000;
/** The ring's circumference, for r=46 in its 100-wide viewBox. */
const RING = 2 * Math.PI * 46;
/** How far each setting can go, and how much a tap moves it. */
const LIMITS: Record<Field, {min: number; max: number; step: number}> = {
  work: {min: 5, max: 300, step: 5},
  rest: {min: 5, max: 300, step: 5},
  rounds: {min: 1, max: 60, step: 1},
};

function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * A Tabata timer: work, rest, repeat. The classic is 20 seconds on and 10
 * off for 8 rounds; any split and any number of rounds can be set. Three
 * short beeps count into every change, a long high one starts the work and
 * a lower one starts the rest. The last round ends on the finish, with no
 * rest after it.
 *
 * Time is always read off the clock, never counted in ticks, so a phone that
 * dozes or drops frames comes back to the right second.
 */
@Component({
  selector: 'app-tabata',
  templateUrl: './tabata.page.html',
  styleUrls: ['../emom/emom.page.scss', './tabata.page.scss'],
})
export class TabataPage implements OnInit, OnDestroy {
  /** Common splits, work/rest in seconds. */
  readonly presets = [
    {work: 20, rest: 10},
    {work: 30, rest: 15},
    {work: 40, rest: 20},
    {work: 45, rest: 15},
    {work: 60, rest: 30},
  ];
  readonly ring = RING;

  /** Seconds of work in a round. */
  work = 20;
  /** Seconds of rest between rounds. */
  rest = 10;
  rounds = 8;
  soundOn = true;

  phase: Phase = 'setup';
  paused = false;

  // what the running screen shows; only touched when a second turns over
  big = '';
  round = 1;
  left = '';
  /** Resting between rounds, not working. */
  resting = false;
  /** The last three seconds before a change, or of the get-ready. */
  hot = false;
  /** Flips each time work or rest starts, to replay the flash. */
  flash = 0;

  @ViewChild('ringFill') ringFill?: ElementRef<SVGCircleElement>;
  @ViewChild('totalFill') totalFill?: ElementRef<HTMLElement>;

  private readonly sound = new EmomSound();
  /** When the first round starts (or started), on Date.now()'s clock. */
  private zeroAt = 0;
  /** Where the timer stood when it was paused, in ms from the first round. */
  private pausedAt = 0;
  private frame = 0;
  private lastSecond = NaN;
  private wakeLock?: {release: () => Promise<void>};
  private readonly onVisible = () => {
    if (document.visibilityState === 'visible' && this.ticking) {
      this.keepAwake();
    }
  };

  constructor(
      private readonly zone: NgZone,
      private readonly changes: ChangeDetectorRef,
  ) {}

  ngOnInit() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      for (const field of ['work', 'rest', 'rounds'] as Field[]) {
        if (Number.isFinite(saved[field])) this.set(field, saved[field]);
      }
      if (typeof saved.soundOn === 'boolean') this.soundOn = saved.soundOn;
    } catch {
      // a first visit, or storage is off: the defaults stand
    }
    document.addEventListener('visibilitychange', this.onVisible);
  }

  ngOnDestroy() {
    this.stopTicking();
    this.sound.close();
    document.removeEventListener('visibilitychange', this.onVisible);
  }

  /** Leaving the page mid-timer holds it rather than beeping from nowhere. */
  ionViewWillLeave() {
    if (this.ticking) this.pause();
  }

  // ----- setup -----

  /** "3:50": every round's work, and the rests between them. */
  get total(): string {
    return clock(this.totalMs);
  }

  canStep(field: Field, by: number): boolean {
    const limit = LIMITS[field];
    const next = this[field] + by * limit.step;
    return next >= limit.min && next <= limit.max;
  }

  step(field: Field, by: number) {
    this.set(field, this[field] + by * LIMITS[field].step);
  }

  setSplit(work: number, rest: number) {
    this.set('work', work);
    this.set('rest', rest);
  }

  private set(field: Field, value: number) {
    const limit = LIMITS[field];
    const stepped = Math.round(value / limit.step) * limit.step;
    this[field] = Math.min(limit.max, Math.max(limit.min, stepped));
    this.save();
  }

  toggleSound() {
    this.soundOn = !this.soundOn;
    if (this.soundOn) this.sound.unlock();
    this.save();
  }

  /** What the count sounds like, so he can check the volume first. */
  testSound() {
    this.sound.unlock();
    this.sound.tick();
    setTimeout(() => this.sound.go(), 450);
    setTimeout(() => this.sound.rest(), 1500);
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        work: this.work,
        rest: this.rest,
        rounds: this.rounds,
        soundOn: this.soundOn,
      }));
    } catch {
      // storage is off; it just won't be remembered
    }
  }

  // ----- running -----

  private get workMs(): number {
    return this.work * 1000;
  }

  /** One round and the rest after it. */
  private get cycleMs(): number {
    return (this.work + this.rest) * 1000;
  }

  /** The last round has no rest after it. */
  private get totalMs(): number {
    return this.rounds * this.cycleMs - this.rest * 1000;
  }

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
    this.render(-LEAD_MS);
    this.startTicking();
  }

  pause() {
    if (!this.ticking) return;
    this.pausedAt = Date.now() - this.zeroAt;
    this.paused = true;
    this.stopTicking();
  }

  resume() {
    if (!this.paused) return;
    this.sound.unlock();
    this.zeroAt = Date.now() - this.pausedAt;
    this.paused = false;
    this.lastSecond = Math.floor(this.pausedAt / 1000);
    this.startTicking();
  }

  /** Back to the setup screen. */
  end() {
    this.stopTicking();
    this.paused = false;
    this.phase = 'setup';
  }

  private startTicking() {
    this.keepAwake();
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
   * Where `t` (ms from the first round) falls: which round, whether it's
   * the work or the rest, how long that stretch is and how much is left.
   */
  private at(t: number):
      {round: number; resting: boolean; span: number; toNext: number} {
    if (t < 0) return {round: 1, resting: false, span: LEAD_MS, toNext: -t};
    const index = Math.floor(t / this.cycleMs);
    const within = t - index * this.cycleMs;
    const resting = within >= this.workMs;
    return {
      round: index + 1,
      resting,
      span: resting ? this.cycleMs - this.workMs : this.workMs,
      toNext: (resting ? this.cycleMs : this.workMs) - within,
    };
  }

  private onFrame() {
    const t = Date.now() - this.zeroAt;
    if (t >= this.totalMs) {
      this.zone.run(() => this.finish());
      return;
    }
    this.drawProgress(t);
    const second = Math.floor(t / 1000);
    if (second === this.lastSecond) return;
    // only a second that just turned over makes a sound: after the phone
    // was away, the ones it missed stay missed
    const fresh = second === this.lastSecond + 1 || isNaN(this.lastSecond);
    this.lastSecond = second;
    const now = this.at(second * 1000);
    // work and rest are whole seconds, so every change lands on one
    const changes = second >= 0 && now.toNext === now.span;
    if (fresh && t - second * 1000 < 400) this.cue(now, changes);
    this.zone.run(() => {
      if (changes) this.flash++;
      this.render(t);
      this.changes.detectChanges();
    });
  }

  /** The beep for the second that just began, if it has one. */
  private cue(now: {resting: boolean; toNext: number}, changes: boolean) {
    if (changes) {
      if (this.soundOn) now.resting ? this.sound.rest() : this.sound.go();
      navigator.vibrate?.(now.resting ? [120, 80, 120] : 250);
      return;
    }
    if (now.toNext <= 3000 && this.soundOn) this.sound.tick();
  }

  private render(t: number) {
    const now = this.at(t);
    const seconds = Math.ceil(now.toNext / 1000);
    this.phase = t < 0 ? 'ready' : 'run';
    this.big = seconds < 60 ? String(seconds) : clock(now.toNext);
    this.hot = seconds <= 3;
    this.round = now.round;
    this.resting = now.resting;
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
    this.resting = false;
    if (this.soundOn) this.sound.finish();
    navigator.vibrate?.([200, 100, 200, 100, 600]);
    this.changes.detectChanges();
  }
}
