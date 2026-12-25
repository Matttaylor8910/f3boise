import {ChangeDetectionStrategy, Component, Input} from '@angular/core';

import {PersonalPace} from '../challenge-pace';

/** Circumference of the percent ring (r = 26). */
const RING = 2 * Math.PI * 26;

/**
 * One PAX's own run at a challenge: his total against the goal, a chart of
 * it against an even pace, and what it takes from here.
 */
@Component({
  selector: 'app-my-progress',
  templateUrl: './my-progress.component.html',
  styleUrls: ['./my-progress.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyProgressComponent {
  @Input() pace!: PersonalPace;

  readonly ring = RING;

  /** How much of the ring is left unfilled. */
  get ringGap(): number {
    return RING * (1 - Math.min(this.pace.percent, 100) / 100);
  }

  trackByIndex(index: number): number {
    return index;
  }
}
