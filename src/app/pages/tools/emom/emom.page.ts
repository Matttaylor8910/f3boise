import {ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {ActivatedRoute} from '@angular/router';

import {Cue, EmomSound} from './emom-sound';

type Phase = 'setup'|'ready'|'run'|'done';

const STORAGE_KEY = 'tools-emom';
/** The get-ready count before the first minute, in ms. */
const LEAD_MS = 10000;
const MIN_MINUTES = 1;
const MAX_MINUTES = 120;
/** The ring's circumference, for r=46 in its 100-wide viewBox. */
const RING = 2 * Math.PI * 46;

function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/**
 * An EMOM timer: every minute (or two, or three) on the minute, for a set
 * number of minutes. Three short beeps count into each round and a long one
 * starts it.
 *
 * Time is always read off the clock, never counted in ticks, so a phone that
 * dozes or drops frames comes back to the right second.
 */
@Component({
  selector: 'app-emom',
  templateUrl: './emom.page.html',
  styleUrls: ['./emom.page.scss'],
})
export class EmomPage implements OnInit, OnDestroy {
  readonly presets = [10, 15, 20, 30, 45, 60];
  readonly everyOptions = [1, 2, 3];
  readonly ring = RING;

  /** Total length, in minutes. Always a multiple of `every`. */
  minutes = 20;
  /** Minutes per round: 1 is a plain EMOM, 2 an E2MOM. */
  every = 1;
  soundOn = true;
  /** The phone is holding the beeps until the screen is tapped. */
  soundBlocked = false;

  phase: Phase = 'setup';
  paused = false;

  // what the running screen shows; only touched when a second turns over
  big = '';
  round = 1;
  left = '';
  /** The last three seconds of a round, or of the get-ready. */
  hot = false;
  /** Flips each time a round starts, to replay the flash. */
  flash = 0;

  /** The challenge he came from, to send him back to check in. */
  challengeId?: string;

  @ViewChild('ringFill') ringFill?: ElementRef<SVGCircleElement>;
  @ViewChild('totalFill') totalFill?: ElementRef<HTMLElement>;

  private readonly sound = new EmomSound();
  /** When the first minute starts (or started), on Date.now()'s clock. */
  private zeroAt = 0;
  /** Where the timer stood when it was paused, in ms from the first minute. */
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
      private readonly route: ActivatedRoute,
  ) {}

  ngOnInit() {
    this.challengeId =
        this.route.snapshot.queryParamMap.get('challenge') || undefined;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (this.everyOptions.includes(saved.every)) this.every = saved.every;
      if (Number.isFinite(saved.minutes)) this.setMinutes(saved.minutes);
      if (typeof saved.soundOn === 'boolean') this.soundOn = saved.soundOn;
    } catch {
      // a first visit, or storage is off: the defaults stand
    }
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

  get rounds(): number {
    return this.minutes / this.every;
  }

  get canShorten(): boolean {
    return this.minutes > this.every;
  }

  get canLengthen(): boolean {
    return this.minutes + this.every <= MAX_MINUTES;
  }

  get roundWord(): string {
    return this.every === 1 ? 'Minute' : 'Round';
  }

  get backLink(): string {
    return this.challengeId ? `/challenges/${this.challengeId}` : '/tools';
  }

  step(by: number) {
    this.setMinutes(this.minutes + by * this.every);
  }

  setMinutes(minutes: number) {
    const whole = Math.ceil(minutes / this.every) * this.every;
    this.minutes = Math.min(
        Math.floor(MAX_MINUTES / this.every) * this.every,
        Math.max(MIN_MINUTES, this.every, whole));
    this.save();
  }

  setEvery(every: number) {
    this.every = every;
    this.setMinutes(this.minutes);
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
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        minutes: this.minutes,
        every: this.every,
        soundOn: this.soundOn,
      }));
    } catch {
      // storage is off; it just won't be remembered
    }
  }

  // ----- running -----

  private get totalMs(): number {
    return this.minutes * 60000;
  }

  private get everyMs(): number {
    return this.every * 60000;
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

  private onFrame() {
    const t = Date.now() - this.zeroAt;
    if (t >= this.totalMs) {
      this.zone.run(() => this.finish());
      return;
    }
    this.drawProgress(t);
    this.plan(t);
    const second = Math.floor(t / 1000);
    if (second === this.lastSecond) return;
    this.lastSecond = second;
    const startsRound = second >= 0 && (second * 1000) % this.everyMs === 0;
    if (startsRound) navigator.vibrate?.(250);
    this.zone.run(() => {
      if (startsRound) this.flash++;
      this.render(t);
      this.changes.detectChanges();
    });
  }

  /**
   * Book the beep for the second after this one, on the audio clock. Booked
   * a second ahead it lands on time however late the next frame is.
   */
  private plan(t: number) {
    const next = Math.floor(t / 1000) + 1;
    if (next === this.plannedSecond) return;
    this.plannedSecond = next;
    if (!this.soundOn) return;
    const cue = this.cueFor(next * 1000);
    if (cue) this.sound.cue(cue, next * 1000 - t);
  }

  /** The beep that belongs at `ms` from the first minute, if any. */
  private cueFor(ms: number): Cue|undefined {
    if (ms >= this.totalMs) return 'finish';
    if (ms >= 0 && ms % this.everyMs === 0) return 'go';
    return this.msToNext(ms) <= 3000 ? 'tick' : undefined;
  }

  /** How long until the next round starts (or the first one, or the end). */
  private msToNext(t: number): number {
    return t < 0 ? -t : this.everyMs - (t % this.everyMs);
  }

  private render(t: number) {
    const toNext = this.msToNext(t);
    const seconds = Math.ceil(toNext / 1000);
    this.phase = t < 0 ? 'ready' : 'run';
    this.big = seconds < 60 ? String(seconds) : clock(toNext);
    this.hot = seconds <= 3;
    this.round = t < 0 ? 1 : Math.floor(t / this.everyMs) + 1;
    this.left = clock(this.totalMs - Math.max(0, t));
  }

  /** The ring and the bar move every frame, straight on the elements. */
  private drawProgress(t: number) {
    const span = t < 0 ? LEAD_MS : this.everyMs;
    const gone = 1 - this.msToNext(t) / span;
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
    // already booked, unless the phone was away as the last second began
    const booked = this.plannedSecond * 1000 >= this.totalMs;
    if (this.soundOn && !booked) this.sound.finish();
    navigator.vibrate?.([200, 100, 200, 100, 600]);
    this.changes.detectChanges();
  }
}
