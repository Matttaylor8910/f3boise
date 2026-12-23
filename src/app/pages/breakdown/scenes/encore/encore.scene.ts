import {AfterViewInit, ChangeDetectorRef, Component, ElementRef, ViewChild} from '@angular/core';

import {BreakdownScene} from '../scene';

/**
 * The very last thing: Sheets, out in the dark, with "only 40 more
 * minutes". It plays once with sound, then leaves the goodbye over its last
 * frame.
 *
 * He got here with a tap, which is what lets a browser play sound. Where
 * one still refuses (it happens when the scene is opened by its address),
 * the video plays muted and a button turns the sound on.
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

  /** Playing without sound because the browser wouldn't allow it. */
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
    void this.play();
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
    await this.play();
  }

  private async play(): Promise<void> {
    const video = this.video.nativeElement;
    video.muted = false;
    try {
      await video.play();
      this.muted = false;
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
