import {Component, NgZone, OnDestroy} from '@angular/core';
import {ActivatedRoute} from '@angular/router';
import * as moment from 'moment';
import {combineLatest, of, Subscription} from 'rxjs';
import {catchError, switchMap} from 'rxjs/operators';
import {aoCoords} from 'src/app/config/ao-coords';
import {AudienceService} from 'src/app/services/audience.service';
import {BackblastService} from 'src/app/services/backblast.service';
import {ChatMessage, ChatService} from 'src/app/services/chat.service';
import {FeatureFlagService} from 'src/app/services/feature-flag.service';
import {UpcomingBd, UpcomingBdService} from 'src/app/services/upcoming-bd.service';
import {UtilService} from 'src/app/services/util.service';
import {WorkoutService} from 'src/app/services/workout.service';
import {LatLng, milesBetween} from 'src/app/util/geo';
import {Workout} from 'types';

import {canonicalAoName, regionOfAo} from '../../../../constants';
import {DARK_MAP_STYLE} from '../map/map-style';

/** Where the finder last placed him, for "x mi away". */
const ORIGIN_KEY = 'f3.find.origin';
const WIDE = '(min-width: 1024px)';

/**
 * One workout: an AO on a day. When and where, who is leading, what he said
 * is coming, who has HC'd, and the way to say you'll be there. After the F3
 * app design's workout screen. Upcoming workouts everywhere open this.
 */
@Component({
  selector: 'app-workout',
  templateUrl: './workout.page.html',
  styleUrls: ['./workout.page.scss'],
})
export class WorkoutPage implements OnDestroy {
  /** The AO's backblast name, the key everything else goes by. */
  readonly ao: string;
  /** YYYY-MM-DD */
  readonly date: string;
  readonly name: string;

  loaded = false;
  bd?: UpcomingBd;
  workout?: Workout;
  /** The day has gone by; its backblast, when there is one. */
  past = false;
  backblastId?: string;

  region = '';
  kind = '';
  /** "Tomorrow · Tue, Dec 22" */
  dayLabel = '';
  /** "5:15 – 6:00 AM" */
  span = '';
  miles: number|null = null;
  directions: string|null = null;
  position?: LatLng;

  /** We know who this is: he can HC, take the Q and see who else is in. */
  known = false;
  /** Messaging is on for him: the preblast as written, and the channel. */
  preblast?: ChatMessage;
  channelId = '';

  wide = window.matchMedia(WIDE).matches;
  mapReady = !!(window as {google?: {maps?: unknown}}).google?.maps;
  mapOptions: google.maps.MapOptions = {};
  readonly canShare = !!navigator.share;
  copied = false;

  private readonly media = window.matchMedia(WIDE);
  private readonly onMedia = () => this.zone.run(() => this.wide = this.media.matches);
  private sub?: Subscription;
  private copiedTimer?: number;

  constructor(
      route: ActivatedRoute,
      public readonly utilService: UtilService,
      private readonly upcoming: UpcomingBdService,
      private readonly workoutService: WorkoutService,
      private readonly backblastService: BackblastService,
      private readonly audience: AudienceService,
      private readonly flags: FeatureFlagService,
      private readonly chatService: ChatService,
      private readonly zone: NgZone,
  ) {
    this.ao = canonicalAoName(route.snapshot.params['name'] ?? '');
    this.date = route.snapshot.params['date'] ?? '';
    this.name = this.utilService.normalizeName(this.ao);
    this.media.addEventListener('change', this.onMedia);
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

  ionViewWillEnter() {
    void this.load();
    this.sub?.unsubscribe();
    // what the Q wrote, and the AO's channel, for a man with messaging on
    this.sub = this.flags.has$('messaging')
                   .pipe(
                       switchMap(on => on ? combineLatest([
                         this.chatService.blast$(this.ao, 'preblast', this.date),
                         this.chatService.channelForAo$(this.ao),
                       ]) : of(undefined)),
                       catchError(() => of(undefined)),
                   )
                   .subscribe(found => {
                     this.preblast = found?.[0]?.message;
                     this.channelId = found?.[1]?.id || '';
                   });
  }

  ionViewDidLeave() {
    this.sub?.unsubscribe();
  }

  ngOnDestroy() {
    this.sub?.unsubscribe();
    this.media.removeEventListener('change', this.onMedia);
    window.clearTimeout(this.copiedTimer);
  }

  private async load() {
    const on = moment(this.date, 'YYYY-MM-DD', true);
    this.dayLabel = on.isValid() ? dayLabel(on) : '';
    this.past = on.isValid() && on.isBefore(moment(), 'day');
    this.region = (regionOfAo(this.ao) ?? '').replace(/-/g, ' ');
    void this.audience.isKnown().then(known => this.known = known);

    let workouts: Workout[] = [];
    try {
      workouts = await this.workoutService.getAllData();
    } catch (e) {
      // treated as not on the list
    }
    const workout = this.workout =
        workouts.find(each => this.workoutService.aoKey(each) === this.ao);
    if (workout) {
      this.kind = kindLabel(workout.workout_type);
      const times = (workout.workout_dates as Record<string, string[]|undefined>)[
          on.format('ddd')];
      this.span = times ? span(times[0], times[1]) : '';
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
    }

    try {
      this.bd = workout && on.isValid() ?
          await this.upcoming.find(this.ao, this.date) :
          undefined;
    } catch (e) {
      this.bd = undefined;
    }
    if (!this.bd && this.past) {
      try {
        const backblasts =
            await this.backblastService.getBackblastsForAo(this.ao);
        this.backblastId =
            backblasts.find(backblast => backblast.date === this.date)?.id;
      } catch (e) {
      }
    }
    this.loaded = true;
  }

  /** The Q, his co-Qs, then everyone who HC'd: each man once. */
  get committed(): string[] {
    if (!this.bd) return [];
    const seen = new Set<string>();
    return [this.bd.q ?? '', ...this.bd.coQs, ...this.bd.hcs]
        .map(name => name.trim().toLowerCase())
        .filter(name => name && !seen.has(name) && !!seen.add(name));
  }

  get committedNames(): string {
    const q = this.bd?.q?.trim().toLowerCase();
    return this.committed
        .map(name => this.utilService.normalizeName(name) + (name === q ? ' (Q)' : ''))
        .join(', ');
  }

  /** Preblasts go up the day before: until then there is nothing to HC on. */
  get soon(): boolean {
    return !!this.bd && this.bd.day !== 'later';
  }

  milesLabel(miles: number): string {
    return miles < 10 ? miles.toFixed(1) : String(Math.round(miles));
  }

  pinOptions(): google.maps.MarkerOptions {
    return {clickable: false, title: this.name};
  }

  async share() {
    const url = `${window.location.origin}/ao/${
        encodeURIComponent(this.ao)}/workout/${this.date}`;
    const text = `${this.name}, ${this.dayLabel}` +
        (this.span ? `, ${this.span}` : '') +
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
}

function dayLabel(on: moment.Moment): string {
  const days = on.clone().startOf('day').diff(moment().startOf('day'), 'days');
  const date = on.format('ddd, MMM D');
  return days === 0 ? `Today · ${date}` :
      days === 1 ? `Tomorrow · ${date}` : date;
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
  if (!start) return '';
  const from = clock(start);
  if (!end) return `${from.clock} ${from.meridiem}`;
  const to = clock(end);
  return from.meridiem === to.meridiem ?
      `${from.clock} – ${to.clock} ${to.meridiem}` :
      `${from.clock} ${from.meridiem} – ${to.clock} ${to.meridiem}`;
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
