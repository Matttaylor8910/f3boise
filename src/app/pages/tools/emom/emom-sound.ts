/**
 * The timer's beeps, made with Web Audio so there is nothing to download and
 * they land on time. A browser only lets sound start from a tap, so `unlock`
 * is called from the Start button.
 */
export class EmomSound {
  private context?: AudioContext;

  /** Call from a tap: makes (or wakes) the audio context. */
  unlock() {
    try {
      if (!this.context) {
        const Ctor: typeof AudioContext|undefined =
            (window as any).AudioContext || (window as any).webkitAudioContext;
        if (!Ctor) return;
        this.context = new Ctor();
      }
      if (this.context.state !== 'running') {
        this.context.resume().catch(() => {});
      }
    } catch {
      // no sound on this device; the screen still counts down
    }
  }

  /** One of the three short beeps before a minute turns over. */
  tick() {
    this.tone(880, 0, 0.14);
  }

  /** The long one: go. */
  go() {
    this.tone(1320, 0, 0.6);
  }

  /** A lower one, for a timer with rests: ease off. */
  rest() {
    this.tone(587, 0, 0.6);
  }

  /** Two notes stepping down: the next rung of a ladder, one fewer. */
  down() {
    this.tone(1320, 0, 0.22);
    this.tone(990, 0.26, 0.5);
  }

  /** The last minute is done. */
  finish() {
    this.tone(1320, 0, 0.22);
    this.tone(1320, 0.3, 0.22);
    this.tone(1320, 0.6, 0.22);
    this.tone(1760, 0.9, 0.9);
  }

  close() {
    this.context?.close().catch(() => {});
    this.context = undefined;
  }

  private tone(frequency: number, delay: number, length: number) {
    const context = this.context;
    if (!context) return;
    // a phone coming back from the lock screen leaves the context suspended
    if (context.state !== 'running') context.resume().catch(() => {});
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
  }
}
