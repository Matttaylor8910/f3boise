import {Component, ElementRef, Input, OnInit, ViewChild} from '@angular/core';
import {ModalController} from '@ionic/angular';
import * as moment from 'moment';
import {EVENT_CATEGORIES, EventsService, F3EventDraft, timeLabel} from 'src/app/services/events.service';
import {F3Event, F3EventCategory} from 'types';

/** The form for adding an event to the calendar, or changing one. */
@Component({
  selector: 'app-event-editor',
  templateUrl: './event-editor.component.html',
  styleUrls: ['./event-editor.component.scss'],
})
export class EventEditorComponent implements OnInit {
  /** The event being changed; leave out to add a new one. */
  @Input() event?: F3Event;
  /** 'YYYY-MM-DD' to start a new event on. */
  @Input() day?: string;
  @Input() createdBy = '';
  @Input() createdByName = '';

  readonly categories = EVENT_CATEGORIES;

  title = '';
  date = '';
  endDate = '';
  startTime = '06:00';
  endTime = '';
  allDay = false;
  multiDay = false;
  location = '';
  category: F3EventCategory|'' = '';
  link = '';
  description = '';
  /** Announce a new event in Slack's #events; off when it's already there. */
  postToSlack = true;

  saving = false;
  error = '';
  /** Only point at what's missing once they've tried to save. */
  tried = false;

  constructor(
      private readonly modalController: ModalController,
      private readonly eventsService: EventsService,
  ) {}

  ngOnInit() {
    const event = this.event;
    if (!event) {
      this.date = this.day || moment().format('YYYY-MM-DD');
      return;
    }
    this.title = event.title;
    this.date = event.start.slice(0, 10);
    this.allDay = !!event.allDay;
    this.startTime = event.start.slice(11, 16) || '06:00';
    if (event.end) {
      const endDay = event.end.slice(0, 10);
      this.multiDay = endDay > this.date;
      this.endDate = this.multiDay ? endDay : '';
      this.endTime = event.end.slice(11, 16);
    }
    this.location = event.location || '';
    this.category = event.category || '';
    this.link = event.link || '';
    this.description = event.description || '';
  }

  @ViewChild('titleInput') private titleInput?: ElementRef<HTMLInputElement>;

  /** Start a new event in the name field, where there's a keyboard to hand. */
  ionViewDidEnter() {
    if (!this.isEdit && window.matchMedia?.('(pointer: fine)').matches) {
      this.titleInput?.nativeElement.focus();
    }
  }

  /** Tapping the kind that's already picked clears it: it's optional. */
  /** "Convergence, CSAUP, race" for the kind that's picked. */
  get categoryHint(): string {
    return this.categories.find(c => c.value === this.category)?.hint || '';
  }

  pickCategory(value: F3EventCategory) {
    this.category = this.category === value ? '' : value;
  }

  /** How the date and time will read on the calendar, once they make sense. */
  get preview(): string {
    if (!this.date || (!this.allDay && !this.startTime)) return '';
    const draft = this.toDraft();
    if (draft.end && draft.end <= draft.start) draft.end = undefined;
    const day = moment(this.date);
    if (!day.isValid()) return '';
    const when = timeLabel({...draft, createdBy: ''});
    const multi = !!draft.end && draft.end.slice(0, 10) > this.date;
    return multi ? `${when}, ${day.format('YYYY')}` :
                   `${day.format('ddd, MMM D, YYYY')} \u00b7 ${when}`;
  }

  get isEdit(): boolean {
    return !!this.event;
  }

  /**
   * Whether saving would post to Slack at all, so the choice is only offered
   * when there is one: new events, and not ones logged after the fact.
   */
  get canPostToSlack(): boolean {
    if (this.isEdit || !this.date) return false;
    const lastDay = this.multiDay && this.endDate ? this.endDate : this.date;
    return lastDay >= moment().format('YYYY-MM-DD');
  }

  get titleMissing(): boolean {
    return this.tried && !this.title.trim();
  }

  get dateMissing(): boolean {
    return this.tried && !this.date;
  }

  dismiss() {
    this.modalController.dismiss();
  }

  async save() {
    this.tried = true;
    this.error = this.validate();
    if (this.error) return;

    const draft = this.toDraft();
    this.saving = true;
    try {
      if (this.event?.id) {
        await this.eventsService.updateEvent(this.event.id, draft);
      } else {
        await this.eventsService.createEvent(
            draft, this.createdBy, this.createdByName,
            this.postToSlack || !this.canPostToSlack);
      }
      this.modalController.dismiss({saved: draft});
    } catch {
      this.error = 'That didn\'t save. Check your connection and try again.';
    } finally {
      this.saving = false;
    }
  }

  private validate(): string {
    if (!this.title.trim()) return 'Give the event a name.';
    if (!this.date) return 'Pick the day it happens.';
    if (!this.allDay && !this.startTime) return 'Pick a start time, or mark it all day.';
    if (this.multiDay && this.endDate && this.endDate < this.date) {
      return 'The last day is before the first day.';
    }
    const sameDay = !this.multiDay || !this.endDate || this.endDate === this.date;
    if (!this.allDay && sameDay && this.endTime && this.endTime <= this.startTime) {
      return 'The end time is before the start time.';
    }
    if (this.link.trim() && !/^https?:\/\//i.test(this.link.trim())) {
      return 'The link should start with https://';
    }
    return '';
  }

  private toDraft(): F3EventDraft {
    const lastDay = this.multiDay && this.endDate ? this.endDate : this.date;
    let start = this.date;
    let end: string|undefined;
    if (this.allDay) {
      end = lastDay > this.date ? lastDay : undefined;
    } else {
      start = `${this.date}T${this.startTime}`;
      if (this.endTime) {
        end = `${lastDay}T${this.endTime}`;
      } else if (lastDay > this.date) {
        end = `${lastDay}T${this.startTime}`;
      }
    }
    return {
      title: this.title,
      start,
      end,
      allDay: this.allDay,
      location: this.location,
      category: this.category || undefined,
      link: this.link,
      description: this.description,
    };
  }
}
