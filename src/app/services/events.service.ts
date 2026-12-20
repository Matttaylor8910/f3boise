import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {AngularFireFunctions} from '@angular/fire/compat/functions';
import firebase from 'firebase/compat/app';
import * as moment from 'moment';
import {firstValueFrom, Observable} from 'rxjs';
import {map, tap} from 'rxjs/operators';
import {F3Event, F3EventCategory} from 'types';

export const EVENT_CATEGORIES:
    Array<{value: F3EventCategory; label: string; hint: string}> = [
      {value: 'fitness', label: 'Fitness', hint: 'Convergence, CSAUP, race'},
      {value: 'fellowship', label: 'Fellowship', hint: '2nd F, social, family'},
      {value: 'faith', label: 'Faith', hint: '3rd F, study, Q Source'},
      {value: 'service', label: 'Service', hint: 'Giving back'},
      {value: 'other', label: 'Other', hint: ''},
    ];

const DAY = 'YYYY-MM-DD';

/**
 * Every event as a calendar feed (the eventsFeed function, behind a Hosting
 * rewrite). Always the live site: that's what a calendar app will go on
 * reading long after the page that handed it out is closed.
 */
export const EVENTS_FEED_HOST = 'f3boise.com/events.ics';

/** An event as read out of a picture; '' wherever the picture didn't say. */
export interface ScannedEvent {
  /** False when the picture isn't announcing an event at all. */
  isEvent: boolean;
  title: string;
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string;
  link: string;
  category: F3EventCategory|'';
  description: string;
}

/** The fields a PAX fills in; the rest is stamped on by the service. */
export type F3EventDraft =
    Pick<F3Event, 'title'|'description'|'location'|'start'|'end'|'allDay'|
         'category'|'link'>;

/**
 * Region events, kept in Firestore. They used to live in a Google Calendar
 * embedded on the calendar page; scripts/import-calendar-events.js brought
 * the history over.
 */
const EVENTS_KEPT_KEY = 'f3.events.kept';

@Injectable({providedIn: 'root'})
export class EventsService {
  private readonly COLLECTION_NAME = 'events';

  constructor(
      private readonly firestore: AngularFirestore,
      private readonly functions: AngularFireFunctions,
  ) {}

  /**
   * Reads an event out of a picture (a screenshot of a Slack post, a flyer)
   * with the scanEventImage function. Nothing is saved: the form shows what
   * came back for the PAX to check. Rejects with a line fit to show him.
   */
  async scanImage(image: string, mediaType: string): Promise<ScannedEvent> {
    try {
      return await firstValueFrom(
          this.functions.httpsCallable<unknown, ScannedEvent>('scanEventImage')(
              {image, mediaType}));
    } catch (error) {
      const {code, message} = (error ?? {}) as {code?: string; message?: string};
      // The function words its own refusals. Anything else is plumbing: a
      // timeout or a dropped connection arrives with its code as the message.
      const worded = !!message && !!code && code.startsWith('functions/') &&
          message.includes(' ') && message.toLowerCase() !== 'internal';
      throw new Error(
          worded ? message : 'Couldn\'t read that right now. Try again.');
    }
  }

  /** Every event starting on or after the given day, soonest first. */
  getEventsFrom(fromDay: string, keep = false): Observable<F3Event[]> {
    return this.firestore
        .collection<F3Event>(
            this.COLLECTION_NAME,
            ref => ref.where('start', '>=', fromDay).orderBy('start', 'asc'))
        .snapshotChanges()
        .pipe(
            map(actions => actions.map(
                    a => ({id: a.payload.doc.id, ...a.payload.doc.data()}))),
            tap(events => keep && this.remember(fromDay, events)));
  }

  /**
   * The last list read, kept so the calendar can draw at once on the next
   * visit (and the next launch) while the live read catches up.
   */
  private kept?: {from: string, events: F3Event[]};

  /** What was last read, if it reaches back at least as far as `fromDay`. */
  remembered(fromDay: string): F3Event[]|undefined {
    if (!this.kept) {
      try {
        this.kept = JSON.parse(localStorage.getItem(EVENTS_KEPT_KEY) || 'null') ??
            undefined;
      } catch (e) {
        this.kept = undefined;
      }
    }
    return this.kept && this.kept.from <= fromDay ? this.kept.events :
                                                    undefined;
  }

  private remember(from: string, events: F3Event[]) {
    this.kept = {from, events};
    try {
      localStorage.setItem(EVENTS_KEPT_KEY, JSON.stringify(this.kept));
    } catch (e) {
      // no room, or no storage: it's only a head start
    }
  }

  /**
   * What's still ahead, soonest first. Looks back a couple of weeks so a
   * multi-day event that's already under way still counts.
   */
  getUpcoming(limit?: number): Observable<F3Event[]> {
    const today = moment().format(DAY);
    const from = moment().subtract(14, 'days').format(DAY);
    return this.getEventsFrom(from).pipe(map(events => {
      const upcoming = events.filter(e => lastDay(e) >= today);
      return limit ? upcoming.slice(0, limit) : upcoming;
    }));
  }

  getEvent(id: string): Observable<F3Event|undefined> {
    return this.firestore.collection<F3Event>(this.COLLECTION_NAME)
        .doc(id)
        .valueChanges()
        .pipe(map(data => data ? {id, ...data} : undefined));
  }

