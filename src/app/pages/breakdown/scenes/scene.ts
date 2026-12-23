import {Directive, EventEmitter, Input, OnDestroy, Output} from '@angular/core';

import {BreakdownData} from '../data/breakdown-data';

/**
 * What every scene of the Breakdown is built on.
 *
 * A scene is created when the story reaches it and destroyed when the story
 * moves on, so its entrance is simply what it does when it appears: CSS
 * animations run on their own, and anything scripted starts in
 * ngAfterViewInit. Coming back to a scene plays it again from the top.
 *
 * The page puts the scene in a fixed, portrait stage and handles moving
 * between scenes: a tap or click anywhere moves on, except on a button, a
 * link, a field, or anything inside an element marked `data-bb-hold`.
 */
@Directive()
export abstract class BreakdownScene implements OnDestroy {
  /** His year. Set before the scene is first checked, and never changes. */
  @Input() data!: BreakdownData;

  /** Ask the story to move on, as if he had tapped. */
  @Output() readonly advance = new EventEmitter<void>();

  /**
   * Emit true to stop a tap from moving on while he has something to do
   * here first (a guess to make), and false to let it again.
   */
  @Output() readonly hold = new EventEmitter<boolean>();

  private readonly teardowns: Array<() => void> = [];

  /**
   * Register something to undo when the scene goes: pass what `tween`,
   * `loop` and `countUp` return, and nothing outlives the scene.
   */
  protected cleanup(teardown: () => void): void {
    this.teardowns.push(teardown);
  }

  /** setTimeout that is cancelled if the scene goes first. */
  protected later(fn: () => void, ms: number): void {
    const timer = setTimeout(fn, ms);
    this.teardowns.push(() => clearTimeout(timer));
  }

  ngOnDestroy(): void {
    for (const teardown of this.teardowns.splice(0)) {
      try {
        teardown();
      } catch (e) {
        // one failed cleanup shouldn't strand the rest
      }
    }
  }
}
