import {Component, OnDestroy, OnInit} from '@angular/core';
import {Router} from '@angular/router';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {BackblastService} from 'src/app/services/backblast.service';
import {CurrentPaxService, MyAo} from 'src/app/services/current-pax.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {WorkoutService} from 'src/app/services/workout.service';
import {Pax, Workout} from 'types';

import {CANYON_AOS, CITY_OF_TREES_AOS, DISCONTINUED_AOS, HIGH_DESERT_AOS, REGION_AGNOSTIC_AOS, SETTLERS_AOS} from '../../../../constants';

interface AoLink {
  name: string;
  normalizedName: string;
  route: string;
  /** When and where it meets, once the workout list has loaded. */
  meets?: AoMeets;
  /** Attendance at its latest beatdowns, once the backblasts have loaded. */
  recent?: AoRecent;
}

/** How many beatdowns the attendance bars on a tile cover. */
const RECENT_BDS = 10;

interface AoRecent {
  /** Oldest first; `pct` is the bar's height against the best of the run. */
  bars: Array<{pax: number, pct: number}>;
  /** "Last 10 beatdowns: 6, 8, 5 PAX", for a tooltip and screen readers. */
  label: string;
}

/** An AO's weekly schedule, from the workout list the app already loads. */
interface AoMeets {
  /** Sunday first; true on the days it meets. */
  days: boolean[];
  /** "Mon, Wed, Fri" */
  dayNames: string;
  /** Start times, e.g. "5:15 AM" or "5:15 & 6:00 AM". */
  times: string;
  /** "Bootcamp", "Running"... */
  type: string;
  /** Town it meets in, when the address names one. */
  city: string;
  avgPax: number;
}

interface ViewLink {
  title: string;
  detail: string;
  icon: string;
  route: string;
}

const DAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

interface RegionSection {
  name: string;
  route: string;
  aos: AoLink[];
  /** Posts across the region's AOs in each of the last full weeks. */
  weekly?: AoRecent;
}

/** How many full weeks the region's posts chart covers. */
const REGION_WEEKS = 10;

interface SearchResult {
  name: string;
  kind: 'PAX'|'AO';
  route: string;
}

const MAX_RESULTS = 20;

/**
 * The stats hub: search for a PAX or an AO, jump to your own AOs, and browse
 * every region. This is where the AO tree lives now that it's out of the
 * side menu.
 */
@Component({
  selector: 'app-ao-directory',
  templateUrl: './ao-directory.page.html',
  styleUrls: ['./ao-directory.page.scss'],
})
export class AoDirectoryPage implements OnInit, OnDestroy {
  query = '';
  results: SearchResult[] = [];
  searchLoading = false;

  pax?: Pax;
  myAos: MyAo[] = [];

  regions: RegionSection[] = [];
  regionAgnostic: AoLink[] = [];
  discontinued: AoLink[] = [];
  aoCount = 0;
  /** Set once the workout list is in, so a tile can say it has no schedule. */
  schedulesLoaded = false;

  readonly dayLetters = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

  /** Stats that span more than one AO. */
  readonly views: ViewLink[] = [
    {
      title: 'All of Boise',
      detail: 'Every AO and region, all time',
      icon: 'globe-outline',
      route: '/ao/all',
    },
    {
      title: 'Double Downs',
      detail: 'The second workout of the day',
      icon: 'layers-outline',
      route: '/dd/all',
    },
    {
      title: 'Kotter report',
      detail: 'Who could use a call',
      icon: 'call-outline',
      route: '/ao/all/kotter',
    },
    {
      title: 'Monthly summary',
      detail: 'PAX, Qs and FNGs by month',
      icon: 'calendar-outline',
      route: '/summary',
    },
  ];

  private paxEntries: SearchResult[] = [];
  private aoEntries: SearchResult[] = [];
  private paxSubscription?: Subscription;

  constructor(
      public readonly utilService: UtilService,
      private readonly router: Router,
      private readonly paxService: PaxService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly workoutService: WorkoutService,
      private readonly backblastService: BackblastService,
  ) {}

