import {Component, OnDestroy, OnInit} from '@angular/core';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {QClaimService} from 'src/app/services/q-claim.service';
import {QService} from 'src/app/services/q.service';
import {UtilService} from 'src/app/services/util.service';
import {Pax, QLineUp} from 'types';

import {canonicalAoName, CANYON_AOS, CITY_OF_TREES_AOS, HIGH_DESERT_AOS, REGION_AGNOSTIC_AOS, SETTLERS_AOS} from '../../../../constants';

/** One day of the week on show: a column of the grid. */
interface DayCol {
  date: string;
  /** Short weekday, e.g. "Thu". */
  dow: string;
  /** Day of the month, e.g. "8". */
  num: string;
  /** "Thursday, December 8", for labels. */
  full: string;
  isToday: boolean;
  isPast: boolean;
  /** Beatdowns that day still without a Q, among the rows on show. */
  open: number;
  /** Beatdowns that day, among the rows on show. */
  total: number;
}

type CellState = 'none'|'taken'|'open'|'closed';

/** One AO on one day. */
interface Cell {
  ao: string;
  date: string;
  /** none: the AO doesn't meet. */
  state: CellState;
  qs: string[];
  /** The reason an AO is closed, when the line up gives one. */
  text: string|null;
  /** Open and close enough that it needs a Q now. */
  soon: boolean;
  /** Already happened, so an open slot can't be claimed any more. */
  past: boolean;
  /** The viewer has this Q. */
  mine: boolean;
  /** The viewer has it alone and it's still ahead, so he can give it back. */
  canRelease: boolean;
  /** Doesn't match the PAX filter. */
  dimmed: boolean;
}

/** One AO's week: a row of the grid. */
interface AoRow {
  /** Display name, e.g. "Camel's Back". */
  name: string;
  /** Backblast AO name (lowercase), the AO page route and Slack key. */
  route: string;
  /** The AO as the line up's backend spells it, for writing a Q back. */
  key: string;
  region: string;
  /** One of the viewer's own AOs. */
  mine: boolean;
  cells: Cell[];
  open: number;
}

interface RegionTab {
  key: string;
  label: string;
  count: number;
}

const FORMAT = 'YYYY-MM-DD';
const WEEK = 7;
/** An open slot this close (in days) is flagged as needing a Q. */
const WARNING_DAYS = 2;
/**
 * How long to wait on the line up. The shared HTTP service never rejects, so
 * without this a failed request would leave the skeleton up for good.
 */
const LOAD_TIMEOUT_MS = 15000;

function orTimeout<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>(
        (_, reject) => setTimeout(
            () => reject(new Error('timed out')), LOAD_TIMEOUT_MS)),
  ]);
}

const REGIONS: Array<{name: string, aos: Set<string>}> = [
  {name: 'City of Trees', aos: CITY_OF_TREES_AOS},
  {name: 'High Desert', aos: HIGH_DESERT_AOS},
  {name: 'Settlers', aos: SETTLERS_AOS},
  {name: 'Canyon', aos: CANYON_AOS},
];

/**
 * Who has the Q, a week at a time: AOs down the side, days across the top,
 * and every open slot a tap away from being the viewer's. The week on show
 * starts today and steps seven days either way.
 */
@Component({
  selector: 'app-q-line-up',
  templateUrl: './q-line-up.page.html',
  styleUrls: ['./q-line-up.page.scss'],
})
export class QLineUpPage implements OnInit, OnDestroy {
  /** Weeks from the one starting today; negative looks back. */
  weekOffset = 0;
  loading = true;
  failed = false;

  /** "Dec 3 – 9" */
  rangeLabel = '';
  /** "This week", "Next week", "In 3 weeks", "2 weeks ago" */
  weekLabel = 'This week';

  days: DayCol[] = [];
  /** The rows on show, after the region and PAX filters. */
  rows: AoRow[] = [];
  tabs: RegionTab[] = [];
  /** 'all', 'mine', or a region name. */
  filter = 'all';
  filterText = '';

