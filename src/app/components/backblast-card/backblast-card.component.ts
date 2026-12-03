import {Component, Input, OnChanges} from '@angular/core';
import * as moment from 'moment';
import {UtilService} from 'src/app/services/util.service';
import {Backblast} from 'types';

/** How many faces the row shows before it falls back to "+N". */
const MAX_FACES = 4;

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
  faces: string[] = [];
  more = 0;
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

    // Qs lead the stack, then whoever else posted
    const seen = new Set<string>();
    const everyone: string[] = [];
    for (const name of [...bb.qs, ...bb.pax]) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      everyone.push(name);
    }
    this.faces = everyone.slice(0, MAX_FACES);
    this.more = Math.max(0, bb.pax.length - this.faces.length);

    this.label = `${this.heading}, ${date.format('dddd, MMMM D, YYYY')} at ${
        ao}, ${bb.pax.length} PAX`;
  }

  trackByName(_index: number, name: string) {
    return name;
  }
}
