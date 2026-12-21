import {Router} from '@angular/router';
import {Component, OnDestroy, OnInit} from '@angular/core';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {CurrentPaxService, MyAo} from 'src/app/services/current-pax.service';
import {UpcomingBd, UpcomingBdService, UpcomingDay} from 'src/app/services/upcoming-bd.service';
import {UtilService} from 'src/app/services/util.service';
import {Pax} from 'types';

import {CANYON_AOS, CITY_OF_TREES_AOS, HIGH_DESERT_AOS, SETTLERS_AOS} from '../../../../constants';

interface TomorrowBd extends UpcomingBd {
  region: string;
  /** One of the viewer's own AOs. */
  mine: boolean;
  /** Maps link that routes to the AO's address, when it has one. */
  directions: string|null;
}

/** Everything starting at the same time, side by side. */
interface TimeSlot {
  time: string;
  hour: string;
  meridiem: string;
  /** "5:15 AM", for screen readers. */
  label: string;
  bds: TomorrowBd[];
}

/** A day after tomorrow, in the shorter form the week ahead uses. */
interface WeekDay {
  date: string;
  /** "Sat" */
  weekday: string;
  /** "Dec 5" */
  dateLabel: string;
  /** "Saturday, Dec 5", for screen readers. */
  label: string;
  openCount: number;
  bds: TomorrowBd[];
}

interface RegionTab {
  key: string;
  label: string;
  count: number;
}

/**
 * How long to wait on the calendar. The shared HTTP service never rejects, so
 * without this a failed request would leave the skeleton up for good.
 */
const LOAD_TIMEOUT_MS = 15000;

/** Days after tomorrow shown at first, and added per scroll. */
const FIRST_DAYS = 14;
const MORE_DAYS = 7;

const REGIONS: Array<{name: string, route: string, aos: Set<string>}> = [
  {name: 'City of Trees', route: '/region/city-of-trees', aos: CITY_OF_TREES_AOS},
  {name: 'High Desert', route: '/region/high-desert', aos: HIGH_DESERT_AOS},
  {name: 'Settlers', route: '/region/settlers', aos: SETTLERS_AOS},
  {name: 'Canyon', route: '/region/canyon', aos: CANYON_AOS},
];

/**
 * Every beatdown happening tomorrow, grouped by region, with the Q named or
 * the slot flagged as open. When the viewer is a linked PAX, their AOs come
 * first.
 */
@Component({
  selector: 'app-tomorrow',
  templateUrl: './tomorrow.page.html',
  styleUrls: ['./tomorrow.page.scss'],
})
export class TomorrowPage implements OnInit, OnDestroy {
  loaded = false;
  /** The calendar didn't answer. */
  failed = false;
  tomorrowLabel = moment().add(1, 'day').format('dddd, MMMM D');
  slots: TimeSlot[] = [];
  tabs: RegionTab[] = [];
  /** 'all', 'mine', or a region name. */
  filter = 'all';
  total = 0;
  openCount = 0;
  hcCount = 0;

  /** The days after tomorrow loaded so far, as filtered. */
  week: WeekDay[] = [];

  private all: TomorrowBd[] = [];
  private later: Array<{day: UpcomingDay, bds: TomorrowBd[]}> = [];
  /** How many days past tomorrow have been asked for. */
  private daysLoaded = 0;
  loadingMore = false;
  private myAos: MyAo[] = [];
  private paxSubscription?: Subscription;

