import {Router} from '@angular/router';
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
/** How far ahead "My Qs" looks: as far as a Q can be taken. */
const MINE_DAYS_AHEAD = 120;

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

  /**
   * "My Qs": every Q the viewer has from today on, as one list, in place of
   * the week.
   */
  mineMode = false;
  mineLoading = false;
  mineFailed = false;
  private mineRows: Array<{row: AoRow, cell: Cell, day: string}> = [];
  private mineSeq = 0;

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
      private readonly router: Router,
  ) {}

  /**
   * A link can ask for a view (?show=mine, ?show=settlers). It is held until
   * the tabs it names exist, since they are built from data still loading.
   */
  private wanted = '';

  private readWanted() {
    const show = this.router.parseUrl(this.router.url).queryParams['show'];
    if (typeof show === 'string' && show) this.wanted = show.toLowerCase();
  }

  /** Picks the asked-for tab once it is there; true while still waiting. */
  private settleWanted(tabs: RegionTab[]): boolean {
    if (!this.wanted) return false;
    const slug = (key: string) => key.toLowerCase().replace(/\s+/g, '-');
    const tab = tabs.find(t => slug(t.key) === this.wanted);
    if (!tab) return true;
    this.filter = tab.key;
    this.wanted = '';
    return false;
  }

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
          // whose Qs "My Qs" lists just changed
          if (this.mineMode) this.myName ? this.loadMine() : this.leaveMine();
        });
    this.loadWeek();
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
  }

  /** Qs get claimed all day, so coming back to the page re-reads the week. */
  ionViewWillEnter() {
    this.readWanted();
    if (this.wanted) this.applyFilter();
    if (this.loading) return;
    this.cache.clear();
    this.loadWeek(true);
    if (this.mineMode) this.loadMine(true);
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

  /** The viewer's own upcoming Qs as one list, and back to the week. */
  toggleMine() {
    if (this.mineMode) {
      this.leaveMine();
      return;
    }
    this.mineMode = true;
    this.filterText = '';
    this.applyFilter();
    this.loadMine();
  }

  private leaveMine() {
    this.mineMode = false;
    this.mineSeq++;
    this.mineLoading = false;
    this.buildDayRows();
  }

  retryMine() {
    this.loadMine();
  }

  /**
   * Reads the line up from today as far ahead as a Q can be taken and keeps
   * the viewer's own. A quiet load leaves the list up while it re-reads.
   */
  private async loadMine(quiet = false) {
    const seq = ++this.mineSeq;
    const today = moment().startOf('day');
    this.mineFailed = false;
    this.mineLoading = !quiet;
    let lineup: QLineUp[];
    try {
      lineup = await orTimeout(this.qService.getQLineUp(
          today.format(FORMAT),
          today.clone().add(MINE_DAYS_AHEAD, 'days').format(FORMAT)));
    } catch {
      if (seq !== this.mineSeq) return;
      this.mineLoading = false;
      this.mineFailed = !quiet;
      return;
    }
    if (seq !== this.mineSeq) return;

    const mine = (slot: QLineUp) => !slot.closed &&
        (slot.qs ?? []).some(q => !!q && q.toLowerCase() === this.myName);
    this.mineRows =
        lineup.filter(mine)
            .sort(
                (a, b) => a.date.localeCompare(b.date) ||
                    a.ao.localeCompare(b.ao))
            .map(slot => {
              const date = moment(slot.date);
              const route = canonicalAoName(slot.ao);
              const cell = this.toCell(slot.ao, date, today, slot);
              cell.mine = true;
              cell.canRelease =
                  this.signedIn && !cell.past && cell.qs.length === 1;
              const row: AoRow = {
                name: slot.ao,
                route,
                key: slot.key ?? slot.ao,
                region: this.regionOf(route),
                mine: this.myAos.has(route),
                cells: [cell],
                open: 0,
              };
              return {row, cell, day: this.dayLabel(date, today)};
            });
    this.mineLoading = false;
    this.buildDayRows();
  }

  /** "Today", "Tomorrow", then "Thu, Dec 31". */
  private dayLabel(date: moment.Moment, today: moment.Moment): string {
    const daysOut = date.diff(today, 'days');
    if (daysOut === 0) return 'Today';
    if (daysOut === 1) return 'Tomorrow';
    return date.format(date.year() === today.year() ? 'ddd, MMM D' : 'ddd, MMM D, YYYY');
  }

  clearFilterText() {
    this.filterText = '';
    this.applyFilter();
  }

  selectDay(index: number) {
    this.selectedDay = index;
    this.buildDayRows();
  }

  /**
   * An open slot: one tap and the Q is the viewer's. The slot shows as his
   * at once and stays where it is on the page; if the line up refuses (most
   * likely someone beat him to it) the week is re-read to show who has it.
   */
  async claim(row: AoRow, cell: Cell) {
    if (cell.state !== 'open') return;
    const outcome =
        await this.qClaim.takeFor(this.slotFor(row, cell), name => {
          cell.state = 'taken';
          cell.qs = [name.toLowerCase()];
          cell.soon = false;
          this.markMine();
          this.applyFilter();
        });
    if (outcome === 'taken') {
      // the saved copy of this week doesn't have it yet
      this.cache.clear();
    } else if (outcome === 'refused') {
      this.reload();
    }
  }

  /**
   * The viewer's own Q: one tap and it's back on the sheet for someone
   * else. The slot shows as open at once; if the line up refuses, his Q is
   * put back as it was.
   */
  async release(row: AoRow, cell: Cell) {
    if (!cell.canRelease) return;
    const before = {state: cell.state, qs: cell.qs, soon: cell.soon};
    const mineBefore = this.mineRows;
    let closing = false;
    const changed = await this.qClaim.release(
        this.slotFor(row, cell),
        () => {
          const daysOut =
              moment(cell.date).diff(moment().startOf('day'), 'days');
          cell.state = 'open';
          cell.qs = [];
          cell.soon = daysOut >= 0 && daysOut <= WARNING_DAYS;
          this.mineRows = this.mineRows.filter(item => item.cell !== cell);
          this.markMine();
          this.applyFilter();
        },
        () => {
          // he closed the AO that day instead
          closing = true;
          cell.state = 'closed';
          cell.qs = [];
          cell.text = null;
          cell.soon = false;
          this.mineRows = this.mineRows.filter(item => item.cell !== cell);
          this.markMine();
          this.applyFilter();
        });
    if (!changed && closing) {
      // his name may be off without the day having closed: read it again
      this.reload();
      return;
    }
    if (!changed) {
      Object.assign(cell, before);
      this.mineRows = mineBefore;
      this.markMine();
      // "My Qs" rows sit outside the week, so markMine doesn't reach them
      if (before.state === 'taken') {
        cell.mine = true;
        cell.canRelease = true;
      }
      this.applyFilter();
      return;
    }
    this.cache.clear();
    // the week behind "My Qs" has that slot too
    if (this.mineMode) this.loadWeek(true);
  }

  private slotFor(row: AoRow, cell: Cell) {
    return {key: row.key, ao: row.name, route: row.route, date: cell.date};
  }

  /**
   * Re-read the week on show without dropping back to the skeleton, or
   * moving a phone off the day it is on.
   */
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

    this.build(start, lineup, quiet);
    this.loading = false;
  }

  private labelFor(offset: number): string {
    if (offset === 0) return 'This week';
    if (offset === 1) return 'Next week';
    if (offset === -1) return 'Last week';
    return offset > 0 ? `In ${offset} weeks` : `${- offset} weeks ago`;
  }

  private build(start: moment.Moment, lineup: QLineUp[], keepDay = false) {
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

    // a phone opens on today, or on the first day when today isn't in view;
    // a re-read of the same week leaves it on the day he picked
    if (!keepDay) {
      const todayIndex = this.days.findIndex(day => day.isToday);
      this.selectedDay = todayIndex >= 0 ? todayIndex : 0;
    }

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
    const waiting = this.settleWanted(tabs);
    if (!waiting && !tabs.some(tab => tab.key === this.filter)) {
      this.filter = 'all';
    }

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
    if (this.mineMode) {
      this.dayRows = this.mineRows;
      this.matchCount = this.mineRows.length;
      return;
    }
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