  /** Index into `days` of the day a phone lists. */
  selectedDay = 0;
  /** The selected day's beatdowns, for the phone list. */
  dayRows: Array<{row: AoRow, cell: Cell, day?: string}> = [];
  /** Qs held by whoever the PAX filter names, over the week on show. */
  matchCount = 0;

  /** Counts over the rows on show. */
  slotCount = 0;
  filledCount = 0;
  openCount = 0;
  soonCount = 0;

  readonly skeletonRows = Array.from({length: 8});
  readonly skeletonCols = Array.from({length: WEEK});

  private all: AoRow[] = [];
  /** Line ups already fetched, by the first date of their week. */
  private readonly cache = new Map<string, QLineUp[]>();
  private loadSeq = 0;
  /** The viewer's PAX name, lowercase, or '' when nobody is known. */
  myName = '';
  /** Really signed in, not just a name picked from the roster. */
  signedIn = false;
  private myAos = new Set<string>();
  private paxSubscription?: Subscription;

  constructor(
      public readonly utilService: UtilService,
      private readonly qService: QService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly qClaim: QClaimService,
  ) {}

  ngOnInit() {
    this.paxSubscription =
        this.currentPaxService.current$.subscribe(async current => {
          const pax: Pax|undefined = current?.pax;
          this.signedIn = current?.source === 'auth';
          this.myName = pax?.name.toLowerCase() ?? '';
          const aos =
              pax ? await this.currentPaxService.getMyAos(pax.name) : [];
          this.myAos = new Set(aos.map(ao => ao.name));
          this.markMine();
          this.applyFilter();
        });
    this.loadWeek();
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
  }

  /** Qs get claimed all day, so coming back to the page re-reads the week. */
  ionViewWillEnter() {
    if (this.loading) return;
    this.cache.clear();
    this.loadWeek(true);
  }

  previousWeek() {
    this.weekOffset--;
    this.loadWeek();
  }

  nextWeek() {
    this.weekOffset++;
    this.loadWeek();
  }

  thisWeek() {
    if (this.weekOffset === 0) return;
    this.weekOffset = 0;
    this.loadWeek();
  }

  retry() {
    this.loadWeek();
  }

  setFilter(key: string) {
    this.filter = key;
    this.applyFilter();
  }

  /** Whether the PAX filter is set to the viewer's own name. */
  get showingMine(): boolean {
    return !!this.myName && this.filterText.trim().toLowerCase() === this.myName;
  }

  /** One tap to the viewer's own Qs, and one back. */
  toggleMine() {
    this.filterText =
        this.showingMine ? '' : this.utilService.normalizeName(this.myName);
    this.applyFilter();
  }

  clearFilterText() {
    this.filterText = '';
    this.applyFilter();
  }

  selectDay(index: number) {
    this.selectedDay = index;
    this.buildDayRows();
  }

  /** An open slot: the viewer takes the Q, once he has said he means it. */
  async claim(row: AoRow, cell: Cell) {
    const changed = await this.qClaim.take(this.slotFor(row, cell));
    if (changed) this.reload();
  }

  /** The viewer's own Q: back on the sheet for someone else. */
  async release(row: AoRow, cell: Cell) {
    const changed = await this.qClaim.release(this.slotFor(row, cell));
    if (changed) this.reload();
  }

  private slotFor(row: AoRow, cell: Cell) {
    return {key: row.key, ao: row.name, route: row.route, date: cell.date};
  }

  /** Re-read the week on show without dropping back to the skeleton. */
  private reload() {
    this.cache.clear();
    this.loadWeek(true);
  }

  trackByRow(_index: number, row: AoRow) {
    return row.route;
  }

  trackByDayRow(_index: number, item: {row: AoRow, cell: Cell}) {
    return `${item.cell.date}|${item.row.route}`;
  }

  trackByDate(_index: number, item: {date: string}) {
    return item.date;
  }

