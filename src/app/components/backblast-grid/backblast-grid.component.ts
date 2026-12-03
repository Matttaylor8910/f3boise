import {Component, Input, OnChanges} from '@angular/core';
import * as moment from 'moment';
import {Backblast} from 'types';

interface DayPill {
  /** 0..6 — Sunday=0, Saturday=6. */
  day: number;
  label: string;
  count: number;
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

@Component({
  selector: 'app-backblast-grid',
  templateUrl: './backblast-grid.component.html',
  styleUrls: ['./backblast-grid.component.scss'],
})
export class BackblastGridComponent implements OnChanges {
  @Input() title = 'Recent Backblasts';
  @Input() count?: number|null;
  @Input() backblasts?: Backblast[];
  /** Show a day-of-week control that narrows the rows down to a single day. */
  @Input() dayFilter = false;
  /**
   * Max rows to render. Applied after the day filter, so picking a day digs
   * past the most recent few and into the rest of `backblasts`.
   */
  @Input() limit?: number;

  /** Only the days that actually have a backblast, in Sun..Sat order. */
  dayPills: DayPill[] = [];
  /** null = every day. */
  selectedDay: number|null = null;
  visible: Backblast[] = [];
  /** How many backblasts match the selected day, before `limit`. */
  matching = 0;

  private byDay = new Map<number, Backblast[]>();

  ngOnChanges() {
    this.byDay = new Map();
    if (this.dayFilter) {
      for (const backblast of this.backblasts ?? []) {
        const day = moment(backblast.date).day();
        const list = this.byDay.get(day);
        if (list) {
          list.push(backblast);
        } else {
          this.byDay.set(day, [backblast]);
        }
      }
    }
    this.dayPills = [...this.byDay.keys()].sort((a, b) => a - b).map(day => ({
      day,
      label: DAY_LABELS[day],
      count: this.byDay.get(day)!.length,
    }));

    // the picked day can vanish when the data changes underneath us
    if (this.selectedDay !== null && !this.byDay.has(this.selectedDay)) {
      this.selectedDay = null;
    }
    this.applyFilter();
  }

  selectDay(day: number|null) {
    // tapping the active day again clears it
    this.selectedDay = day === this.selectedDay ? null : day;
    this.applyFilter();
  }

  /** The day filter only earns its place when there's a choice to make. */
  get showDays(): boolean {
    return this.dayFilter && this.dayPills.length > 1;
  }

  trackByBackblast(_index: number, backblast: Backblast) {
    return `${backblast.ao}_${backblast.date}`;
  }

  trackByDay(_index: number, pill: DayPill) {
    return pill.day;
  }

  private applyFilter() {
    const all = this.backblasts ?? [];
    const matches =
        this.selectedDay === null ? all : this.byDay.get(this.selectedDay)!;
    this.matching = matches.length;
    this.visible = this.limit ? matches.slice(0, this.limit) : matches;
  }
}
