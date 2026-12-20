import {Component, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output} from '@angular/core';
import * as moment from 'moment';
import {aoCoords} from 'src/app/config/ao-coords';
import {UpcomingBd, UpcomingBdService} from 'src/app/services/upcoming-bd.service';
import {UtilService} from 'src/app/services/util.service';
import {WorkoutService} from 'src/app/services/workout.service';
import {LatLng, milesBetween} from 'src/app/util/geo';
import {Workout} from 'types';

import {regionOfAo} from '../../../../constants';
import {DARK_MAP_STYLE} from '../../pages/map/map-style';

interface Upcoming {
  bd: UpcomingBd;
  /** "Tomorrow", or "Tue, Dec 22" */
  dateLabel: string;
}

interface ScheduleRow {
  /** "Monday" */
  day: string;
  /** "5:15 – 6:00 AM" */
  time: string;
}

/** Days past tomorrow listed under "Coming up here". */
const DAYS_AHEAD = 13;
/** Where the finder last placed him, for "x mi from you". */
const ORIGIN_KEY = 'f3.find.origin';
const DAY_NAMES: Record<string, string> = {
  Sun: 'Sunday',
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
};
const DAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * What a man needs to post at an AO: when it meets, the next one and who is
 * leading it, where it is and how to get there. The AO page's Details tab,
 * and all of that page a guest sees.
 */
@Component({
  selector: 'app-ao-details',
  templateUrl: './ao-details.component.html',
  styleUrls: ['./ao-details.component.scss'],
})
export class AoDetailsComponent implements OnChanges, OnDestroy {
  /** The AO's backblast name, e.g. "old glory". */
  @Input() ao = '';
  /** Show what to expect at a first workout. */
  @Input() guest = false;
  /** Whether the AO is on the workout list at all, once that is known. */
  @Output() found = new EventEmitter<boolean>();

  loaded = false;
  workout?: Workout;
  name = '';
  region = '';
  kind = '';
  schedule: ScheduleRow[] = [];
  /** The next one on the calendar, and the ones after it. */
  next?: Upcoming;
  later: Upcoming[] = [];
  miles: number|null = null;
  directions: string|null = null;
  position?: LatLng;
  readonly canShare = !!navigator.share;
  copied = false;

  mapReady = !!(window as {google?: {maps?: unknown}}).google?.maps;
  mapOptions: google.maps.MapOptions = {};

  private copiedTimer?: number;

  constructor(
      public readonly utilService: UtilService,
      private readonly workoutService: WorkoutService,
      private readonly upcomingBdService: UpcomingBdService,
      private readonly zone: NgZone,
  ) {
    if (this.mapReady) {
      this.mapOptions = {
        mapTypeId: 'roadmap',
        disableDefaultUI: true,
        // a picture of where it is; the tap opens the maps app
        gestureHandling: 'none',
        clickableIcons: false,
        keyboardShortcuts: false,
        styles: window.matchMedia('(prefers-color-scheme: dark)').matches ?
            DARK_MAP_STYLE :
            null,
      };
      (window as {gm_authFailure?: () => void}).gm_authFailure = () =>
          this.zone.run(() => this.mapReady = false);
    }
  }

  ngOnChanges() {
    void this.load();
  }

  ngOnDestroy() {
    window.clearTimeout(this.copiedTimer);
  }

