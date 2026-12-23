import {ChangeDetectionStrategy, Component, Input} from '@angular/core';

import {biggerPhoto, BreakdownPerson} from '../data/breakdown-data';

/**
 * A man's face in a circle, for any scene: his Slack photo at a usable
 * size, or his initial on a tint of his own when he has none (or it won't
 * load). Size it from outside by giving the element a width; the initial
 * scales with it.
 *
 *   <app-bb-face [person]="mate" style="width: 64px"></app-bb-face>
 */
@Component({
  selector: 'app-bb-face',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <img *ngIf="src && !broken" [src]="src" alt="" draggable="false"
        (error)="broken = true" />
    <svg *ngIf="!src || broken" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="20" [attr.fill]="tint"></circle>
      <text x="20" y="21.5" text-anchor="middle" dominant-baseline="middle">{{ initial }}</text>
    </svg>
  `,
  styles: [`
    :host {
      display: block;
      flex: none;
      width: 48px;
      aspect-ratio: 1;
      border-radius: 50%;
      overflow: hidden;
      background: #0e1218;
    }
    img, svg {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    text {
      fill: #f6f2ea;
      font: 700 20px 'Barlow Condensed', 'Arial Narrow', sans-serif;
      text-transform: uppercase;
    }
  `],
})
export class FaceComponent {
  /** Anyone with a name and maybe a photo: every person in the data fits. */
  @Input() person?: Pick<BreakdownPerson, 'displayName'|'photoUrl'>|null;
  /** Ask Slack for a bigger picture, for a face shown large. */
  @Input() large = false;

  broken = false;

  get src(): string|null {
    return biggerPhoto(this.person?.photoUrl, this.large ? 512 : 192);
  }

  get initial(): string {
    return (this.person?.displayName ?? '?').trim().charAt(0) || '?';
  }

  /** A dark tint that is always the same for the same man. */
  get tint(): string {
    const name = this.person?.displayName ?? '';
    let hash = 0;
    for (let i = 0; i < name.length; i++) {
      hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
    }
    return `hsl(${hash % 360}, 38%, 26%)`;
  }
}
