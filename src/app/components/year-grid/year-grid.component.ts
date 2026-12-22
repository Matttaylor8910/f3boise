import {Component, ElementRef, Input, OnChanges, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {AlertController, ModalController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {AdminCapabilityService} from 'src/app/services/admin-capability.service';
import {BackblastService, PaxEditResult} from 'src/app/services/backblast.service';
import {UtilService} from 'src/app/services/util.service';
import {aoColor} from 'src/app/util/ao-colors';

import {Backblast} from '../../../../types';

import {DayDetailModalComponent} from '../day-detail-modal/day-detail-modal.component';

interface GridCell {
  date: string;
  popover?: string;
  color?: string;
  text?: string;
  backblastId?: string;
  count?: number;
  /** Letter colour that stays readable on top of `color`. */
  ink?: string;
  /** 1-5, how busy the day was next to the busiest (heatmap only). */
  level?: number;
  /** What a screen reader says for the day. */
  label?: string;
  /** Each beatdown he posted at that day (PAX grid only). */
  visits?: {ao: string; color: string; q: boolean}[];
  /** He posted at more than one AO that day, so the square shows each. */
  split?: boolean;
}

interface LegendItem {
  name: string;
  color: string;
  count: number;
}

interface MonthLabel {
  col: number;
  label: string;
}

interface Tip {
  text: string;
  x: number;
  y: number;
  below: boolean;
}

interface TimePeriod {
  name: string;
  year: number;
}

// boise started in 2021
const MIN_YEAR = 2021;
const MAX_YEAR = moment().year();
const THIS_PAST_YEAR = -1;
const FORMAT = 'YYYY/MM/DD';

// the heatmap steps from faint to full accent; the colours live in the scss
const HEATMAP_LEVELS = 5;

@Component({
  selector: 'app-year-grid',
  templateUrl: './year-grid.component.html',
  styleUrls: ['./year-grid.component.scss'],
})
export class YearGridComponent implements OnInit, OnChanges, OnDestroy {
  // the list of bds
  @Input() bds?: Backblast[];

  // when a name is passed in, we filter the BDs and only show this in the
  // context of a PAX
  @Input() name?: string;

  year: number = THIS_PAST_YEAR;
  years: number[] = [];
  yearOptions: TimePeriod[] = [];

  grid: (GridCell|undefined)[][] = [];
  legend: LegendItem[] = [];

  /** How many week columns the grid has, for the css grid. */
  cols = 0;
  months: MonthLabel[] = [];
  readonly weekdays = ['', 'Mon', '', 'Wed', '', 'Fri', ''];
  readonly levels = Array.from({length: HEATMAP_LEVELS}, (_, i) => i + 1);

  /** One line about the range on screen, e.g. "128 beatdowns · 24 Qs". */
  summary = '';

  /** Some day on screen holds more than one AO, so the legend explains it. */
  hasSplitDay = false;

  /** The hover label, placed over the day the pointer is on. */
  tip?: Tip;

  /** The backblasts behind each day in the current range. */
  private dayBds = new Map<string, Backblast[]>();

  @ViewChild('gridContainer', {static: false})
  gridContainer?: ElementRef<HTMLDivElement>;

  /**
   * Admins can fix a beatdown filed under the wrong day by dragging its
   * square to the right one.
   */
  canEdit = false;
  /** The day being dragged, and the day it is over. */
  dragFrom = '';
  dragOver = '';
  /** A move is being saved. */
  moving = false;
  private readonly today = moment().format(FORMAT);
  private adminSubscription?: Subscription;

  constructor(
      private readonly modalController: ModalController,
      private readonly host: ElementRef<HTMLElement>,
      private readonly adminCapability: AdminCapabilityService,
      private readonly backblastService: BackblastService,
      private readonly alertController: AlertController,
      private readonly toastController: ToastController,
      private readonly utilService: UtilService,
  ) {}

  ngOnInit() {
    this.adminSubscription = this.adminCapability.capabilities$.subscribe(
        caps => this.canEdit = caps.canEditArbitraryRoles);
    this.calculateThisPastYear();
  }

  ngOnDestroy() {
    this.adminSubscription?.unsubscribe();
  }

  // ── dragging a beatdown to the day it really happened (admins) ─────────

  canDrag(cell: GridCell): boolean {
    return this.canEdit && !this.moving && !!cell.popover &&
        (this.dayBds.get(cell.date)?.length ?? 0) > 0;
  }

  /** A day a dragged beatdown could land on: any other day up to today. */
  private canDrop(cell: GridCell): boolean {
    return !!this.dragFrom && cell.date !== this.dragFrom &&
        cell.date <= this.today;
  }

  onDragStart(cell: GridCell, event: DragEvent) {
    if (!this.canDrag(cell)) {
      event.preventDefault();
      return;
    }
    this.dragFrom = cell.date;
    this.hideTip();
    event.dataTransfer?.setData('text/plain', cell.date);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  onDragOver(cell: GridCell, event: DragEvent) {
    if (!this.canDrop(cell)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    this.dragOver = cell.date;
  }

  onDragLeave(cell: GridCell) {
    if (this.dragOver === cell.date) this.dragOver = '';
  }

  onDragEnd() {
    this.dragFrom = '';
    this.dragOver = '';
  }

  async onDrop(cell: GridCell, event: DragEvent) {
    const from = this.dragFrom;
    const ok = this.canDrop(cell);
    this.onDragEnd();
    if (!ok) return;
    event.preventDefault();
    await this.offerMove(from, cell.date);
  }

  /** Shows what would change, and moves it only when he says so. */
  private async offerMove(from: string, to: string) {
    const here = this.dayBds.get(from) ?? [];
    if (here.length === 0) return;
    const fromDay = moment(from, FORMAT);
    const toDay = moment(to, FORMAT);
    const describe = (bd: Backblast) => {
      const ao = this.utilService.normalizeName(bd.ao);
      const qs = (bd.qs ?? []).map(q => this.utilService.normalizeName(q));
      return `${ao} · ${bd.pax.length} PAX` +
          (qs.length ? ` · Q ${qs.join(', ')}` : '');
    };
    const days = `${fromDay.format('ddd, MMM D, YYYY')} → ${
        toDay.format('ddd, MMM D, YYYY')}`;
    const one = here.length === 1 ? here[0] : undefined;

    const alert = await this.alertController.create({
      header: one ? 'Move this backblast?' : 'Move which backblast?',
      subHeader: days,
      message: one ?
          `${describe(one)}${one.title ? '. ' + one.title.trim() : ''}. ` +
              'Its day changes on F3 Boise and F3 Nation. Nothing else does.' :
          'Its day changes on F3 Boise and F3 Nation. Nothing else does.',
      inputs: one ? [] : here.map((bd, i) => ({
        type: 'radio' as const,
        label: describe(bd),
        value: bd.id,
        checked: i === 0,
      })),
      buttons: [
        {text: 'Cancel', role: 'cancel'},
        {text: 'Move it', role: 'confirm'},
      ],
    });
    await alert.present();
    const {role, data} = await alert.onDidDismiss();
    if (role !== 'confirm') return;
    const id = one ? one.id : data?.values;
    const bd = here.find(b => b.id === id);
    if (!bd) return;

    this.moving = true;
    try {
      const result = await this.backblastService.editPax(
          bd.id, bd.qs ?? [], bd.pax, toDay.format('YYYY-MM-DD'));
      this.applyEdit(bd.id, result);
      const missed = result.nation === 'failed' || result.nation === 'skipped';
      await this.say(
          `Moved to ${toDay.format('ddd, MMM D, YYYY')}.` +
              (missed ?
                   ` F3 Nation wasn't updated: ${
                       result.nationNote ||
                       'it will be retried within the hour'}` :
                   ''),
          missed ? 8000 : 3500);
    } catch (e) {
      // the server's own words say what it would not do
      await this.say(
          (e as {message?: string})?.message || 'That didn\'t save. Try again.',
          6000, 'danger');
    } finally {
      this.moving = false;
    }
  }

  /** Puts a saved edit into the grid's own list and redraws, in place. */
  private applyEdit(id: string, result: PaxEditResult) {
    const mine = this.bds?.find(bd => bd.id === id);
    if (mine) {
      mine.qs = result.qs;
      mine.pax = result.pax;
      if (result.date) mine.date = result.date;
    }
    if (this.year === THIS_PAST_YEAR) {
      this.calculateThisPastYear();
    } else {
      this.calculateGrid();
    }
  }

  private async say(message: string, duration: number, color?: string) {
    const toast = await this.toastController.create(
        {message, duration, color, position: 'top'});
    await toast.present();
  }

  ngOnChanges() {
    this.calculateThisPastYear();
    // Scroll to the right after data changes
    setTimeout(() => {
      this.scrollToRight();
    }, 0);
  }

  get yearLabel(): string {
    if (this.year === THIS_PAST_YEAR) return 'This Past Year';
    return String(this.year);
  }

  get canGoPrev(): boolean {
    return this.year > MIN_YEAR || this.year === THIS_PAST_YEAR;
  }

  get canGoNext(): boolean {
    return this.year <= MAX_YEAR && this.year !== THIS_PAST_YEAR;
  }

  calculateGrid(start = `${this.year}/01/01`, end = `${this.year}/12/31`) {
    // if we have the pax name and their bds, build up a map of those BDs
    const bdMap = new Map<string, GridCell>();
    const dayBds = new Map<string, Backblast[]>();
    const years = new Set<number>();
    const aos = new Set<string>();
    const aoColorMap = new Map<string, string>();
    const aoCounts = new Map<string, number>();
    let largestPaxCount = 0;
    let bdCount = 0;
    let qCount = 0;
    let hasSplitDay = false;

    if (this.bds) {
      for (let bd of this.bds) {
        bd = {...bd};  // clone it
        const m = moment(bd.date);
        years.add(m.year());

        if (this.inRange(m.format(FORMAT), start, end)) {
          const date = m.format(FORMAT);
          dayBds.set(date, [...(dayBds.get(date) ?? []), bd]);
          bdCount++;
          const day = m.format('ddd, MMM D');

          // PAX grid
          if (this.name) {
            // show when they Q and show the date as a popover
            const lowerName = this.name.toLowerCase();
            const text =
                bd.qs.some(q => q.toLowerCase() === lowerName) ? 'Q' : '';
            if (text) qCount++;
            // load the color for this ao, and save it to to a map for future
            // bds at the same ao
            let color = aoColorMap.get(bd.ao);
            if (color === undefined) {
              color = aoColor(bd.ao);
              aoColorMap.set(bd.ao, color);
            }

            // a second beatdown that day shares the square with the first
            // instead of replacing it, the one he led in front
            const visit = {ao: bd.ao, color, q: !!text};
            const visits = [...(bdMap.get(date)?.visits ?? []), visit].sort(
                (a, b) => Number(b.q) - Number(a.q));
            const popover = `${day} · ${
                visits.map(v => v.q ? `${v.ao} (Q)` : v.ao).join(' + ')}`;
            const colors = Array.from(new Set(visits.map(v => v.color)));
            const split = colors.length > 1;
            if (split) hasSplitDay = true;

            bdMap.set(date, {
              text: visits.some(v => v.q) ? 'Q' : '',
              popover,
              color: split ? splitBackground(colors) : color,
              date,
              backblastId: bd.id,
              ink: split ? '#fff' : readableInk(color),
              label: popover,
              visits,
              split,
            });
            aos.add(bd.ao);
            aoCounts.set(bd.ao, (aoCounts.get(bd.ao) ?? 0) + 1);
          }

          // non-PAX grid
          else {
            // if there's already other BDs for this day, aggregate the total
            // count of PAX for the day
            let count = bd.pax.length;
            const existing = bdMap.get(date);
            if (existing?.count) {
              count += existing.count;
            }

            // show the # of PAX in the popover and leave the text blank
            const text = '';
            const popover = `${day} · ${count} PAX`;

            // keep track of the largest count
            if (count > largestPaxCount) {
              largestPaxCount = count;
            }

            // set the color to a blank string, we will set colors based on
            // total counts at the end
            bdMap.set(
                date, {text, popover, color: '', date, count, label: popover});
          }
        }
      }
    }

    // Check if there's any actual data in the grid
    const hasData = bdMap.size > 0;

    // build up a row for each day of the week, and populate with undefineds
    // until the first day of the year
    let current = moment(start);
    const grid: (GridCell|undefined)[][] = [[], [], [], [], [], [], []];
    for (let i = 0; i < current.day(); i++) {
      grid[i].push(undefined);
    }

    // fill out the rest of the grid, adding BD info when possible
    while (current.format(FORMAT) <= end) {
      const date = current.format(FORMAT);
      const cell = bdMap.get(date);

      // calculate non-PAX grid colors for cells with
      if (cell && !this.name) {
        const paxCount = cell.count || 0;
        cell.level = this.getHeatmapLevel(paxCount, largestPaxCount);
      }

      grid[current.day()].push(cell ?? {date});
      current = current.add(1, 'day');
    }

    // set the legend based on the AOs shown, the most visited first
    this.legend = Array.from(aos.values())
                      .map(name => ({
                             name,
                             color: aoColorMap.get(name)!,
                             count: aoCounts.get(name) ?? 0,
                           }))
                      .sort(
                          (a, b) => b.count - a.count ||
                              a.name.localeCompare(b.name));

    const plural = (n: number, word: string) =>
        `${n} ${word}${n === 1 ? '' : 's'}`;
    if (bdCount === 0) {
      this.summary = 'No beatdowns in this stretch';
    } else if (this.name) {
      this.summary = `${plural(bdCount, 'beatdown')} · ${plural(qCount, 'Q')}`;
    } else {
      this.summary = `${plural(bdCount, 'beatdown')} on ${
          plural(dayBds.size, 'day')}`;
    }

    // set the grid and years options
    this.grid = grid;
    this.cols = Math.max(...grid.map(row => row.length));
    this.months = this.buildMonthLabels(grid);
    this.tip = undefined;
    this.dayBds = dayBds;
    this.hasSplitDay = hasSplitDay;
    this.years = Array.from(years.values()).sort((a, b) => b - a);
    this.yearOptions = [
      {name: 'This Past Year', year: THIS_PAST_YEAR},
      ...this.years.map(year => ({name: String(year), year})),
    ];

    // Scroll to the right after grid is rendered
    setTimeout(() => {
      this.scrollToRight();
    }, 0);
  }

  private scrollToRight() {
    if (this.gridContainer?.nativeElement) {
      const container = this.gridContainer.nativeElement;
      container.scrollTo({
        left: container.scrollWidth,
        behavior: 'smooth',
      });
    }
  }

  goPrev() {
    if (this.year === THIS_PAST_YEAR) {
      this.year = MAX_YEAR - 1;
    } else {
      this.year--;
    }
    this.calculateGrid();
  }

  goNext() {
    if (this.year === MAX_YEAR) {
      this.year = THIS_PAST_YEAR;
      this.calculateThisPastYear();
    } else {
      this.year++;
      this.calculateGrid();
    }
  }

  setYear(year: number) {
    this.year = year;
    if (year === THIS_PAST_YEAR) {
      this.calculateThisPastYear();
    } else {
      this.calculateGrid();
    }
    // Scroll to the right after year change
    setTimeout(() => {
      this.scrollToRight();
    }, 0);
  }

  /** Opens the day sheet: every beatdown that day, or a nice empty state. */
  async cellClicked(cell?: GridCell) {
    if (!cell) return;
    const modal = await this.modalController.create({
      component: DayDetailModalComponent,
      componentProps: {
        date: cell.date,
        bds: this.dayBds.get(cell.date) ?? [],
        name: this.name,
      },
      cssClass: 'day-detail-modal',
      breakpoints: [0, 0.6, 1],
      initialBreakpoint: 0.6,
      handle: true,
    });
    await modal.present();
    // an admin moved or corrected a beatdown from the sheet: draw it where
    // it now belongs, without throwing the scroll position away
    const {role, data} =
        await modal.onDidDismiss<PaxEditResult&{id: string}>();
    if (role === 'edited' && data) this.applyEdit(data.id, data);
  }

  private calculateThisPastYear() {
    // Find the most recent backblast date
    let mostRecentDate: moment.Moment|null = null;
    if (this.bds && this.bds.length > 0) {
      for (const bd of this.bds) {
        const bdDate = moment(bd.date);
        if (!mostRecentDate || bdDate.isAfter(mostRecentDate)) {
          mostRecentDate = bdDate;
        }
      }
    }

    // If the most recent date is >365 days ago, use that year instead
    if (mostRecentDate) {
      const daysAgo = moment().diff(mostRecentDate, 'days');
      if (daysAgo > 365) {
        this.year = mostRecentDate.year();
        this.calculateGrid();
        return;
      }
    }

    // Otherwise calculate for the past year
    this.calculateGrid(
        moment().subtract(1, 'year').format(FORMAT), moment().format(FORMAT));
  }

  private inRange(date: string, start: string, end: string): boolean {
    return start <= date && date <= end;
  }


  /** 1 for the quietest days up to HEATMAP_LEVELS for the busiest. */
  private getHeatmapLevel(count: number, max: number): number {
    if (max <= 0) return 1;
    const level = Math.ceil((count / max) * HEATMAP_LEVELS);
    return Math.min(HEATMAP_LEVELS, Math.max(1, level));
  }

  /** A month name over the first week column that starts in that month. */
  private buildMonthLabels(grid: (GridCell|undefined)[][]): MonthLabel[] {
    const labels: MonthLabel[] = [];
    const cols = Math.max(...grid.map(row => row.length));
    let lastMonth = -1;
    for (let col = 0; col < cols; col++) {
      const first = grid.map(row => row[col]).find(cell => !!cell);
      if (!first) continue;
      const m = moment(first.date, FORMAT);
      if (m.month() !== lastMonth) {
        labels.push({col, label: m.format('MMM')});
        lastMonth = m.month();
      }
    }
    // a sliver of a month at the very start would sit on top of the next one
    if (labels.length > 1 && labels[1].col - labels[0].col < 3) labels.shift();
    return labels;
  }

  showTip(cell: GridCell, event: Event) {
    if (!cell.popover) return;
    const host = this.host.nativeElement.getBoundingClientRect();
    const box = (event.target as HTMLElement).getBoundingClientRect();
    // keep the label inside the card when the day is near an edge
    const x = Math.min(
        Math.max(box.left + box.width / 2 - host.left, 90), host.width - 90);
    const below = box.top - host.top < 40;
    const y = below ? box.bottom - host.top + 6 : box.top - host.top - 6;
    this.tip = {text: cell.popover, x, y, below};
  }

  hideTip() {
    this.tip = undefined;
  }

  trackByIndex(index: number): number {
    return index;
  }
}

/** One square cut on the diagonal into a band per AO, the first top left. */
function splitBackground(colors: string[]): string {
  const step = 100 / colors.length;
  const stops = colors.map(
      (c, i) => `${c} ${(i * step).toFixed(2)}% ${((i + 1) * step).toFixed(2)}%`);
  return `linear-gradient(135deg, ${stops.join(', ')})`;
}

/** Dark ink on light AO colours, white on dark ones. */
function readableInk(color: string): string {
  const hex = /^#?([0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return '#fff';
  const [r, g, b] = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? '#12161c' : '#fff';
}
