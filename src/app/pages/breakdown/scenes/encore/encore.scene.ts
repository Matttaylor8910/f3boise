import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, ViewChild} from '@angular/core';

import {BreakdownScene} from '../scene';

/**
 * The very last thing: Sheets, out in the dark, with "only 40 more
 * minutes". It plays once, then leaves the goodbye over its last frame.
 *
 * It's loud and most men open this early or late, so nothing plays until he
 * says how: with sound, or quiet so the house stays asleep. Where a browser
 * refuses sound anyway, the video plays muted and a button turns it on.
 */
@Component({
  selector: 'app-bb-encore',
  templateUrl: './encore.scene.html',
  styleUrls: ['./encore.scene.scss'],
})
export class EncoreScene extends BreakdownScene implements AfterViewInit {
  @ViewChild('video', {static: true})
  private readonly video!: ElementRef<HTMLVideoElement>;

  readonly src = '/assets/wrapped/videos/only40moreminutes.mp4';

  /** He hasn't yet said whether he wants the sound: nothing plays. */
  waiting = true;
  /** Playing without sound: he asked for quiet, or the browser refused. */
  muted = false;
  ended = false;
  /** Nothing would play at all: the goodbye is shown on its own. */
  failed = false;

  constructor(private readonly changes: ChangeDetectorRef) {
    super();
  }

  ngAfterViewInit(): void {
    const video = this.video.nativeElement;
    this.cleanup(() => video.pause());
  }

  /** His answer to the sound warning starts the video. */
  async start(sound: boolean): Promise<void> {
    this.waiting = false;
    await this.play(sound);
  }

  onEnded(): void {
    this.ended = true;
  }

  onError(): void {
    this.failed = true;
    this.ended = true;
  }

  async unmute(): Promise<void> {
    const video = this.video.nativeElement;
    video.muted = false;
    this.muted = false;
    // from the top, so he hears all of it
    video.currentTime = 0;
    try {
      await video.play();
    } catch (e) {
      // still refused: carry on without sound
      video.muted = true;
      this.muted = true;
      void video.play().catch(() => undefined);
    }
    this.changes.detectChanges();
  }

  async again(): Promise<void> {
    this.ended = false;
    this.video.nativeElement.currentTime = 0;
    // the way he was last watching it
    await this.play(!this.muted);
  }

  private async play(sound: boolean): Promise<void> {
    const video = this.video.nativeElement;
    video.muted = !sound;
    try {
      await video.play();
      this.muted = !sound;
    } catch (e) {
      video.muted = true;
      this.muted = true;
      try {
        await video.play();
      } catch (e2) {
        this.failed = true;
        this.ended = true;
      }
    }
    this.changes.detectChanges();
  }
}
