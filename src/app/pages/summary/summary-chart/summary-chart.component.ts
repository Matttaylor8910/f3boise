import {Component, Input, OnChanges} from '@angular/core';
import * as moment from 'moment';

/** What the chart needs of a month on the summary page. */
export interface ChartMonth {
  displayName: string;
  allPax: Set<string>;
  fngs: Set<string>;
  returnedPax: Set<string>;
  missingPax: Set<string>;
}

interface Column {
  /** "November 2026" */
  name: string;
  /** "Nov" */
  short: string;
  /** The year, under January and under the first column. */
  year: string;
  total: number;
  /** Posted the month before too. */
  stayed: number;
  /** Posted before, but not the month before. */
  back: number;
  fngs: number;
  /** Posted the month before and not this one. */
  gone: number;
  /** PAX against the month before; unset for the first month on record. */
  net?: number;
  /** The month still in progress: lighter, and nobody has dropped off yet. */
  partial: boolean;
  /** Wears its total on the cap without being pointed at. */
  labeled: boolean;
  stayedPct: number;
  backPct: number;
  fngsPct: number;
  gonePct: number;
}

interface Tick {
  label: string;
  value: number;
  bottom: number;
}

/** Columns on the chart: a year of full months and the one in progress. */
const MAX_COLUMNS = 13;
const STEPS = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];

/**
 * The year in one picture: a column a month, built from the PAX who kept
 * posting, the ones who came back and the FNGs, with the PAX who dropped
 * off hanging below the line.
 */
@Component({
  selector: 'app-summary-chart',
  templateUrl: './summary-chart.component.html',
  styleUrls: ['./summary-chart.component.scss'],
})
export class SummaryChartComponent implements OnChanges {
  /** Newest first, as the page holds them. Unset while they load. */
  @Input() months?: ChartMonth[];

  columns: Column[] = [];
  ticks: Tick[] = [];
  /** The plot's reach above and below the line, in PAX. */
  upMax = 1;
  downMax = 0;
  summary = '';
  /** The last set stays up, dimmed, while another region loads. */
  loading = false;
  hover: number|null = null;

  ngOnChanges() {
    if (!this.months) {
      this.loading = true;
      this.hover = null;
      return;
    }
    this.loading = false;
    this.hover = null;
    this.build(this.months);
  }

  private build(months: ChartMonth[]) {
    const shown = months.slice(0, MAX_COLUMNS).reverse();
    const thisMonth = moment().format('MMMM YYYY');
    // the month before the first column, when there is one, for its change
    let before: number|undefined = months[shown.length]?.allPax.size;

    const columns: Column[] = shown.map((month, i) => {
      const date = moment(month.displayName, 'MMMM YYYY');
      const total = month.allPax.size;
      const fngs = month.fngs.size;
      const back = month.returnedPax.size;
      const partial = month.displayName === thisMonth;
      const column: Column = {
        name: month.displayName,
        short: date.format('MMM'),
        year: i === 0 || date.month() === 0 ? date.format('YYYY') : '',
        total,
        stayed: Math.max(0, total - fngs - back),
        back,
        fngs,
        gone: partial ? 0 : month.missingPax.size,
        net: before === undefined ? undefined : total - before,
        partial,
        labeled: false,
        stayedPct: 0,
        backPct: 0,
        fngsPct: 0,
        gonePct: 0,
      };
      before = total;
      return column;
    });

    const maxUp = Math.max(1, ...columns.map(c => c.total));
    const maxDown = Math.max(0, ...columns.map(c => c.gone));
    const step = STEPS.find(s => maxUp / s <= 4) ?? STEPS[STEPS.length - 1];
    this.upMax = Math.ceil(maxUp / step) * step;
    // below the line the plot ends where the longest bar does
    this.downMax = maxDown;

    const span = this.upMax + this.downMax;
    this.ticks = [];
    for (let v = -Math.floor(maxDown / step) * step; v <= this.upMax;
         v += step) {
      this.ticks.push({
        value: v,
        label: Math.abs(v).toLocaleString('en-US'),
        bottom: ((this.downMax + v) / span) * 100,
      });
    }

    for (const c of columns) {
      c.stayedPct = (c.stayed / this.upMax) * 100;
      c.backPct = (c.back / this.upMax) * 100;
      c.fngsPct = (c.fngs / this.upMax) * 100;
      c.gonePct = this.downMax ? (c.gone / this.downMax) * 100 : 0;
    }

    // two totals are written on the chart: the biggest month and the last
    // full one. The rest are a hover, a tap or an arrow key away.
    const full = columns.filter(c => !c.partial);
    const latest = full[full.length - 1];
    const peak = full.reduce(
        (best, c) => c.total > (best?.total ?? -1) ? c : best,
        undefined as Column | undefined);
    if (latest) latest.labeled = true;
    if (peak) peak.labeled = true;

    this.columns = columns;
    this.summary = latest ? this.describe(latest, full[full.length - 2]) : '';
  }

  /** The last full month, in a sentence. */
  private describe(c: Column, prev?: Column): string {
    const month = c.name.split(' ')[0];
    const n = (count: number) => count.toLocaleString('en-US');
    let text = `${n(c.total)} PAX posted in ${month}: ${
        n(c.stayed)} who posted the month before, ${n(c.back)} back after ` +
        `time away and ${n(c.fngs)} ${c.fngs === 1 ? 'FNG' : 'FNGs'}.`;
    if (prev) {
      text += ` ${n(c.gone)} who posted in ${
          prev.name.split(' ')[0]} didn't.`;
    }
    return text;
  }

  get title(): string {
    const full = this.columns.filter(c => !c.partial).length;
    return full >= 12 ? 'The last 12 months' : 'Month by month';
  }

  get partial(): Column|undefined {
    return this.columns.find(c => c.partial);
  }

  netLabel(c: Column): string {
    if (c.net === undefined) return '';
    if (c.net === 0) return 'Same as the month before';
    return `${c.net > 0 ? 'Up' : 'Down'} ${
        Math.abs(c.net).toLocaleString('en-US')} from the month before`;
  }

  onKey(event: KeyboardEvent) {
    const last = this.columns.length - 1;
    if (last < 0) return;
    if (event.key === 'ArrowLeft') {
      this.hover = Math.max(0, (this.hover ?? last + 1) - 1);
    } else if (event.key === 'ArrowRight') {
      this.hover = Math.min(last, (this.hover ?? last - 1) + 1);
    } else if (event.key === 'Escape') {
      this.hover = null;
    } else {
      return;
    }
    event.preventDefault();
  }

  toggle(index: number) {
    this.hover = this.hover === index ? null : index;
  }

  /** Where the readout sits, kept inside the plot at either end. */
  get tipLeft(): number {
    if (this.hover === null || !this.columns.length) return 0;
    return ((this.hover + 0.5) / this.columns.length) * 100;
  }

  get tipAlign(): 'start'|'end' {
    return this.tipLeft < 50 ? 'start' : 'end';
  }

  trackByName(_: number, column: Column): string {
    return column.name;
  }
}