  async createEvent(
      draft: F3EventDraft, createdBy: string, createdByName?: string,
      postToSlack = true): Promise<string> {
    const doc = await this.firestore.collection(this.COLLECTION_NAME).add({
      ...clean(draft),
      createdBy,
      ...(createdByName ? {createdByName} : {}),
      // read by the postNewEvent function, which posts unless told not to
      ...(postToSlack ? {} : {skipSlack: true}),
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
    return doc.id;
  }

  async updateEvent(id: string, draft: F3EventDraft): Promise<void> {
    const remove = firebase.firestore.FieldValue.delete();
    const cleaned = clean(draft) as Record<string, unknown>;
    // optional fields that were emptied out have to be deleted, not skipped
    const cleared: Record<string, unknown> = {};
    for (const key of
             ['description', 'location', 'end', 'category', 'link']) {
      if (!(key in cleaned)) cleared[key] = remove;
    }
    await this.firestore.collection(this.COLLECTION_NAME).doc(id).update({
      ...cleaned,
      ...cleared,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }

  async deleteEvent(id: string): Promise<void> {
    await this.firestore.collection(this.COLLECTION_NAME).doc(id).delete();
  }
}

/** Drop empty optional fields: Firestore rejects undefined. */
function clean(draft: F3EventDraft): F3EventDraft {
  const out: F3EventDraft = {
    title: draft.title.trim(),
    start: draft.start,
    allDay: !!draft.allDay,
  };
  if (draft.description?.trim()) out.description = draft.description.trim();
  if (draft.location?.trim()) out.location = draft.location.trim();
  if (draft.end && draft.end > draft.start) out.end = draft.end;
  if (draft.category) out.category = draft.category;
  if (draft.link?.trim()) out.link = draft.link.trim();
  return out;
}

/** 'YYYY-MM-DD' the event starts on. */
export function firstDay(event: F3Event): string {
  return event.start.slice(0, 10);
}

/** 'YYYY-MM-DD' the event ends on (its first day unless it spans several). */
export function lastDay(event: F3Event): string {
  return (event.end || event.start).slice(0, 10);
}

export function isMultiDay(event: F3Event): boolean {
  return lastDay(event) > firstDay(event);
}

/** "7:15 AM", "7:15 – 9:00 AM", "All day", "Dec 4 – 6". */
export function timeLabel(event: F3Event): string {
  const start = moment(event.start);
  if (isMultiDay(event)) {
    const end = moment(event.end);
    const sameMonth = start.month() === end.month();
    const range = `${start.format('MMM D')} – ${
        end.format(sameMonth ? 'D' : 'MMM D')}`;
    return event.allDay ? range : `${range}, starts ${start.format('h:mm A')}`;
  }
  if (event.allDay) return 'All day';
  if (!event.end) return start.format('h:mm A');
  const end = moment(event.end);
  const sameHalf = start.format('A') === end.format('A');
  return `${start.format(sameHalf ? 'h:mm' : 'h:mm A')} – ${
      end.format('h:mm A')}`;
}

/** "Today", "Tomorrow", "In 3 days" for anything inside a week. */
export function soonLabel(event: F3Event): string {
  const today = moment().startOf('day');
  const days = moment(firstDay(event)).diff(today, 'days');
  if (days < 0) return lastDay(event) >= today.format(DAY) ? 'Now' : '';
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days <= 7) return `In ${days} days`;
  return '';
}

function compact(value: string, allDay: boolean): string {
  return moment(value).format(allDay ? 'YYYYMMDD' : 'YYYYMMDD[T]HHmmss');
}

/** Start/end in calendar-file form; all-day ends are exclusive there. */
function calendarDates(event: F3Event): {start: string; end: string} {
  if (event.allDay) {
    return {
      start: compact(event.start, true),
      end: moment(lastDay(event)).add(1, 'day').format('YYYYMMDD'),
    };
  }
  const end = event.end || moment(event.start).add(1, 'hour').format();
  return {start: compact(event.start, false), end: compact(end, false)};
}

/** A link that opens Google Calendar with the event filled in. */
export function googleCalendarUrl(event: F3Event): string {
  const {start, end} = calendarDates(event);
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${start}/${end}`,
    ctz: 'America/Boise',
  });
  if (event.location) params.set('location', event.location);
  if (event.description) params.set('details', event.description);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/** The event as an .ics file, for Apple Calendar, Outlook and the rest. */
export function icsFile(event: F3Event): string {
  const escape = (text: string) => text.replace(/\\/g, '\\\\')
                                       .replace(/\n/g, '\\n')
                                       .replace(/([,;])/g, '\\$1');
  const {start, end} = calendarDates(event);
  const zone = event.allDay ? ';VALUE=DATE' : ';TZID=America/Boise';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//F3 Boise//Events//EN',
    'BEGIN:VEVENT',
    `UID:${event.id || Date.now()}@f3boise.com`,
    `DTSTAMP:${moment.utc().format('YYYYMMDD[T]HHmmss[Z]')}`,
    `DTSTART${zone}:${start}`,
    `DTEND${zone}:${end}`,
    `SUMMARY:${escape(event.title)}`,
  ];
  if (event.location) lines.push(`LOCATION:${escape(event.location)}`);
  if (event.description) {
    lines.push(`DESCRIPTION:${escape(event.description)}`);
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}