  private async load() {
    this.loaded = false;
    this.name = this.utilService.normalizeName(this.ao);
    let workouts: Workout[] = [];
    try {
      workouts = await this.workoutService.getAllData();
    } catch (e) {
      // treated as not on the list
    }
    this.workout =
        workouts.find(workout => this.workoutService.aoKey(workout) === this.ao);
    this.found.emit(!!this.workout);
    if (!this.workout) {
      this.loaded = true;
      return;
    }

    const workout = this.workout;
    this.region = regionOfAo(this.ao) ?? '';
    this.kind = kindLabel(workout.workout_type);
    this.schedule = DAY_ORDER
                        .filter(
                            day => (workout.workout_dates as
                                    Record<string, string[]|undefined>)[day])
                        .map(day => {
                          const [start, end] =
                              (workout.workout_dates as
                               Record<string, string[]>)[day];
                          return {day: DAY_NAMES[day], time: span(start, end)};
                        });

    this.position = aoCoords(this.ao);
    const origin = readOrigin();
    this.miles = origin && this.position ?
        milesBetween(origin, this.position) :
        null;
    const destination = workout.address ||
        (this.position ? `${this.position.lat},${this.position.lng}` : '');
    this.directions = destination ?
        'https://www.google.com/maps/dir/?api=1&destination=' +
            encodeURIComponent(destination) :
        null;
    this.loaded = true;

    // the calendar follows: today's, tomorrow's, then two weeks on
    try {
      const [today, tomorrow, after] = await Promise.all([
        this.upcomingBdService.getTodayRemaining(),
        this.upcomingBdService.getTomorrow(),
        this.upcomingBdService.getDaysAfterTomorrow(0, DAYS_AHEAD),
      ]);
      const mine = ([] as UpcomingBd[])
                       .concat(...[today, tomorrow, ...after].map(day => day.bds))
                       .filter(bd => bd.route === this.ao);
      const soon = mine.filter(bd => bd.day !== 'later');
      const listed = mine.map(bd => ({bd, dateLabel: dateLabel(bd)}));
      this.next = listed[0];
      this.later = listed.slice(1, 7);
      if (soon.length > 0) {
        // who has said he's going, for the ones close enough to have a say
        await this.upcomingBdService.fillHcs(soon);
      }
    } catch (e) {
      // the schedule above still says when it meets
    }
  }

  /** The Q plus everyone who HC'd. */
  committed(bd: UpcomingBd): number {
    const q = bd.q?.trim().toLowerCase();
    return (q ? 1 : 0) + bd.hcs.filter(name => name.toLowerCase() !== q).length;
  }

  milesLabel(miles: number): string {
    return miles < 10 ? miles.toFixed(1) : String(Math.round(miles));
  }

  /** "5:15 – 6:00 AM" for the next one, from its day's schedule. */
  get nextSpan(): string {
    if (!this.next || !this.workout) return '';
    const times = (this.workout.workout_dates as Record<string, string[]>)[
        moment(this.next.bd.date).format('ddd')];
    return times ? span(times[0], times[1]) : this.next.bd.time;
  }

  async share() {
    const url = `${window.location.origin}/ao/${
        encodeURIComponent(this.ao)}/details`;
    const text = `${this.name}: an F3 workout` +
        (this.workout?.address ? ` at ${this.workout.address}` : '');
    if (navigator.share) {
      try {
        await navigator.share({title: `F3 ${this.name}`, text, url});
      } catch (e) {
        // he closed the sheet
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      this.copied = true;
      window.clearTimeout(this.copiedTimer);
      this.copiedTimer = window.setTimeout(() => this.copied = false, 2000);
    } catch (e) {
      // no clipboard: nothing to say
    }
  }

  pinOptions(): google.maps.MarkerOptions {
    return {clickable: false, title: this.name};
  }
}

function kindLabel(type: string): string {
  const lower = (type || '').toLowerCase();
  if (lower.startsWith('ruck')) return 'Ruck';
  if (lower.startsWith('run')) return 'Run';
  return 'Bootcamp';
}

/** "05:15:00" -> {clock: "5:15", meridiem: "AM"} */
function clock(time: string): {clock: string, meridiem: string} {
  const [h, m] = time.split(':').map(Number);
  return {
    clock: `${h % 12 || 12}:${String(m).padStart(2, '0')}`,
    meridiem: h < 12 ? 'AM' : 'PM',
  };
}

/** "5:15 – 6:00 AM", or just the start when there is no end. */
function span(start?: string, end?: string): string {
  if (!start) return 'Time to be decided';
  const from = clock(start);
  if (!end) return `${from.clock} ${from.meridiem}`;
  const to = clock(end);
  return from.meridiem === to.meridiem ?
      `${from.clock} – ${to.clock} ${to.meridiem}` :
      `${from.clock} ${from.meridiem} – ${to.clock} ${to.meridiem}`;
}

function dateLabel(bd: UpcomingBd): string {
  if (bd.day === 'today') return 'Today';
  if (bd.day === 'tomorrow') return 'Tomorrow';
  return moment(bd.date).format('ddd, MMM D');
}

function readOrigin(): LatLng|undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(ORIGIN_KEY) ?? 'null');
    return typeof saved?.lat === 'number' && typeof saved?.lng === 'number' ?
        {lat: saved.lat, lng: saved.lng} :
        undefined;
  } catch (e) {
    return undefined;
  }
}