  ngOnInit() {
    const regionAgnostic = REGION_AGNOSTIC_AOS;
    const toLinks = (aos: Set<string>) =>
        Array.from(aos)
            .filter(ao => !regionAgnostic.has(ao))
            .map(ao => this.toLink(ao));

    this.regions = [
      {name: 'Canyon', route: '/region/canyon', aos: toLinks(CANYON_AOS)},
      {
        name: 'City of Trees',
        route: '/region/city-of-trees',
        aos: toLinks(CITY_OF_TREES_AOS)
      },
      {
        name: 'High Desert',
        route: '/region/high-desert',
        aos: toLinks(HIGH_DESERT_AOS)
      },
      {name: 'Settlers', route: '/region/settlers', aos: toLinks(SETTLERS_AOS)},
    ];
    this.regionAgnostic = Array.from(regionAgnostic).map(ao => this.toLink(ao));
    this.discontinued = Array.from(DISCONTINUED_AOS).map(ao => this.toLink(ao));

    const allAos: AoLink[] = [...this.regionAgnostic];
    this.regions.forEach(region => allAos.push(...region.aos));
    this.aoCount = allAos.length;
    this.loadSchedules(allAos);
    this.loadRecent(allAos);
    this.aoEntries = allAos.map(
        (ao): SearchResult =>
            ({name: ao.normalizedName, kind: 'AO', route: ao.route}));

    this.paxSubscription =
        this.currentPaxService.pax$.subscribe(async (pax: Pax|undefined) => {
          this.pax = pax;
          this.myAos = pax ? await this.currentPaxService.getMyAos(pax.name) :
                             [];
        });
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
  }

  async search() {
    const query = this.query.trim().toLowerCase();
    if (!query) {
      this.results = [];
      return;
    }

    if (this.paxEntries.length === 0) {
      this.searchLoading = true;
      try {
        const allPax = await this.paxService.getAllData();
        this.paxEntries =
            allPax
                .map((pax): SearchResult => ({
                       name: this.utilService.normalizeName(pax.name),
                       kind: 'PAX',
                       route: `/pax/${pax.name.toLowerCase()}`,
                     }))
                .sort((a, b) => a.name.localeCompare(b.name));
      } finally {
        this.searchLoading = false;
      }
    }

    const matches = (entry: SearchResult) =>
        entry.name.toLowerCase().includes(query);
    const startsWith = (entry: SearchResult) =>
        entry.name.toLowerCase().startsWith(query);

    // AOs first (there are few of them), then PAX, prefix matches on top
    const aos = this.aoEntries.filter(matches);
    const pax = this.paxEntries.filter(matches);
    const rank = (list: SearchResult[]) =>
        [...list.filter(startsWith), ...list.filter(e => !startsWith(e))];
    this.results = [...rank(aos), ...rank(pax)].slice(0, MAX_RESULTS);
  }

  clearSearch() {
    this.query = '';
    this.results = [];
  }

  go(route: string) {
    this.router.navigateByUrl(route);
  }

  /** My AOs carry the schedule of the matching directory tile. */
  meetsFor(name: string): AoMeets|undefined {
    for (const region of this.regions) {
      const ao = region.aos.find(link => link.name === name);
      if (ao) return ao.meets;
    }
    return this.regionAgnostic.find(link => link.name === name)?.meets;
  }

  /**
   * Puts meeting days on the tiles. The workout list is one cached request
   * the rest of the app makes anyway; without it the tiles are just names.
   */
  private async loadSchedules(aos: AoLink[]) {
    let workouts: Workout[];
    try {
      workouts = await this.workoutService.getAllData();
    } catch (e) {
      return;
    }
    const byAo = new Map<string, Workout>();
    workouts.forEach(
        workout => byAo.set(this.workoutService.aoKey(workout), workout));
    for (const ao of aos) {
      const workout = byAo.get(ao.name);
      if (workout) ao.meets = this.toMeets(workout);
    }
    this.schedulesLoaded = true;
  }

