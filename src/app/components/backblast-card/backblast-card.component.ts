import {Component, Input, OnChanges} from '@angular/core';
import * as moment from 'moment';
import {UtilService} from 'src/app/services/util.service';
import {Backblast} from 'types';

/** One backblast as a full-width row: date, title, who led, who came. */
@Component({
  selector: 'app-backblast-card',
  templateUrl: './backblast-card.component.html',
  styleUrls: ['./backblast-card.component.scss'],
})
export class BackblastCardComponent implements OnChanges {
  @Input() backblast!: Backblast;

  day = '';
  month = '';
  weekday = '';
  heading = '';
  qNames = '';
  /** The Qs, then whoever else posted, for the row's faces. */
  everyone: string[] = [];
  label = '';

  constructor(private readonly utilService: UtilService) {}

  ngOnChanges() {
    const bb = this.backblast;
    if (!bb) return;

    const date = moment(bb.date);
    this.day = date.format('D');
    // the year only earns its space once the list reaches back past this one
    this.month =
        date.year() === moment().year() ? date.format('MMM') :
                                          date.format('MMM \'YY');
    this.weekday = date.format('ddd');

    const ao = this.utilService.normalizeName(bb.ao);
    this.heading = bb.title?.trim() || `${ao} backblast`;
    this.qNames =
        bb.qs.map(q => this.utilService.normalizeName(q)).join(', ');

    this.everyone = [...bb.qs, ...bb.pax];

    this.label = `${this.heading}, ${date.format('dddd, MMMM D, YYYY')} at ${
        ao}, ${bb.pax.length} PAX`;
  }
}