  /**
   * Loads the week on show. A quiet load keeps the grid up while it re-reads,
   * rather than dropping back to the skeleton.
   */
  private async loadWeek(quiet = false) {
    const seq = ++this.loadSeq;
    const start = moment().startOf('day').add(this.weekOffset * WEEK, 'days');
    const end = start.clone().add(WEEK - 1, 'days');
    const from = start.format(FORMAT);

    this.rangeLabel = start.month() === end.month() ?
        `${start.format('MMM D')} – ${end.format('D')}` :
        `${start.format('MMM D')} – ${end.format('MMM D')}`;
    this.weekLabel = this.labelFor(this.weekOffset);

    const cached = this.cache.get(from);
    if (!cached && !quiet) {
      this.loading = true;
      // the days head the skeleton while the Qs are on their way
      this.days = this.buildDays(start);
    }
    this.failed = false;

    let lineup: QLineUp[];
    try {
      lineup = cached ??
          await orTimeout(this.qService.getQLineUp(from, end.format(FORMAT)));
    } catch {
      if (seq !== this.loadSeq) return;
      this.loading = false;
      this.failed = !quiet;
      return;
    }
    // a newer week was asked for while this one was on its way
    if (seq !== this.loadSeq) return;
    this.cache.set(from, lineup);

    this.build(start, lineup);
    this.loading = false;
  }

  private labelFor(offset: number): string {
    if (offset === 0) return 'This week';
    if (offset === 1) return 'Next week';
    if (offset === -1) return 'Last week';
    return offset > 0 ? `In ${offset} weeks` : `${- offset} weeks ago`;
  }

  private build(start: moment.Moment, lineup: QLineUp[]) {
    const today = moment().startOf('day');
    this.days = this.buildDays(start);
    const dates = this.days.map(day => moment(day.date));

    const byAo = new Map<string, Map<string, QLineUp>>();
    const keys = new Map<string, string>();
    for (const slot of lineup) {
      const dayMap = byAo.get(slot.ao) ?? new Map<string, QLineUp>();
      dayMap.set(slot.date, slot);
      byAo.set(slot.ao, dayMap);
      keys.set(slot.ao, slot.key ?? slot.ao);
    }

    this.all =
        [...byAo.entries()]
            .map(([name, dayMap]) => {
              const route = canonicalAoName(name);
              const cells = dates.map(
                  m => this.toCell(
                      name, m, today, dayMap.get(m.format(FORMAT))));
              return {
                name,
                route,
                key: keys.get(name) ?? name,
                region: this.regionOf(route),
                mine: false,
                cells,
                open: 0,
              };
            })
            // an AO with nothing at all on this week has no row to show
            .filter(row => row.cells.some(cell => cell.state !== 'none'))
            .sort((a, b) => a.name.localeCompare(b.name));

    this.markMine();

    // a phone opens on today, or on the first day when today isn't in view
    const todayIndex = this.days.findIndex(day => day.isToday);
    this.selectedDay = todayIndex >= 0 ? todayIndex : 0;

    this.applyFilter();
  }

  private buildDays(start: moment.Moment): DayCol[] {
    const today = moment().startOf('day');
    return Array.from({length: WEEK}, (_, i) => {
      const m = start.clone().add(i, 'days');
      return {
        date: m.format(FORMAT),
        dow: m.format('ddd'),
        num: m.format('D'),
        full: m.format('dddd, MMMM D'),
        isToday: m.isSame(today, 'day'),
        isPast: m.isBefore(today, 'day'),
        open: 0,
        total: 0,
      };
    });
  }

  private toCell(
      ao: string, date: moment.Moment, today: moment.Moment,
      slot?: QLineUp): Cell {
    const qs = (slot?.qs ?? []).filter(q => !!q);
    const daysOut = date.diff(today, 'days');
    let state: CellState = 'none';
    if (slot) state = slot.closed ? 'closed' : qs.length ? 'taken' : 'open';
    return {
      ao,
      date: date.format(FORMAT),
      state,
      qs,
      text: slot?.closed ? slot.text : null,
      soon: state === 'open' && daysOut >= 0 && daysOut <= WARNING_DAYS,
      past: daysOut < 0,
      mine: false,
      canRelease: false,
      dimmed: false,
    };
  }

