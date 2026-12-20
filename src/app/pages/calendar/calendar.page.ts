import {Component, ElementRef, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import {ActionSheetController, AlertController, ModalController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {firstValueFrom, Subscription} from 'rxjs';
import {LoginMode, LoginModalComponent} from 'src/app/components/login-modal/login-modal.component';
import {AdminCapabilityService} from 'src/app/services/admin-capability.service';
import {AuthService} from 'src/app/services/auth.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {EVENT_CATEGORIES, EVENTS_FEED_HOST, EventsService, firstDay, googleCalendarUrl, lastDay, soonLabel, timeLabel} from 'src/app/services/events.service';
import {UtilService} from 'src/app/services/util.service';
import {F3Event, F3EventCategory, Pax} from 'types';

import {EventDetailComponent, placeName} from './event-detail/event-detail.component';
import {EventEditorComponent} from './event-editor/event-editor.component';

type FirebaseUser = NonNullable<AuthService['currentUser']>;

const DAY = 'YYYY-MM-DD';

/** One square of the month grid. */
interface DayCell {
  day: string;
  num: number;
  inMonth: boolean;
  isToday: boolean;
  isPast: boolean;
  /** The first couple of events, named in the square on a wide screen. */
  chips: EventRow[];
  /** How many more there are than the chips show. */
  more: number;
  /** One category per event that day (capped), for the dots on a phone. */
  dots: string[];
  label: string;
}

/** An event, with everything the list shows worked out ahead of time. */
export interface EventRow {
  event: F3Event;
  month: string;
  dayNum: string;
  weekday: string;
  time: string;
  /** The place, without any map link pasted in after it. */
  place: string;
  soon: string;
  category: string;
  /** The category key, or 'other' when the event has none. */
  kind: string;
  past: boolean;
}

interface AgendaGroup {
  label: string;
  rows: EventRow[];
}

type Filter = F3EventCategory|'all';

interface FilterTab {
  key: Filter;
  label: string;
  count: number;
}

/** What the list is showing: what's ahead, one month, or one day. */
type Scope = 'upcoming'|'month'|'day';

/** How many rows the "coming up" list tops itself up to with recent events. */
const FILL_TO = 4;
const RECENT_MAX = 3;

/**
 * The region's events: the month as a calendar, the next event up front,
 * and a list of what's coming (or of whatever month or day is picked).
 * Replaces the Google Calendar that used to be embedded here.
 */
/** Who an event belongs to when its poster wasn't signed in. */
const ANONYMOUS = 'anonymous';

@Component({
  selector: 'app-calendar',
  templateUrl: './calendar.page.html',
  styleUrls: ['./calendar.page.scss'],
})
export class CalendarPage implements OnInit, OnDestroy {
  loaded = false;
  /** The events couldn't be read at all. */
  loadFailed = false;

  /** The month on the grid. */
  month = moment().startOf('month');
  monthLabel = moment().format('MMMM YYYY');
  readonly weekdays = [
    {short: 'S', long: 'Sun'},
    {short: 'M', long: 'Mon'},
    {short: 'T', long: 'Tue'},
    {short: 'W', long: 'Wed'},
    {short: 'T', long: 'Thu'},
    {short: 'F', long: 'Fri'},
    {short: 'S', long: 'Sat'},
  ];
  cells: DayCell[] = [];
  selectedDay: string|null = null;

  /** Only one kind of event, or all of them. */
  filter: Filter = 'all';
  tabs: FilterTab[] = [];

  scope: Scope = 'upcoming';
  /** The next thing happening, whatever month the grid is on. */
  nextUp: EventRow|null = null;
  nextUpGoogleUrl = '';
  /** Headline numbers for the line under the month. */
  upcomingCount = 0;
  monthCount = 0;
  monthIsPast = false;

  agendaTitle = '';
  agendaSub = '';
  groups: AgendaGroup[] = [];
  /** Why the list is empty, when it is. */
  emptyMessage = '';
  previousMonthLabel = '';

  readonly skeletonCells = Array.from({length: 35}, (_, i) => i);
  readonly skeletonRows = [0, 1, 2, 3];

  @ViewChild('agenda') private agendaEl?: ElementRef<HTMLElement>;

  private events: F3Event[] = [];
  /** The earliest day the current subscription covers. */
  private loadedFrom = '';
  private eventsSubscription?: Subscription;
  private subscriptions: Subscription[] = [];

  private user: FirebaseUser|null = null;
  private pax?: Pax;
  private elevated = false;
  /** An event id from the URL that hasn't been opened yet. */
  private pendingEventId: string|null = null;

  constructor(
      private readonly eventsService: EventsService,
      private readonly authService: AuthService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly adminCapabilityService: AdminCapabilityService,
      private readonly utilService: UtilService,
      private readonly modalController: ModalController,
      private readonly alertController: AlertController,
      private readonly actionSheetController: ActionSheetController,
      private readonly toastController: ToastController,
      private readonly route: ActivatedRoute,
      private readonly router: Router,
  ) {}

  ngOnInit() {
    this.subscriptions.push(
        this.authService.authState$.subscribe(user => this.user = user),
        this.currentPaxService.pax$.subscribe(pax => this.pax = pax),
        this.adminCapabilityService.capabilities$.subscribe(caps => {
          this.elevated =
              caps.canEditArbitraryRoles || caps.ownNantanRegionIds.size > 0;
        }),
        this.route.queryParamMap.subscribe(params => {
          this.pendingEventId = params.get('event');
          this.openPendingEvent();
          // "Add new event" in the Slack posts lands here
          if (params.has('new')) {
            this.router.navigate([], {
              relativeTo: this.route,
              queryParams: {new: null},
              queryParamsHandling: 'merge',
              replaceUrl: true,
            });
            this.addEvent();
          }
        }),
    );
    this.load();
  }

  ngOnDestroy() {
    this.eventsSubscription?.unsubscribe();
    this.subscriptions.forEach(s => s.unsubscribe());
  }

  get isCurrentMonth(): boolean {
    return this.month.isSame(moment(), 'month');
  }

  previousMonth() {
    this.showMonth(this.month.clone().subtract(1, 'month'));
  }

  nextMonth() {
    this.showMonth(this.month.clone().add(1, 'month'));
  }

  goToToday() {
    this.showMonth(moment().startOf('month'));
  }

  selectDay(cell: DayCell) {
    this.selectedDay = this.selectedDay === cell.day ? null : cell.day;
    if (!cell.inMonth && this.selectedDay) {
      this.month = moment(cell.day).startOf('month');
      this.load();
    }
    this.render();
    if (this.selectedDay) this.revealAgenda();
  }

  setFilter(filter: Filter) {
    this.filter = filter;
    this.render();
  }

  /** Have another go after the events failed to load. */
  retry() {
    this.loaded = false;
    this.loadFailed = false;
    this.loadedFrom = '';
    this.load();
  }

  trackByTab(index: number, tab: FilterTab): string {
    return tab.key;
  }

  /**
   * When the list sits under the calendar rather than beside it, picking a
   * day would change something off screen: bring it into view.
   */
  private revealAgenda() {
    setTimeout(() => {
      const el = this.agendaEl?.nativeElement;
      if (!el) return;
      const box = el.getBoundingClientRect();
      if (box.top > window.innerHeight - 160) {
        el.scrollIntoView({behavior: 'smooth', block: 'start'});
      }
    });
  }

  clearDay() {
    this.selectedDay = null;
    this.render();
  }

  async openEvent(event: F3Event) {
    const modal = await this.modalController.create({
      component: EventDetailComponent,
      componentProps: {event, canEdit: this.canEdit(event)},
      cssClass: 'event-modal',
    });
    await modal.present();

    const {data} = await modal.onDidDismiss();
    this.clearEventParam();
    if (data?.action === 'edit') {
      await this.openEditor(event);
    } else if (data?.action === 'delete') {
      await this.confirmDelete(event);
    }
  }

  /**
   * Anyone can add an event, signed in or not: the Slack posts link straight
   * here and a sign-in wall kept PAX from getting any further.
   */
  /**
   * Offers the whole calendar as a feed: subscribed to once, every event
   * (and every change to one) turns up in the PAX's own calendar.
   */
  async subscribe() {
    const webcal = `webcal://${EVENTS_FEED_HOST}`;
    const sheet = await this.actionSheetController.create({
      header: 'Subscribe to F3 Boise events',
      subHeader: 'Every event lands in your own calendar, and stays current.',
      buttons: [
        {
          text: 'Apple Calendar or Outlook',
          icon: 'calendar-outline',
          // the phone or computer hands a webcal link to its calendar app
          handler: () => {
            window.location.href = webcal;
          },
        },
        {
          text: 'Google Calendar',
          icon: 'logo-google',
          handler: () => {
            window.open(
                'https://calendar.google.com/calendar/r?cid=' +
                    encodeURIComponent(webcal),
                '_blank', 'noopener');
          },
        },
        {
          text: 'Copy the feed link',
          icon: 'copy-outline',
          handler: () => {
            this.utilService.copyToClipboard(
                `https://${EVENTS_FEED_HOST}`, 'Feed link copied');
          },
        },
        {text: 'Cancel', role: 'cancel', icon: 'close'},
      ],
    });
    await sheet.present();
  }

  /** Adding to the calendar is for a man who has signed in. */
  get canAdd(): boolean {
    return this.authService.isIn(this.user);
  }

  async addEvent() {
    if (!this.canAdd) return;
    await this.openEditor();
  }

  trackByDay(index: number, cell: DayCell): string {
    return cell.day;
  }

  trackByEvent(index: number, row: EventRow): string {
    return row.event.id || row.event.start + row.event.title;
  }

  private showMonth(month: moment.Moment) {
    this.month = month;
    this.selectedDay = null;
    this.load();
    this.render();
  }

  /** (Re)subscribe when the grid moves earlier than what's been loaded. */
  private load() {
    // a month back from the grid, so an event that started before it and is
    // still running shows up
    const from = this.month.clone().subtract(1, 'month').format(DAY);
    if (this.loadedFrom && from >= this.loadedFrom) return;

    this.loadedFrom = from;
    this.eventsSubscription?.unsubscribe();
    // draw from what was read last time, at once; the live read follows and
    // redraws only what changed
    const kept = this.loaded ? undefined : this.eventsService.remembered(from);
    if (kept) {
      this.events = kept;
      this.loaded = true;
      this.render();
    }
    this.eventsSubscription =
        this.eventsService.getEventsFrom(from, true).subscribe({
          next: events => {
            this.events = events;
            this.loaded = true;
            this.loadFailed = false;
            this.render();
            this.openPendingEvent();
          },
          error: (err: {code?: string}) => {
            this.loaded = true;
            // only a real network failure blames the connection; anything
            // else (no access, nothing there yet) shows an empty calendar
            this.loadFailed = err?.code === 'unavailable' || !navigator.onLine;
            if (!this.loadFailed) {
              console.error('Events could not be read', err);
              this.events = [];
            }
            this.render();
          },
        });
  }

  private render() {
    this.monthLabel = this.month.format('MMMM YYYY');
    this.previousMonthLabel =
        this.month.clone().subtract(1, 'month').format('MMMM');
    this.buildSummary();
    this.buildCells();
    this.buildAgenda();
  }

  /** The events the category filter lets through. */
  private shown(events: F3Event[] = this.events): F3Event[] {
    if (this.filter === 'all') return events;
    return events.filter(e => (e.category || 'other') === this.filter);
  }

  private eventsOn(day: string): F3Event[] {
    return this.shown().filter(e => firstDay(e) <= day && lastDay(e) >= day);
  }

  private inMonth(events: F3Event[]): F3Event[] {
    const first = this.month.format(DAY);
    const last = this.month.clone().endOf('month').format(DAY);
    return events.filter(e => firstDay(e) <= last && lastDay(e) >= first);
  }

  /** The headline numbers, the featured event and the filter counts. */
  private buildSummary() {
    const today = moment().format(DAY);
    const ahead = (events: F3Event[]) =>
        events.filter(e => lastDay(e) >= today);

    this.scope = this.selectedDay ? 'day' :
        this.isCurrentMonth ? 'upcoming' :
                              'month';
    this.monthIsPast = this.month.clone().endOf('month').format(DAY) < today;

    // the chips count whatever the list would hold with that chip picked
    const pool = this.scope === 'day' ?
        this.events.filter(
            e => firstDay(e) <= this.selectedDay! &&
                lastDay(e) >= this.selectedDay!) :
        this.scope === 'upcoming' ? ahead(this.events) :
                                    this.inMonth(this.events);
    this.tabs = [
      {key: 'all', label: 'All', count: pool.length},
      ...EVENT_CATEGORIES.map(
          (c): FilterTab => ({
            key: c.value,
            label: c.label,
            count:
                pool.filter(e => (e.category || 'other') === c.value).length,
          })),
    ];

    const upcoming = ahead(this.shown());
    this.upcomingCount = upcoming.length;
    this.monthCount = this.inMonth(this.shown()).length;
    // looking back at a month that's over, what's next is beside the point
    this.nextUp = upcoming.length > 0 && !(this.scope === 'month' && this.monthIsPast) ?
        this.toRow(upcoming[0], today) :
        null;
    this.nextUpGoogleUrl = this.nextUp ? googleCalendarUrl(this.nextUp.event) : '';
  }

  private buildCells() {
    const today = moment().format(DAY);
    const cursor = this.month.clone().startOf('week');
    const end = this.month.clone().endOf('month').endOf('week');
    const cells: DayCell[] = [];
    while (cursor.isSameOrBefore(end, 'day')) {
      const day = cursor.format(DAY);
      const events = this.eventsOn(day);
      const count = events.length;
      // two names fit a square; a third only if it's the last one
      const named = count <= 3 ? count : 2;
      cells.push({
        day,
        num: cursor.date(),
        inMonth: cursor.isSame(this.month, 'month'),
        isToday: day === today,
        isPast: day < today,
        chips: events.slice(0, named).map(e => this.toRow(e, today)),
        more: count - named,
        dots: events.slice(0, 3).map(e => e.category || 'other'),
        label: `${cursor.format('dddd, MMMM D')}, ${
            count === 0 ? 'no events' :
                          count === 1 ? '1 event' : count + ' events'}`,
      });
      cursor.add(1, 'day');
    }
    this.cells = cells;
  }

  private buildAgenda() {
    const today = moment().format(DAY);
    const kind = this.filter === 'all' ?
        '' :
        ` ${
            EVENT_CATEGORIES.find(c => c.value === this.filter)
                ?.label.toLowerCase()}`;
    const groups: AgendaGroup[] = [];
    const add = (label: string, event: F3Event) => {
      let group = groups[groups.length - 1];
      if (!group || group.label !== label) {
        group = {label, rows: []};
        groups.push(group);
      }
      group.rows.push(this.toRow(event, today));
    };

    if (this.scope === 'day') {
      const events = this.eventsOn(this.selectedDay!);
      this.agendaTitle = moment(this.selectedDay!).format('dddd, MMMM D');
      this.agendaSub =
          events.length > 0 ? this.countLabel(events.length, kind) : '';
      this.emptyMessage = `Nothing${kind ? ' in' + kind : ''} on the calendar this day.`;
      events.forEach(e => add('', e));
    } else if (this.scope === 'upcoming') {
      const shown = this.shown();
      const upcoming = shown.filter(e => lastDay(e) >= today);
      // the first one is the featured card above the list
      const rest = upcoming.slice(1);
      this.agendaTitle = 'Coming up';
      this.agendaSub = upcoming.length === 0 ?
          '' :
          rest.length === 0 ?
          `Just the one${kind} event for now` :
          `${this.countLabel(rest.length, kind)} after ${
              this.nextUp ? this.shortDay(this.nextUp.event) : 'that'}`;
      this.emptyMessage = kind ?
          `No${kind} events coming up.` :
          'Nothing on the calendar yet. Planning something? Add it so the region knows.';
      rest.forEach(e => add(this.groupLabel(e, today), e));
      // a short list is topped up with what just happened
      const room = Math.min(RECENT_MAX, Math.max(0, FILL_TO - rest.length));
      shown.filter(e => lastDay(e) < today)
          .reverse()
          .slice(0, room)
          .forEach(e => add('Recently', e));
    } else {
      const events = this.inMonth(this.shown());
      this.agendaTitle = this.month.format('MMMM');
      this.agendaSub =
          events.length > 0 ? this.countLabel(events.length, kind) : '';
      this.emptyMessage = `Nothing${kind ? ' in' + kind : ''} on the calendar in ${
          this.month.format('MMMM')}.`;
      events.forEach(e => add('', e));
    }
    this.groups = groups;
  }

  /** "Saturday" inside a week, "Dec 19" further out. */
  private shortDay(event: F3Event): string {
    const start = moment(firstDay(event));
    const days = start.diff(moment().startOf('day'), 'days');
    if (days <= 0) return 'today';
    return days < 7 ? start.format('dddd') : start.format('MMM D');
  }

  /** "This week", "Later in December", "January 2027". */
  private groupLabel(event: F3Event, today: string): string {
    const start = moment(firstDay(event));
    const now = moment(today);
    if (start.isSameOrBefore(now.clone().endOf('week'), 'day')) {
      return 'This week';
    }
    if (start.isSame(now, 'month')) return `Later in ${now.format('MMMM')}`;
    return start.format(start.isSame(now, 'year') ? 'MMMM' : 'MMMM YYYY');
  }

  private toRow(event: F3Event, today: string): EventRow {
    const start = moment(event.start);
    return {
      event,
      month: start.format('MMM'),
      dayNum: start.format('D'),
      weekday: start.format('ddd'),
      time: timeLabel(event),
      place: placeName(event.location),
      soon: soonLabel(event),
      category: EVENT_CATEGORIES.find(c => c.value === event.category)?.label ||
          '',
      kind: event.category || 'other',
      past: lastDay(event) < today,
    };
  }

  private countLabel(count: number, kind = ''): string {
    return count === 1 ? `1${kind} event` : `${count}${kind} events`;
  }

  private canEdit(event: F3Event): boolean {
    if (!this.authService.isIn(this.user)) return false;
    return this.elevated || event.createdBy === this.user.email ||
        event.createdBy === this.user.uid;
  }

  private async openEditor(event?: F3Event) {
    const modal = await this.modalController.create({
      component: EventEditorComponent,
      componentProps: {
        event,
        day: this.selectedDay || undefined,
        createdBy: this.user?.email || this.user?.uid || ANONYMOUS,
        createdByName:
            this.pax ? this.utilService.normalizeName(this.pax.name) : '',
        // reading a picture costs money, so it's for confirmed PAX
        canScan: this.authService.isIn(this.user),
      },
      cssClass: 'event-editor-modal',
      backdropDismiss: false,
    });
    await modal.present();

    const {data} = await modal.onDidDismiss();
    if (data?.saved) {
      // jump to the month it landed in, so the PAX sees it on the calendar
      const month = moment(data.saved.start).startOf('month');
      if (!month.isSame(this.month, 'month')) this.showMonth(month);
      await this.toast(event ? 'Event updated' : 'Event added');
    }
  }

  private async confirmDelete(event: F3Event) {
    const alert = await this.alertController.create({
      header: 'Delete this event?',
      message: `"${event.title}" will come off the calendar for everyone.`,
      buttons: [
        {text: 'Keep it', role: 'cancel'},
        {text: 'Delete', role: 'destructive'},
      ],
    });
    await alert.present();
    const {role} = await alert.onDidDismiss();
    if (role !== 'destructive' || !event.id) return;

    try {
      await this.eventsService.deleteEvent(event.id);
      await this.toast('Event deleted');
    } catch {
      await this.toast('That didn\'t delete. Try again.', 'danger');
    }
  }

  /** Open the event named in ?event=, once it can be found. */
  private async openPendingEvent() {
    const id = this.pendingEventId;
    if (!id || !this.loaded) return;
    this.pendingEventId = null;

    const event = this.events.find(e => e.id === id) ||
        await firstValueFrom(this.eventsService.getEvent(id)).catch(() => undefined);
    if (event) {
      await this.openEvent(event);
    } else {
      this.clearEventParam();
    }
  }

  private clearEventParam() {
    if (!this.route.snapshot.queryParamMap.has('event')) return;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {event: null},
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private async openLoginModal(mode: LoginMode = 'pick') {
    const modal = await this.modalController.create({
      component: LoginModalComponent,
      componentProps: {mode},
      cssClass: 'login-modal',
    });
    await modal.present();
  }

  private async toast(message: string, color = 'dark') {
    const toast = await this.toastController.create(
        {message, duration: 2500, color, position: 'bottom'});
    await toast.present();
  }
}
