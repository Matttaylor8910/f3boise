import {Component, ElementRef, HostListener, Input, NgZone, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {isInstalledApp} from 'src/app/util/installed-app';
import {GoogleMap} from '@angular/google-maps';
import {Router} from '@angular/router';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {aoCoords} from 'src/app/config/ao-coords';
import {BackblastService} from 'src/app/services/backblast.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {UpcomingBd, UpcomingBdService, UpcomingDay} from 'src/app/services/upcoming-bd.service';
import {UtilService} from 'src/app/services/util.service';
import {LatLng, milesBetween} from 'src/app/util/geo';

import {regionOfAo} from '../../../../constants';
import {DARK_MAP_STYLE} from '../../pages/map/map-style';

type Kind = 'bootcamp'|'ruck'|'run';

interface FindBd extends UpcomingBd {
  /** "City of Trees", or '' for an AO that belongs to no one region. */
  region: string;
  kind: Kind;
  /** "Bootcamp", "Ruck", "Run": the badge on the card. */
  kindLabel: string;
  /** "5:15" and "AM", for the big time on the card. */
  hour: string;
  meridiem: string;
  position?: LatLng;
  /** Straight-line miles from the viewer, once we know where he is. */
  miles: number|null;
  /** Maps link that routes to the AO, when it has an address or a pin. */
  directions: string|null;
}

interface DayPill {
  date: string;
  /** "Tomorrow", or "Tue" */
  label: string;
  /** "Dec 22" */
  sub: string;
  count: number;
}

interface Pin {
  bd: FindBd;
  position: LatLng;
  options: google.maps.MarkerOptions;
}

type LocationState =
    /** Not asked yet. */
    'off'|'asking'|'on'|
    /** He, or his device settings, said no. */
    'denied'|
    /** Allowed, but the device couldn't work it out. */
    'failed';

/** Days after tomorrow a man can pick from. */
const DAYS_AHEAD = 6;
/** With his location known, the map frames this many of the closest. */
const NEAREST_ON_MAP = 6;
const LOAD_TIMEOUT_MS = 15000;
/** Where he was last time, so the list is in order before the device answers. */
const ORIGIN_KEY = 'f3.find.origin';
/** The Treasure Valley, until there are pins to frame. */
const VALLEY: LatLng = {lat: 43.615, lng: -116.35};
/** How far from there still counts as in it, for framing the map. */
const VALLEY_MILES = 20;

const KINDS: Array<{key: Kind, label: string}> = [
  {key: 'bootcamp', label: 'Bootcamp'},
  {key: 'ruck', label: 'Ruck'},
  {key: 'run', label: 'Run'},
];

/**
 * The workouts a man could post at tomorrow or later this week, closest
 * first once he shares where he is, with a map and the way there. Each one
 * opens its AO's details page.
 *
 * It is the whole of the Find page, and the "pick one" part of the
 * website's home page (`embedded`: the page around it does the talking).
 */
@Component({
  selector: 'app-workout-finder',
  templateUrl: './workout-finder.component.html',
  styleUrls: ['./workout-finder.component.scss'],
})
export class WorkoutFinderComponent implements OnInit, OnDestroy {
  /** On a page with its own heading and its own pitch around this. */
  @Input() embedded = false;

  loaded = false;
  /** The calendar didn't answer. */
  failed = false;

  pills: DayPill[] = [];
  /** The picked day, YYYY-MM-DD. */
  selected = '';
  /** "tomorrow", or "Tuesday": the picked day in a sentence. */
  dayWord = 'tomorrow';

  readonly kinds = KINDS;
  /** Which of them are on the calendar at all this week. */
  kindsOffered: Array<{key: Kind, label: string}> = [];
  kind: Kind|'all' = 'all';

  /** The one to lead with: the closest, or the earliest. */
  hero?: FindBd;
  /** The rest of the picked day, in the same order. */
  list: FindBd[] = [];
  /** How many beatdowns the picked day has, before the type filter. */
  dayTotal = 0;
  /** The lead and the rest as one list, for beside the opened-up map. */
  shown: FindBd[] = [];

  /**
   * The map opened up over the page, with the day's workouts beside it: what
   * its corner button does on the website.
   */
  expanded = false;
  /** The workout picked there (its card id): its pin is the lit one. */
  picked = '';

  origin?: LatLng;
  locationState: LocationState = 'off';
  readonly canLocate = 'geolocation' in navigator;

  /** Google Maps loaded and took our key. */
  mapReady = !!(window as {google?: {maps?: unknown}}).google?.maps;
  pins: Pin[] = [];
  mapCenter: google.maps.LatLngLiteral = VALLEY;
  mapOptions: google.maps.MapOptions = {};
  mePin?: google.maps.MarkerOptions;
  /** The card a tapped pin points at. */
  focused = '';

  /** Nobody we know: show him what to expect, and the way in. */
  guest = false;
  /** A PAX: the other Workouts pages are his too. Both wait on knowing. */
  isPax = false;
  /** The full map is within reach: not for a guest in the installed app. */
  canOpenMap = !isInstalledApp();

  @ViewChild('mapRef') private readonly map?: GoogleMap;

  private days: Array<{day: UpcomingDay, bds: FindBd[]}> = [];
  private paxSubscription?: Subscription;
  private fitTimer?: number;
  private focusTimer?: number;
  private swipeTimer?: number;
  /** The map as it sits on the page, to go back to when it closes. */
  private restingMapOptions: google.maps.MapOptions = {};

  constructor(
      public readonly utilService: UtilService,
      private readonly upcomingBdService: UpcomingBdService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly backblastService: BackblastService,
      private readonly router: Router,
      private readonly zone: NgZone,
      private readonly host: ElementRef<HTMLElement>,
  ) {}

  ngOnInit() {
    this.paxSubscription =
        this.currentPaxService.pax$.subscribe(pax => {
          this.guest = !pax;
          this.isPax = !!pax;
          this.canOpenMap = !!pax || !isInstalledApp();
        });
    this.origin = readOrigin();
    if (this.origin) this.locationState = 'on';
    void this.refresh();
    if (this.embedded) void this.loadUsual();

    if (this.mapReady) {
      this.mapOptions = {
        mapTypeId: 'roadmap',
        disableDefaultUI: true,
        // two fingers to move the map, so one still scrolls the page
        gestureHandling: 'cooperative',
        clickableIcons: false,
        keyboardShortcuts: false,
        maxZoom: 14,
        styles: window.matchMedia('(prefers-color-scheme: dark)').matches ?
            DARK_MAP_STYLE :
            null,
      };
      this.restingMapOptions = this.mapOptions;
      // Google calls this when it won't take the key (the app's own origin
      // isn't on the key's list, say): better no map than its error card
      (window as {gm_authFailure?: () => void}).gm_authFailure = () =>
          this.zone.run(() => this.mapReady = false);
    }
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
    window.clearTimeout(this.fitTimer);
    window.clearTimeout(this.focusTimer);
    window.clearTimeout(this.swipeTimer);
  }

  /** Read the calendar again: the page this sits on has come back up. */
  async refresh() {
    await this.load();
    void this.locateIfAllowed();
  }

  retry() {
    void this.load();
  }

  private async load() {
    this.failed = false;
    try {
      const [tomorrow, later] = await Promise.race([
        Promise.all([
          this.upcomingBdService.getTomorrow(),
          this.upcomingBdService.getDaysAfterTomorrow(0, DAYS_AHEAD),
        ]),
        new Promise<never>(
            (_, reject) => setTimeout(
                () => reject(new Error('timed out')), LOAD_TIMEOUT_MS)),
      ]);
      this.days = [tomorrow, ...later]
                      .filter(day => day.bds.length > 0)
                      .map(day => ({day, bds: day.bds.map(bd => this.toBd(bd))}));
    } catch {
      // keep whatever is already on screen; only an empty page says so
      this.failed = !this.loaded;
      return;
    }

    const offered = new Set<Kind>();
    for (const {bds} of this.days) bds.forEach(bd => offered.add(bd.kind));
    this.kindsOffered =
        offered.size > 1 ? KINDS.filter(k => offered.has(k.key)) : [];

    this.measure();
    if (!this.days.some(({day}) => day.date === this.selected)) {
      this.selected = this.days[0]?.day.date ?? '';
    }
    this.build();
    this.loaded = true;

    // who has HC'd hits the network, so it follows the list
    const tomorrowBds = this.days.find(({day}) => day.day === 'tomorrow')?.bds;
    if (tomorrowBds) {
      try {
        await this.upcomingBdService.fillHcs(tomorrowBds);
      } catch {
        // the list stands without the counts
      }
    }
  }

  // ── where he is ────────────────────────────────────────────────────────

  /** Asks the device where he is, which asks him the first time. */
  locate() {
    if (!this.canLocate || this.locationState === 'asking') return;
    this.locationState = 'asking';
    navigator.geolocation.getCurrentPosition(
        position => this.zone.run(() => {
          this.origin = {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
          };
          saveOrigin(this.origin);
          this.locationState = 'on';
          this.measure();
          this.build();
        }),
        error => this.zone.run(() => {
          // an earlier fix still orders the list
          if (this.origin) {
            this.locationState = 'on';
          } else {
            this.locationState =
                error.code === error.PERMISSION_DENIED ? 'denied' : 'failed';
          }
        }),
        {enableHighAccuracy: false, timeout: 10000, maximumAge: 5 * 60 * 1000});
  }

  /** Stop ordering by distance; back to the clock. */
  forgetLocation() {
    this.origin = undefined;
    this.locationState = 'off';
    try {
      localStorage.removeItem(ORIGIN_KEY);
    } catch (e) {
      // nothing saved
    }
    this.measure();
    this.build();
  }

  toggleNearMe() {
    if (this.origin) {
      this.forgetLocation();
    } else {
      this.locate();
    }
  }

  /** He already said yes on this device: no need to make him tap. */
  private async locateIfAllowed() {
    if (!this.canLocate) return;
    try {
      const status =
          await navigator.permissions?.query({name: 'geolocation'});
      if (status?.state === 'granted') this.locate();
    } catch (e) {
      // no permissions API: wait for the tap
    }
  }

  // ── what's showing ─────────────────────────────────────────────────────

  pickDay(date: string) {
    this.selected = date;
    this.build();
  }

  pickKind(kind: Kind|'all') {
    this.kind = this.kind === kind ? 'all' : kind;
    this.build();
  }

  /** A pin was tapped: bring its card into view and light it up. */
  focus(bd: FindBd) {
    const id = this.cardId(bd);
    this.focused = id;
    document.getElementById(id)?.scrollIntoView(
        {behavior: 'smooth', block: 'center'});
    window.clearTimeout(this.focusTimer);
    this.focusTimer = window.setTimeout(() => this.focused = '', 2400);
  }

  // ── the map, opened up ─────────────────────────────────────────────────

  expand() {
    if (this.expanded) return;
    this.expanded = true;
    this.picked = this.hero ? this.cardId(this.hero) : '';
    // it has the screen now: one finger moves it, and it can go in closer
    this.mapOptions = {
      ...this.restingMapOptions,
      gestureHandling: 'greedy',
      zoomControl: true,
      maxZoom: 16,
    };
    this.buildPins(this.shown);
    window.setTimeout(
        () => this.host.nativeElement
                  .querySelector<HTMLElement>('.map-close')
                  ?.focus());
  }

  @HostListener('document:keydown.escape')
  collapse() {
    if (!this.expanded) return;
    this.expanded = false;
    this.picked = '';
    this.mapOptions = this.restingMapOptions;
    this.buildPins(this.shown);
    window.setTimeout(
        () => this.host.nativeElement
                  .querySelector<HTMLElement>('.map-full')
                  ?.focus({preventScroll: true}));
  }

  /**
   * A workout picked beside the opened-up map, or by its pin: light both,
   * and bring whichever he didn't touch into view.
   */
  pick(bd: FindBd, from: 'list'|'pin'|'swipe' = 'list') {
    const id = this.cardId(bd);
    this.picked = id;
    this.pins = this.pins.map(
        (pin, index) =>
            ({...pin, options: pinOptions(pin.bd, pin.bd === bd, index)}));
    if (from !== 'pin' && bd.position) {
      this.map?.googleMap?.panTo(bd.position);
    }
    if (from !== 'swipe') {
      document.getElementById('map-' + id)?.scrollIntoView(
          {behavior: 'smooth', block: 'nearest', inline: 'center'});
    }
  }

  /**
   * On a phone the workouts are a row of cards to swipe through: the one he
   * stops on is the one picked.
   */
  onItemsScroll(event: Event) {
    const row = event.target as HTMLElement;
    // a column, as on a wide screen: scrolling it picks nothing
    if (row.scrollWidth <= row.clientWidth) return;
    window.clearTimeout(this.swipeTimer);
    this.swipeTimer = window.setTimeout(() => {
      const middle = row.getBoundingClientRect().left + row.clientWidth / 2;
      let nearest = -1;
      let gap = Infinity;
      Array.from(row.children).forEach((card, index) => {
        const box = card.getBoundingClientRect();
        const off = Math.abs(box.left + box.width / 2 - middle);
        if (off < gap) {
          gap = off;
          nearest = index;
        }
      });
      const bd = this.shown[nearest];
      if (bd && this.cardId(bd) !== this.picked) this.pick(bd, 'swipe');
    }, 140);
  }

  cardId(bd: FindBd): string {
    return `find-${bd.date}-${bd.route.replace(/[^a-z0-9]/g, '-')}`;
  }

  /** "1.2", or "14" once the tenths stop mattering. */
  milesLabel(miles: number): string {
    return miles < 10 ? miles.toFixed(1) : String(Math.round(miles));
  }

  /**
   * "Usually 6 to 9 guys": the middle half of the last 90 days' turnouts at
   * each AO, keyed by its route. What the home page says in place of a live
   * head count, which reads thin the night before.
   */
  private usual = new Map<string, string>();

  usually(bd: FindBd): string {
    return this.usual.get(bd.route) ?? '';
  }

  private async loadUsual() {
    try {
      const since = moment().subtract(90, 'days').format('YYYY-MM-DD');
      const sizes = new Map<string, number[]>();
      for (const bb of await this.backblastService.getAllData()) {
        if (bb.date < since) continue;
        const ao = bb.ao.toLowerCase();
        sizes.set(ao, [...(sizes.get(ao) ?? []), bb.pax.length]);
      }
      const usual = new Map<string, string>();
      sizes.forEach((counts, ao) => {
        if (counts.length < 4) return;
        counts.sort((a, b) => a - b);
        const at = (q: number) => counts[Math.round((counts.length - 1) * q)];
        const lo = at(0.25), hi = at(0.75);
        usual.set(ao, lo === hi ? `about ${lo}` : `${lo} to ${hi}`);
      });
      this.usual = usual;
    } catch (e) {
      // without it the line just doesn't show
    }
  }

  /** The Q plus everyone who HC'd. */
  committed(bd: FindBd): number {
    const q = bd.q?.trim().toLowerCase();
    return (q ? 1 : 0) + bd.hcs.filter(name => name.toLowerCase() !== q).length;
  }

  signIn() {
    void this.router.navigateByUrl('/sign-in');
  }

  trackByBd(_index: number, bd: FindBd) {
    return bd.date + bd.route + bd.start;
  }

  trackByPill(_index: number, pill: DayPill) {
    return pill.date;
  }

  trackByPin(_index: number, pin: Pin) {
    return pin.bd.route;
  }

  /** The map is up: frame the pins that were waiting on it. */
  onMapReady() {
    this.scheduleFit();
  }

  private toBd(bd: UpcomingBd): FindBd {
    const [hour, meridiem] = (bd.time || '').split(' ');
    const position = aoCoords(bd.route);
    const kind = kindOf(bd.type);
    const destination = bd.address ||
        (position ? `${position.lat},${position.lng}` : '');
    return {
      ...bd,
      region: regionOfAo(bd.route) ?? '',
      kind,
      kindLabel: KINDS.find(k => k.key === kind)!.label,
      hour: hour || 'TBD',
      meridiem: meridiem ?? '',
      position,
      miles: null,
      directions: destination ?
          'https://www.google.com/maps/dir/?api=1&destination=' +
              encodeURIComponent(destination) :
          null,
    };
  }

  /** Each beatdown's distance from wherever he is now. */
  private measure() {
    for (const {bds} of this.days) {
      for (const bd of bds) {
        bd.miles = this.origin && bd.position ?
            milesBetween(this.origin, bd.position) :
            null;
      }
    }
  }

  private build() {
    this.pills = this.days.map(({day, bds}) => {
      const date = moment(day.date);
      return {
        date: day.date,
        label: day.day === 'tomorrow' ? 'Tomorrow' : date.format('ddd'),
        sub: date.format('MMM D'),
        count: bds.length,
      };
    });

    const entry = this.days.find(({day}) => day.date === this.selected);
    this.dayWord = !entry || entry.day.day === 'tomorrow' ?
        'tomorrow' :
        moment(entry.day.date).format('dddd');
    const all = entry?.bds ?? [];
    this.dayTotal = all.length;

    const shown = all.filter(bd => this.kind === 'all' || bd.kind === this.kind);
    // closest first when we know where he is (the unmapped ones after, by
    // the clock); otherwise by the clock
    const byClock = (a: FindBd, b: FindBd) =>
        (a.start || '99').localeCompare(b.start || '99') ||
        a.ao.localeCompare(b.ao);
    shown.sort(
        (a, b) => this.origin ?
            (a.miles ?? Infinity) - (b.miles ?? Infinity) || byClock(a, b) :
            byClock(a, b));

    this.hero = shown[0];
    this.list = shown.slice(1);
    this.shown = shown;
    // a new day or kind: the opened-up map starts again from its lead
    if (this.expanded) this.picked = this.hero ? this.cardId(this.hero) : '';
    this.buildPins(shown);
  }

  private buildPins(shown: FindBd[]) {
    if (!this.mapReady) return;
    this.pins = shown.filter(bd => bd.position)
                    .map((bd, index) => ({
                           bd,
                           position: bd.position!,
                           options: pinOptions(
                               bd,
                               this.expanded ?
                                   this.cardId(bd) === this.picked :
                                   bd === this.hero,
                               index),
                         }));
    this.mePin = this.origin ? meOptions() : undefined;
    this.scheduleFit();
  }

  /** Frames the pins once the map has them. */
  private scheduleFit() {
    window.clearTimeout(this.fitTimer);
    this.fitTimer = window.setTimeout(() => this.fit(), 80);
  }

  private fit() {
    const map = this.map?.googleMap;
    if (!map || this.pins.length === 0) return;
    const bounds = new google.maps.LatLngBounds();
    // the pins are already closest first when there is an origin
    let framed = this.pins.slice(0, NEAREST_ON_MAP);
    if (!this.origin) {
      // nowhere to measure from: the valley, without the few AOs an hour
      // out stretching the view until the rest pile up
      const valley = this.pins.filter(
          pin => milesBetween(VALLEY, pin.position) <= VALLEY_MILES);
      framed = valley.length > 0 ? valley : this.pins;
    }
    framed.forEach(pin => bounds.extend(pin.position));
    if (this.origin) bounds.extend(this.origin);
    map.fitBounds(bounds, this.expanded ? 64 : 36);
  }
}

function kindOf(type: string): Kind {
  const lower = (type || '').toLowerCase();
  if (lower.startsWith('ruck')) return 'ruck';
  if (lower.startsWith('run')) return 'run';
  return 'bootcamp';
}

/**
 * A pin that says when: the start time in a pill with a point under it, in
 * the accent for the one the page leads with.
 */
function pinOptions(bd: FindBd, lead: boolean, index: number):
    google.maps.MarkerOptions {
  const text = bd.hour;
  const width = Math.max(40, 16 + text.length * 8);
  const height = 24;
  const tip = 6;
  const fill = lead ? '#ff7a3d' : '#12161c';
  const ink = lead ? '#1b0d04' : '#ffffff';
  const mid = width / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${
      height + tip}">
  <path d="M${mid - 6} ${height - 1} L${mid} ${height + tip - 1} L${mid + 6} ${
      height - 1} Z" fill="${fill}"/>
  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="8" fill="${
      fill}" stroke="#ffffff" stroke-width="1.5"/>
  <text x="${mid}" y="16.5" font-size="12.5" font-weight="700" fill="${
      ink}" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">${
      text}</text>
</svg>`;
  return {
    icon: {
      url: 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg),
      scaledSize: new google.maps.Size(width, height + tip),
      anchor: new google.maps.Point(mid, height + tip),
    },
    title: `${bd.ao}, ${bd.time || 'time to be decided'}`,
    // the lead over everything, then closer over farther
    zIndex: lead ? 1000 : 500 - index,
  };
}

/** The blue dot. */
function meOptions(): google.maps.MarkerOptions {
  return {
    icon: {
      path: google.maps.SymbolPath.CIRCLE,
      scale: 7,
      fillColor: '#4c8dff',
      fillOpacity: 1,
      strokeColor: '#ffffff',
      strokeWeight: 2.5,
    },
    title: 'You are here',
    clickable: false,
    zIndex: 2000,
  };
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

function saveOrigin(origin: LatLng) {
  try {
    localStorage.setItem(ORIGIN_KEY, JSON.stringify(origin));
  } catch (e) {
    // no storage: he is asked again next time
  }
}