  private regionOf(route: string): string {
    if (REGION_AGNOSTIC_AOS.has(route)) return 'All regions';
    // an AO still out of bounds is filed under the name it will plant
    const settled = route.replace(/^otb /, '');
    return REGIONS.find(r => r.aos.has(route) || r.aos.has(settled))?.name ??
        'Elsewhere';
  }

  private markMine() {
    for (const row of this.all) {
      row.mine = this.myAos.has(row.route);
      for (const cell of row.cells) {
        cell.mine = !!this.myName && cell.qs.some(q => q.toLowerCase() === this.myName);
        // Giving a Q back clears the whole slot, so not with a co-Q on it
        cell.canRelease = cell.mine && this.signedIn && !cell.past &&
            cell.qs.length === 1;
      }
    }
  }

  /** Narrows the rows to the region and PAX picked, and recounts. */
  applyFilter() {
    const text = this.filterText.trim().toLowerCase();
    const matches = (cell: Cell) =>
        cell.qs.some(q => q.toLowerCase().includes(text));

    const tabs: RegionTab[] = [{key: 'all', label: 'All', count: this.all.length}];
    const mineCount = this.all.filter(row => row.mine).length;
    if (mineCount > 0) {
      tabs.push({key: 'mine', label: 'My AOs', count: mineCount});
    }
    for (const name of [...REGIONS.map(r => r.name), 'Elsewhere']) {
      const count = this.all.filter(row => this.inRegion(row, name)).length;
      if (count > 0) tabs.push({key: name, label: name, count});
    }
    this.tabs = tabs;
    if (!tabs.some(tab => tab.key === this.filter)) this.filter = 'all';

    this.rows = this.all.filter(row => {
      if (this.filter === 'mine' && !row.mine) return false;
      if (this.filter !== 'all' && this.filter !== 'mine' &&
          !this.inRegion(row, this.filter)) {
        return false;
      }
      // with a PAX typed in, only the AOs they're Qing stay
      return !text || row.cells.some(matches);
    });

    for (const day of this.days) {
      day.open = 0;
      day.total = 0;
    }
    this.slotCount = this.filledCount = this.openCount = this.soonCount = 0;
    for (const row of this.rows) {
      row.open = 0;
      row.cells.forEach((cell, i) => {
        cell.dimmed = !!text && !matches(cell);
        if (cell.state !== 'taken' && cell.state !== 'open') return;
        this.slotCount++;
        this.days[i].total++;
        if (cell.state === 'taken') {
          this.filledCount++;
          return;
        }
        if (cell.past) return;
        this.openCount++;
        row.open++;
        this.days[i].open++;
        if (cell.soon) this.soonCount++;
      });
    }

    this.buildDayRows();
  }

  /** An AO that belongs to every region shows under each of them. */
  private inRegion(row: AoRow, region: string): boolean {
    return row.region === region ||
        (row.region === 'All regions' && region !== 'Elsewhere');
  }

  private buildDayRows() {
    const text = this.filterText.trim();
    if (text) {
      // A phone shows one day at a time, which hides a PAX's Qs behind six
      // taps. With a name typed in, list the whole week's matches instead.
      const found: Array<{row: AoRow, cell: Cell, day: string}> = [];
      this.days.forEach((day, i) => {
        for (const row of this.rows) {
          const cell = row.cells[i];
          if (cell?.state === 'taken' && !cell.dimmed) {
            found.push({
              row,
              cell,
              day: day.isToday ? 'Today' : moment(day.date).format('ddd, MMM D'),
            });
          }
        }
      });
      this.dayRows = found;
      this.matchCount = found.length;
      return;
    }
    this.matchCount = 0;
    this.dayRows =
        this.rows.map(row => ({row, cell: row.cells[this.selectedDay]}))
            .filter(({cell}) => cell && cell.state !== 'none');
  }
}
