import {Component, Input, OnChanges, OnDestroy, OnInit} from '@angular/core';

/**
 * A row's worth of PAX as overlapping faces, with "+N" for the ones that
 * didn't fit. Give it everyone in the order they should show (Qs first, say)
 * and how many faces there's room for. It's a picture, not a control: put it
 * in a row that is itself the link.
 *
 * The ring round each face is cut from the surface behind it. On a row that
 * changes colour on hover, set --faces-ring on this element to match.
 */
@Component({
  selector: 'app-pax-faces',
  templateUrl: './pax-faces.component.html',
  styleUrls: ['./pax-faces.component.scss'],
})
export class PaxFacesComponent implements OnInit, OnChanges, OnDestroy {
  /** Everyone, in the order to show them. Repeats are dropped. */
  @Input() names: string[] = [];
  /** How many PAX there were, when that's more than the names given. */
  @Input() total?: number;
  /** Faces shown before the rest collapse into "+N". */
  @Input() max = 4;
  /** Faces shown instead on a screen narrower than narrowBelow. */
  @Input() narrowMax?: number;
  @Input() narrowBelow = 520;
  @Input() size = 28;

  faces: string[] = [];
  more = 0;

  private query?: MediaQueryList;
  private readonly onQueryChange = () => this.lay();

  ngOnInit() {
    this.watch();
    this.lay();
  }

  ngOnChanges() {
    this.watch();
    this.lay();
  }

  ngOnDestroy() {
    this.query?.removeEventListener('change', this.onQueryChange);
  }

  trackByName(_index: number, name: string) {
    return name;
  }

  /** Follow the screen across narrowBelow, when a narrow count was given. */
  private watch() {
    const media = this.narrowMax === undefined ?
        '' :
        `(max-width: ${this.narrowBelow - 1}px)`;
    if (this.query?.media === media) return;
    this.query?.removeEventListener('change', this.onQueryChange);
    this.query = media ? window.matchMedia(media) : undefined;
    this.query?.addEventListener('change', this.onQueryChange);
  }

  private lay() {
    const seen = new Set<string>();
    const everyone = (this.names ?? []).filter(name => {
      const key = name.trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const room = Math.max(
        0, this.query?.matches ? this.narrowMax ?? this.max : this.max);
    this.faces = everyone.slice(0, room);
    this.more = Math.max(
        0, Math.max(this.total ?? 0, everyone.length) - this.faces.length);
  }
}
