import {Component, Input, OnChanges} from '@angular/core';
import {UtilService} from 'src/app/services/util.service';

@Component({
  selector: 'app-pax-list-item',
  templateUrl: './pax-list-item.component.html',
  styleUrls: ['./pax-list-item.component.scss'],
})
export class PaxListItemComponent implements OnChanges {
  /** Any ranked PAX; only the name is read. */
  @Input() pax!: {name: string};
  @Input() subtext!: string;
  @Input() metric!: string;
  /** Small label under the metric ("BDs", "per week"). */
  @Input() unit = '';
  @Input() index!: number;
  @Input() showMore = false;

  limit = 10;
  smallLimit = 3;
  normalizedName = '';

  constructor(
      private readonly utilService: UtilService,
  ) {}

  ngOnChanges() {
    if (this.pax?.name) {
      this.normalizedName = this.utilService.normalizeName(this.pax.name);
    }
  }
}
