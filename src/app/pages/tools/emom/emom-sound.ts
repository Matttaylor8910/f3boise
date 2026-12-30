export type Cue = 'tick'|'go'|'rest'|'down'|'finish';

/** Each cue as tones: [frequency, seconds after the cue, length]. */
const TONES: {[cue in Cue]: Array<[number, number, number]>} = {
  // one of the three short beeps before a change
  tick: [[880, 0, 0.14]],
  // the long one: go
  go: [[1320, 0, 0.6]],
  // a lower one, for a timer with rests: ease off
  rest: [[587, 0, 0.6]],
  // two notes stepping down: the next rung of a ladder, one fewer
  down: [[1320, 0, 0.22], [990, 0.26, 0.5]],
  finish: [[1320, 0, 0.22], [1320, 0.3, 0.22], [1320, 0.6, 0.22], [1760, 0.9, 0.9]],
};

/**
 * The timers' beeps, made with Web Audio so there is nothing to download.
 *
 * Three things keep them from going missing:
 *  - a cue is booked on the audio clock a second ahead, so a slow frame
 *    can't make it late or drop it;
 *  - while a timer runs a hum too quiet to hear keeps the speaker (a
 *    Bluetooth one above all) from dozing off and swallowing the next beep;
 *  - a phone takes the sound away when the app is left (to change the song,
 *    say). `wake` asks for it back on return, and when the phone wants a tap
 *    first, `blocked` says so, so the screen can ask for one.
 */
export class EmomSound {
  private context?: AudioContext;
  private hum?: OscillatorNode;
  private held = false;
  private pending = new Set<OscillatorNode>();
  private checking?: ReturnType<typeof setTimeout>;

  /** The phone is holding the sound back until the screen is tapped. */
  blocked = false;
  /** Told when `blocked` changes. */
  onBlocked?: () => void;

  /**
   * Call from a tap: makes the audio context, or wakes it. One the phone
   * wouldn't hand back is thrown out for a new one, which a tap can start.
   */
  unlock() {
    try {
      const Ctor: typeof AudioContext|undefined =
          (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctor) return;
      if (this.context && (this.blocked || this.context.state === 'closed')) {
        this.drop();
      }
      if (!this.context) {
        const context = this.context = new Ctor();
        context.addEventListener('statechange', () => {
          if (context === this.context) this.check();
        });
        if (this.held) this.startHum();
      }
      if (this.context.state !== 'running') {
        this.context.resume().catch(() => {});
      }
      this.checkSoon();
    } catch {
      // no sound on this device; the screen still counts down
    }
  }

  /** A timer is running (or has stopped): keep the speaker awake for it. */
  hold(on: boolean) {
    this.held = on;
    if (on) {
      this.startHum();
      this.checkSoon();
    } else {
      this.stopHum();
      this.setBlocked(false);
    }
  }

  /** Back from another app or the lock screen: ask for the sound back. */
  wake() {
    const context = this.context;
    if (!context || context.state === 'closed') return;
    // a context that says it's running can still be mute after a trip
    // away; stopping and starting it again is what brings it back
    const kick = context.state === 'running' ?
        context.suspend().then(() => context.resume()) :
        context.resume();
    kick.catch(() => {});
    this.checkSoon();
  }

  /** Play a cue `inMs` from now, on the audio clock. */
  cue(cue: Cue, inMs = 0) {
    const context = this.context;
    if (!context || context.state === 'closed') return;
    if (context.state !== 'running') {
      context.resume().catch(() => {});
      this.checkSoon();
    }
    for (const [frequency, after, length] of TONES[cue]) {
      this.tone(context, frequency, Math.max(0, inMs) / 1000 + after, length);
    }
  }

  /** Drop every cue that hasn't sounded yet (the timer was paused). */
  cancel() {
    for (const oscillator of this.pending) {
      try {
        oscillator.onended = null;
        oscillator.stop();
        oscillator.disconnect();
      } catch {
        // already over
      }
    }
    this.pending.clear();
  }

  tick() {
    this.cue('tick');
  }

  go() {
    this.cue('go');
  }

  rest() {
    this.cue('rest');
  }

  down() {
    this.cue('down');
  }

  finish() {
    this.cue('finish');
  }

  close() {
    clearTimeout(this.checking);
    this.held = false;
    this.drop();
  }

  private drop() {
    this.cancel();
    this.stopHum();
    this.context?.close().catch(() => {});
    this.context = undefined;
  }

  private tone(
      context: AudioContext, frequency: number, delay: number, length: number) {
    const at = context.currentTime + delay + 0.01;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    // a square wave carries over wind and a speaker playing music
    oscillator.type = 'square';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.3, at + 0.01);
    gain.gain.setValueAtTime(0.3, at + length - 0.04);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + length + 0.02);
    this.pending.add(oscillator);
    oscillator.onended = () => this.pending.delete(oscillator);
  }

  private startHum() {
    const context = this.context;
    if (!context || this.hum || context.state === 'closed') return;
    try {
      const hum = context.createOscillator();
      const gain = context.createGain();
      hum.frequency.value = 30;
      gain.gain.value = 0.001;
      hum.connect(gain).connect(context.destination);
      hum.start();
      this.hum = hum;
    } catch {
      // the beeps still play without it
    }
  }

  private stopHum() {
    try {
      this.hum?.stop();
      this.hum?.disconnect();
    } catch {
      // already over
    }
    this.hum = undefined;
  }

  /** Give the phone a moment to hand the sound back before asking for a tap. */
  private checkSoon() {
    clearTimeout(this.checking);
    this.checking = setTimeout(() => this.check(), 600);
  }

  private check() {
    this.setBlocked(
        this.held && !!this.context && this.context.state !== 'running');
  }

  private setBlocked(blocked: boolean) {
    if (blocked === this.blocked) return;
    this.blocked = blocked;
    this.onBlocked?.();
  }
}