  constructor(
      public readonly utilService: UtilService,
      private readonly upcomingBdService: UpcomingBdService,
      private readonly currentPaxService: CurrentPaxService,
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
        this.currentPaxService.pax$.subscribe(async (pax: Pax|undefined) => {
          this.myAos = pax ? await this.currentPaxService.getMyAos(pax.name) :
                             [];
          this.buildGroups();
        });
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  async ionViewDidEnter() {
    this.readWanted();
    if (this.wanted) this.buildGroups();
    await this.load();
  }

  retry() {
    this.load();
  }

  private async load() {
    this.failed = false;
    let tomorrow: UpcomingDay;
    try {
      tomorrow = await Promise.race([
        this.upcomingBdService.getTomorrow(),
        new Promise<never>(
            (_, reject) => setTimeout(
                () => reject(new Error('timed out')), LOAD_TIMEOUT_MS)),
      ]);
    } catch {
      // keep whatever is already on screen; only an empty page says so
      this.failed = !this.loaded;
      return;
    }
    this.failed = false;
    this.all = tomorrow.bds.map(bd => this.toBd(bd));
    this.openCount = this.all.filter(bd => !bd.q).length;
    this.buildGroups();
    this.loaded = true;

    // the rest of the week follows below; tomorrow doesn't wait on it
    this.loadWeek();

    // HCs hit the network, so fill them in after the list is up
    await this.refreshHcs();

    // A home-screen PWA comes back from the background without re-entering
    // the page, so re-read the HCs when it does.
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** The first two weeks; scrolling brings in the rest a week at a time. */
  private async loadWeek() {
    this.later = [];
    this.daysLoaded = 0;
    await this.loadMore(FIRST_DAYS);
  }

  /**
   * Adds the next stretch of days. Called by the infinite scroll as the end
   * of the page nears, and by the button under the list.
   */
  async loadMore(count = MORE_DAYS, event?: Event) {
    if (!this.loadingMore) {
      this.loadingMore = true;
      const skip = this.daysLoaded;
      try {
        const days =
            await this.upcomingBdService.getDaysAfterTomorrow(skip, count);
        this.later.push(...days.map(
            day => ({day, bds: day.bds.map(bd => this.toBd(bd))})));
        this.daysLoaded = skip + count;
        this.buildGroups();
      } catch {
        // tomorrow still stands on its own; the next scroll tries again
      }
      this.loadingMore = false;
    }
    (event?.target as HTMLIonInfiniteScrollElement | undefined)?.complete();
  }

  ionViewWillLeave() {
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** PAX HC right up until the beatdown, so this is run on every return. */
  /** A PAX took a Q or changed his HC on one of the cards. */
  onCommit() {
    this.openCount = this.all.filter(bd => !bd.q).length;
    this.buildGroups();
  }

  private async refreshHcs() {
    await this.upcomingBdService.fillHcs(this.all);
    // the summary counts HCs, so refresh it
    this.buildGroups();
  }

  private readonly onVisibilityChange = () => {
    if (document.visibilityState === 'visible') this.refreshHcs();
  };

  private toBd(bd: UpcomingBd): TomorrowBd {
    const region = REGIONS.find(r => r.aos.has(bd.route));
    const directions = bd.address ?
        'https://www.google.com/maps/dir/?api=1&destination=' +
            encodeURIComponent(bd.address) :
        null;
    return {
      ...bd,
      region: region?.name ?? 'Elsewhere',
      mine: false,
      directions,
    };
  }

  setFilter(key: string) {
    this.filter = key;
    this.buildGroups();
  }

  trackBySlot(_index: number, slot: TimeSlot) {
    return slot.time;
  }

  trackByDay(_index: number, day: WeekDay) {
    return day.date;
  }

  trackByBd(_index: number, bd: TomorrowBd) {
    return bd.route + bd.start;
  }

  private buildGroups() {
    const mine = new Set(this.myAos.map(ao => ao.name));
    const later = this.later.reduce<TomorrowBd[]>(
        (list, entry) => list.concat(entry.bds), []);
    for (const bd of [...this.all, ...later]) {
      bd.mine = mine.has(this.utilService.normalizeName(bd.ao).toLowerCase());
    }

    this.total = this.all.length;
    this.hcCount =
        this.all.reduce((sum, bd) => sum + this.committedCount(bd), 0);

    const tabs: RegionTab[] =
        [{key: 'all', label: 'All', count: this.all.length}];
    const mineCount = this.all.filter(bd => bd.mine).length;
    if (mineCount > 0) {
      tabs.push({key: 'mine', label: 'My AOs', count: mineCount});
    }
    for (const name of [...REGIONS.map(r => r.name), 'Elsewhere']) {
      const count = this.all.filter(bd => bd.region === name).length;
      if (count > 0) tabs.push({key: name, label: name, count});
    }
    this.tabs = tabs;
    const waiting = this.settleWanted(tabs);
    if (!waiting && !tabs.some(tab => tab.key === this.filter)) {
      this.filter = 'all';
    }

    const matches = (bd: TomorrowBd) => this.filter === 'all' ||
        (this.filter === 'mine' ? bd.mine : bd.region === this.filter);
    const shown = this.all.filter(matches);
    this.week = this.later
                    .map(({day, bds}) => {
                      const date = moment(day.date);
                      const dayBds = bds.filter(matches);
                      return {
                        date: day.date,
                        weekday: date.format('ddd'),
                        dateLabel: date.format('MMM D'),
                        label: day.label,
                        openCount: dayBds.filter(bd => !bd.q).length,
                        bds: dayBds,
                      };
                    })
                    .filter(day => day.bds.length > 0);
    const byTime = new Map<string, TomorrowBd[]>();
    for (const bd of shown) {
      const list = byTime.get(bd.start);
      if (list) {
        list.push(bd);
      } else {
        byTime.set(bd.start, [bd]);
      }
    }
    this.slots = [...byTime.keys()]
                     // no time on the calendar sorts last
                     .sort((a, b) => (a || '99').localeCompare(b || '99'))
                     .map(start => {
                       const bds = byTime.get(start)!;
                       // the viewer's AOs lead their time slot
                       bds.sort(
                           (a, b) => Number(b.mine) - Number(a.mine) ||
                               a.ao.localeCompare(b.ao));
                       const [hour, meridiem] = (bds[0].time || '').split(' ');
                       return {
                         time: start,
                         hour: hour || 'TBD',
                         meridiem: meridiem ?? '',
                         label: bds[0].time || 'Time to be decided',
                         bds,
                       };
                     });
  }

  /** The Q plus everyone who HC'd, the same count the pill under each shows. */
  private committedCount(bd: TomorrowBd): number {
    const q = bd.q?.trim().toLowerCase();
    const others = bd.hcs.filter(name => name.toLowerCase() !== q).length;
    return (q ? 1 : 0) + others;
  }
}
