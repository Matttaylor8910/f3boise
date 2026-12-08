import {Component, Input, OnChanges} from '@angular/core';
import {AoMomentum, pctChange} from 'src/app/util/momentum';

type Metric = 'posts'|'avg';

interface Row {
  ao: string;
  route: string;
  dir: 'up'|'down'|'flat';
  /** "+34", "−12", "0" */
  delta: string;
  /** "112 → 146" */
  change: string;
  isNew: boolean;
  /** Bar length, as a percent of half the track. */
  bar: number;
  /** Sparkline points: the whole run, and the recent window on top of it. */
  line: string;
  recent: string;
  tooltip: string;
}

/** Past this many AOs the list folds down to its two ends. */
const FOLD_OVER = 12;
const FOLD_KEEP = 5;

const SPARK_W = 100;
const SPARK_H = 24;
const SPARK_PAD = 3;

/**
 * Which AOs are speeding up and which are slowing down: each AO's change
 * from the window before to the recent one, as a bar off a shared zero line,
 * biggest gain first.
 */
@Component({
  selector: 'app-ao-momentum',
  templateUrl: './ao-momentum.component.html',
  styleUrls: ['./ao-momentum.component.scss'],
})
export class AoMomentumComponent implements OnChanges {
  @Input() data: AoMomentum[]|null|undefined;
  @Input() windowWeeks = 13;
  /** "BD" or "DD". */
  @Input() bbShort = 'BD';
  @Input() metric: Metric = 'posts';

  rows: Row[] = [];
  /** Rows on screen: all of them, or the two ends with the middle folded. */
  top: Row[] = [];
  bottom: Row[] = [];
  hidden = 0;
  showAll = false;
  sparkWeeks = 0;

  ngOnChanges() {
    this.build();
  }

  toggleAll() {
    this.showAll = !this.showAll;
    this.fold();
  }

  trackByAo(_: number, row: Row) {
    return row.ao;
  }

  private build() {
    const data = this.data ?? [];
    const metric = this.metric;
    const value = (row: AoMomentum, when: 'now'|'before') => row[when][metric];
    const diff = (row: AoMomentum) => value(row, 'now') - value(row, 'before');
    const most = Math.max(1e-9, ...data.map(row => Math.abs(diff(row))));
    this.sparkWeeks = data[0]?.spark.length ?? 0;

    this.rows = [...data]
                    .sort(
                        (a, b) => diff(b) - diff(a) ||
                            b.now.posts - a.now.posts)
                    .map(row => {
                      const delta = diff(row);
                      const shown = this.format(Math.abs(delta));
                      const zero = Number(shown) === 0;
                      const pct = pctChange(value(row, 'now'), value(row, 'before'));
                      const {line, recent} = this.spark(row.spark);
                      return {
                        ao: row.ao,
                        route: row.route,
                        dir: zero ? 'flat' as const :
                            delta > 0 ? 'up' as const : 'down' as const,
                        delta: zero ? '0' : `${delta > 0 ? '+' : '−'}${shown}`,
                        change: `${this.format(value(row, 'before'))} → ${
                            this.format(value(row, 'now'))}`,
                        isNew: row.isNew,
                        bar: zero ? 0 : Math.max(2, (Math.abs(delta) / most) * 100),
                        line,
                        recent,
                        tooltip: this.tooltip(row, pct),
                      };
                    });
    this.fold();
  }

  private fold() {
    if (this.showAll || this.rows.length <= FOLD_OVER) {
      this.top = this.rows;
      this.bottom = [];
      this.hidden = 0;
      return;
    }
    this.top = this.rows.slice(0, FOLD_KEEP);
    this.bottom = this.rows.slice(-FOLD_KEEP);
    this.hidden = this.rows.length - FOLD_KEEP * 2;
  }

  private format(value: number): string {
    return this.metric === 'avg' ? value.toFixed(1) :
                                   `${Math.round(value)}`;
  }

  private tooltip(row: AoMomentum, pct: number|undefined): string {
    const bd = this.bbShort;
    const change = pct === undefined ?
        'new' :
        `${pct >= 0 ? '+' : '−'}${Math.round(Math.abs(pct) * 100)}%`;
    return `${row.ao}, ${this.windowWeeks} weeks before → last ${
        this.windowWeeks} weeks (${change}): ` +
        `${row.before.posts} → ${row.now.posts} posts · ` +
        `${row.before.bds} → ${row.now.bds} ${bd}s · ` +
        `${row.before.avg.toFixed(1)} → ${row.now.avg.toFixed(1)} PAX per ${
            bd}`;
  }

  /** Each AO's line fills its own height: it shows the shape, not the size. */
  private spark(values: number[]): {line: string; recent: string} {
    const max = Math.max(1, ...values);
    const last = Math.max(1, values.length - 1);
    const points = values.map((value, index) => {
      const x = (index / last) * SPARK_W;
      const y = SPARK_H - SPARK_PAD -
          (value / max) * (SPARK_H - SPARK_PAD * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return {
      line: points.join(' '),
      // one point further back, so the recent stretch joins the rest
      recent: points.slice(-(this.windowWeeks + 1)).join(' '),
    };
  }
}
