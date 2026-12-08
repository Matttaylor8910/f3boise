import {Component, Input, OnChanges} from '@angular/core';
import {Momentum, niceAxis, pctChange, PeriodStats, WeekPoint} from 'src/app/util/momentum';

type Metric = 'posts'|'avg'|'pax'|'newPax';
type Direction = 'up'|'down'|'flat';

interface Tile {
  key: Metric;
  label: string;
  value: string;
  dir: Direction;
  /** "12%", or "New" when there was nothing before. */
  delta: string;
  /** "from 1,532" */
  from: string;
  /** The same comparison against the same weeks last year, when known. */
  yearDir?: Direction;
  yearDelta?: string;
}

interface Column {
  week: WeekPoint;
  value: number;
  height: number;  // percent of the plot
  span: 'now'|'before'|'earlier';
  range: string;   // "Nov 3 – Nov 9"
}

/** A window's average, drawn as a line across the weeks it covers. */
interface MeanLine {
  span: 'now'|'before';
  left: number;
  width: number;
  bottom: number;
  label: string;
}

const METRICS: Array<{key: Metric; label: string; chart: string}> = [
  {key: 'posts', label: 'Posts', chart: 'Posts each week'},
  {key: 'avg', label: 'PAX per BD', chart: 'Average PAX per beatdown, each week'},
  {key: 'pax', label: 'Active PAX', chart: 'PAX who posted, each week'},
  {key: 'newPax', label: 'New PAX', chart: 'First-time PAX each week'},
];

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov',
  'Dec'
];

/**
 * The attendance trend: four headline numbers for the recent window, each
 * against the window before it, over a year of weekly columns. Picking a
 * number puts it on the chart.
 */
@Component({
  selector: 'app-attendance-trend',
  templateUrl: './attendance-trend.component.html',
  styleUrls: ['./attendance-trend.component.scss'],
})
export class AttendanceTrendComponent implements OnChanges {
  @Input() momentum?: Momentum;
  /** "BD" or "DD". */
  @Input() bbShort = 'BD';
  /** The page covers several AOs, so an event needs its AO named. */
  @Input() multiAo = false;

  metric: Metric = 'posts';
  tiles: Tile[] = [];
  /** The tiles two by two, the way they are laid out. */
  tilePairs: Tile[][] = [];
  columns: Column[] = [];
  ticks: Array<{value: string; bottom: number}> = [];
  months: Array<{label: string; left: number}> = [];
  means: MeanLine[] = [];
  chartTitle = '';
  summary = '';
  /** Index of the column under the pointer (or picked with the keyboard). */
  hover: number|null = null;
  /** Some week on the chart holds a big event. */
  hasEventWeek = false;

  ngOnChanges() {
    this.build();
  }

  setMetric(metric: Metric) {
    this.metric = metric;
    this.hover = null;
    this.build();
  }

  /** Arrow keys walk the weeks, so the readout isn't pointer-only. */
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

  /** A tap picks a week; tapping it again lets go. */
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

  format(value: number, metric: Metric = this.metric): string {
    if (metric === 'avg') return value.toFixed(1);
    return Math.round(value).toLocaleString('en-US');
  }

  /** "2 big events are", for the line that says they were set aside. */
  get eventCount(): string {
    const count = this.momentum?.events.length ?? 0;
    return count === 1 ? '1 big event is' : `${count} big events are`;
  }

  trackByKey(_: number, tile: Tile) {
    return tile.key;
  }