  /**
   * Puts the attendance bars on the tiles, from the backblast list the rest
   * of the app shares. Without it the tiles keep their average.
   */
  private async loadRecent(aos: AoLink[]) {
    let bds;
    try {
      bds = await this.backblastService.getAllData();
    } catch (e) {
      return;
    }
    // newest first, so the first ten seen for an AO are its latest
    const sorted = [...bds].sort((a, b) => b.date.localeCompare(a.date));
    const counts = new Map<string, number[]>();
    for (const bd of sorted) {
      const key = bd.ao.toLowerCase();
      const list = counts.get(key) ?? [];
      counts.set(key, list);
      if (list.length < RECENT_BDS) list.push(bd.pax.length);
    }
    this.setRegionWeeks(sorted);
    for (const ao of aos) {
      const list = counts.get(ao.name);
      if (!list || list.length < 2) continue;
      const oldestFirst = [...list].reverse();
      const max = Math.max(...oldestFirst, 1);
      ao.recent = {
        bars: oldestFirst.map(
            pax => ({pax, pct: Math.max(8, Math.round(pax / max * 100))})),
        label: `Last ${oldestFirst.length} beatdowns: ${
            oldestFirst.join(', ')} PAX`,
      };
    }
  }

  /**
   * Posts a week across each region's AOs, for the last ten full weeks. The
   * week in progress is left off so the last bar isn't a false dip.
   */
  private setRegionWeeks(bds: Array<{ao: string, date: string, pax: string[]}>) {
    // weeks run Sunday to Saturday; index 0 is the oldest
    const thisWeek = moment().startOf('week');
    const first = thisWeek.clone().subtract(REGION_WEEKS, 'weeks');
    const from = first.format('YYYY-MM-DD');
    const to = thisWeek.format('YYYY-MM-DD');
    for (const region of this.regions) {
      const names = new Set(region.aos.map(ao => ao.name));
      const totals = new Array<number>(REGION_WEEKS).fill(0);
      for (const bd of bds) {
        if (bd.date < from || bd.date >= to) continue;
        if (!names.has(bd.ao.toLowerCase())) continue;
        const week = Math.floor(moment(bd.date).diff(first, 'days') / 7);
        if (week >= 0 && week < REGION_WEEKS) totals[week] += bd.pax.length;
      }
      const max = Math.max(...totals, 1);
      region.weekly = {
        bars: totals.map(
            pax => ({pax, pct: Math.max(4, Math.round(pax / max * 100))})),
        label: `Posts a week, last ${REGION_WEEKS} weeks: ${totals.join(', ')}`,
      };
    }
  }

  recentFor(name: string): AoRecent|undefined {
    for (const region of this.regions) {
      const ao = region.aos.find(link => link.name === name);
      if (ao) return ao.recent;
    }
    return this.regionAgnostic.find(link => link.name === name)?.recent;
  }

  private toMeets(workout: Workout): AoMeets|undefined {
    const dates = workout.workout_dates ?? {};
    const days = DAY_KEYS.map(day => !!dates[day]);
    if (!days.some(Boolean)) return undefined;

    const starts = Array.from(new Set(DAY_KEYS.map(day => dates[day]?.[0])
                                          .filter((t): t is string => !!t)))
                       .sort();
    const short = (time: string) => {
      const [hour, minute] = time.split(':').map(Number);
      return {text: `${hour % 12 || 12}:${String(minute).padStart(2, '0')}`, pm: hour >= 12};
    };
    const parts = starts.map(short);
    // one AM/PM when every start shares it: "5:15 & 6:00 AM"
    const samePeriod = parts.every(part => part.pm === parts[0].pm);
    const times = samePeriod ?
        `${parts.map(part => part.text).join(' & ')} ${parts[0].pm ? 'PM' : 'AM'}` :
        parts.map(part => `${part.text} ${part.pm ? 'PM' : 'AM'}`).join(' & ');

    return {
      days,
      dayNames: DAY_KEYS.filter((_, i) => days[i]).join(', '),
      times,
      type: workout.workout_type ?? '',
      city: this.cityOf(workout.address),
      avgPax: Math.round(workout.avg_pax_count ?? 0),
    };
  }

  /** "Meridian" from "2400 S Stoddard Rd, Meridian, ID 83642". */
  private cityOf(address: string|null): string {
    const match = address?.match(/^(.*?),\s*(?:ID|Idaho)\b/);
    if (!match) return '';
    const last = match[1].split(',').pop() ?? '';
    // a plus code in place of a street ("VFGV+CJP Emmett") isn't the town
    return last.split(' ').filter(word => word && !word.includes('+')).join(' ');
  }

  private toLink(ao: string): AoLink {
    return {
      name: ao,
      normalizedName: this.utilService.normalizeName(ao),
      route: `/ao/${ao}/stats`,
    };
  }
}
