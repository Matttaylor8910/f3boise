import {Component, Input, OnInit} from '@angular/core';
import {ModalController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {EVENT_CATEGORIES, googleCalendarUrl, icsFile, isMultiDay, lastDay, soonLabel, timeLabel} from 'src/app/services/events.service';
import {F3Event} from 'types';

/** A run of description text, or a link found in it. */
interface TextPart {
  text: string;
  url?: string;
}

const URL_PATTERN = /(https?:\/\/[^\s<>"')]+)/g;

/**
 * The place an event is at, as words. People paste a map link in after the
 * name ("Kate's Kitchen; https://maps.app..."); that's for tapping, not
 * reading.
 */
export function placeName(location?: string): string {
  if (!location) return '';
  const name = location.replace(URL_PATTERN, ' ')
                   .replace(/\s+/g, ' ')
                   .replace(/[\s;,|\-–]+$/, '')
                   .trim();
  return name || location.trim();
}

/** The map link pasted into a location, or a search for the place. */
export function mapLink(location?: string): string {
  if (!location) return '';
  const pasted = location.match(URL_PATTERN);
  if (pasted) return pasted[0];
  return `https://www.google.com/maps/search/?api=1&query=${
      encodeURIComponent(location)}`;
}

/** Everything about one event, and the ways to act on it. */
@Component({
  selector: 'app-event-detail',
  templateUrl: './event-detail.component.html',
  styleUrls: ['./event-detail.component.scss'],
})
export class EventDetailComponent implements OnInit {
  @Input() event!: F3Event;
  @Input() canEdit = false;

  month = '';
  dayNum = '';
  weekday = '';
  dateLabel = '';
  time = '';
  soon = '';
  category = '';
  kind = 'other';
  past = false;
  place = '';
  linkLabel = '';
  description: TextPart[] = [];
  mapUrl = '';
  googleUrl = '';
  postedBy = '';

  constructor(
      private readonly modalController: ModalController,
      private readonly toastController: ToastController,
  ) {}

  ngOnInit() {
    const event = this.event;
    const start = moment(event.start);
    this.month = start.format('MMM');
    this.dayNum = start.format('D');
    this.weekday = start.format('ddd');
    if (isMultiDay(event)) {
      const end = moment(event.end);
      this.dateLabel =
          `${start.format('ddd, MMM D')} – ${end.format('ddd, MMM D, YYYY')}`;
      const days = moment(lastDay(event)).diff(start.clone().startOf('day'), 'days') + 1;
      this.time = event.allDay ?
          `${days} days` :
          `${days} days, starting ${start.format('h:mm A')}`;
    } else {
      this.dateLabel = start.format('dddd, MMMM D, YYYY');
      this.time = timeLabel(event);
    }
    this.soon = soonLabel(event);
    this.past = lastDay(event) < moment().format('YYYY-MM-DD');
    this.kind = event.category || 'other';
    this.place = placeName(event.location);
    this.linkLabel = (event.link || '')
                         .replace(/^https?:\/\/(www\.)?/i, '')
                         .replace(/\/$/, '');
    this.category =
        EVENT_CATEGORIES.find(c => c.value === event.category)?.label || '';
    this.description = this.linkify(event.description || '');
    this.mapUrl = mapLink(event.location);
    this.googleUrl = googleCalendarUrl(event);
    this.postedBy = event.createdByName || '';
  }

  dismiss(action?: 'edit'|'delete') {
    this.modalController.dismiss(action ? {action} : undefined);
  }

  /** Hand the event to whatever calendar app opens .ics files. */
  downloadIcs() {
    const blob = new Blob([icsFile(this.event)], {type: 'text/calendar'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${
        this.event.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() ||
        'event'}.ics`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async share() {
    const url = `${location.origin}/calendar?event=${this.event.id}`;
    const nav = navigator as Navigator & {share?: (data: object) => Promise<void>};
    if (nav.share) {
      try {
        await nav.share({title: this.event.title, url});
      } catch {
        // closed the share sheet: nothing to do
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      await this.toast('Link copied');
    } catch {
      await this.toast(url);
    }
  }

  private linkify(text: string): TextPart[] {
    return text.split(URL_PATTERN).filter(part => part).map(part => {
      return /^https?:\/\//.test(part) ? {text: part, url: part} : {text: part};
    });
  }

  private async toast(message: string) {
    const toast = await this.toastController.create(
        {message, duration: 2500, color: 'dark', position: 'bottom'});
    await toast.present();
  }
}