  private build() {
    const momentum = this.momentum;
    if (!momentum) {
      this.tiles = [];
      this.columns = [];
      return;
    }
    const {weeks, windowWeeks, now, before, lastYear} = momentum;
    const bd = this.bbShort;

    this.tiles = METRICS.map(({key, label}) => {
      const change = this.change(now[key], before[key]);
      const tile: Tile = {
        key,
        label: key === 'avg' ? `PAX per ${bd}` : label,
        value: this.format(now[key], key),
        dir: change.dir,
        delta: change.text,
        from: `from ${this.format(before[key], key)}`,
      };
      if (lastYear && lastYear.bds > 0) {
        const yearChange = this.change(now[key], lastYear[key]);
        tile.yearDir = yearChange.dir;
        tile.yearDelta = yearChange.text;
      }
      return tile;
    });

    this.tilePairs = [this.tiles.slice(0, 2), this.tiles.slice(2)];

    const metric = this.metric;
    this.chartTitle =
        METRICS.find(m => m.key === metric)!.chart.replace('beatdown', bd);
    const axis = niceAxis(
        Math.max(...weeks.map(week => week[metric])), metric !== 'avg');
    this.ticks = axis.ticks.map(
        tick => ({
          value: tick.toLocaleString('en-US'),
          bottom: (tick / axis.top) * 100,
        }));

    const total = weeks.length;
    this.hasEventWeek = weeks.some(week => week.events.length > 0);
    this.columns = weeks.map((week, index) => {
      const fromEnd = total - 1 - index;
      return {
        week,
        value: week[metric],
        height: (week[metric] / axis.top) * 100,
        span: fromEnd < windowWeeks ?
            'now' :
            fromEnd < windowWeeks * 2 ? 'before' : 'earlier',
        range: `${this.shortDate(week.start)} – ${
            this.shortDate(week.end)}`,
      };
    });

    // a month's name goes under the week that holds its first day
    this.months = [];
    weeks.forEach((week, index) => {
      const [year, month, day] = week.end.split('-').map(Number);
      if (day > 7) return;
      this.months.push({
        label: month === 1 ? `${year}` : MONTHS[month - 1],
        left: ((index + 0.5) / total) * 100,
      });
    });

    const nowWeeks = weeks.slice(total - windowWeeks);
    const beforeWeeks = weeks.slice(total - windowWeeks * 2, total - windowWeeks);
    const span = (windowWeeks / total) * 100;
    this.means = [
      this.meanLine('before', beforeWeeks, before, 100 - span * 2, span, axis.top),
      this.meanLine('now', nowWeeks, now, 100 - span, span, axis.top),
    ];

    const label = this.tiles.find(tile => tile.key === metric)!;
    this.summary = `${this.chartTitle}, last ${total} weeks. ${label.label}: ${
        label.value} in the last ${windowWeeks} weeks, ${label.from} in the ${
        windowWeeks} weeks before.`;
  }

  private meanLine(
      span: 'now'|'before', weeks: WeekPoint[], period: PeriodStats,
      left: number, width: number, top: number): MeanLine {
    const metric = this.metric;
    // PAX per BD is the window's own ratio; the others average the weeks
    const mean = metric === 'avg' ?
        period.avg :
        weeks.reduce((sum, week) => sum + week[metric], 0) /
            Math.max(1, weeks.length);
    const figure = metric === 'avg' || mean < 10 ?
        (Math.round(mean * 10) / 10).toLocaleString('en-US') :
        Math.round(mean).toLocaleString('en-US');
    return {
      span,
      left,
      width,
      bottom: (mean / top) * 100,
      label: metric === 'avg' ? `${figure} per ${this.bbShort}` :
                                `${figure} a week`,
    };
  }

  private change(now: number, before: number): {dir: Direction; text: string} {
    const pct = pctChange(now, before);
    if (pct === undefined) {
      return now > 0 ? {dir: 'up', text: 'New'} : {dir: 'flat', text: 'No change'};
    }
    const rounded = Math.round(Math.abs(pct) * 100);
    if (rounded === 0) return {dir: 'flat', text: 'No change'};
    return {dir: pct > 0 ? 'up' : 'down', text: `${rounded}%`};
  }

  private shortDate(date: string): string {
    const [, month, day] = date.split('-').map(Number);
    return `${MONTHS[month - 1]} ${day}`;
  }
}
