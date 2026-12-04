import {Component, ElementRef, HostListener, Input, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {ModalController} from '@ionic/angular';
import * as moment from 'moment';
import {EVENT_CATEGORIES, EventsService, F3EventDraft, ScannedEvent, timeLabel} from 'src/app/services/events.service';
import {F3Event, F3EventCategory} from 'types';

/** The longest side a picture is sent at: plenty to read a screenshot. */
const SCAN_MAX_SIDE = 1568;
/** How long the fields a picture filled in stay lit up. */
const FILLED_FLASH_MS = 2400;

/** The parts of the form a picture can fill in. */
type FormPart = 'title'|'category'|'when'|'location'|'link'|'description';

/** Everything the form holds, for putting it back after a picture. */
interface FormValues {
  title: string;
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  multiDay: boolean;
  location: string;
  category: F3EventCategory|'';
  link: string;
  description: string;
}

/** The form for adding an event to the calendar, or changing one. */
@Component({
  selector: 'app-event-editor',
  templateUrl: './event-editor.component.html',
  styleUrls: ['./event-editor.component.scss'],
})
export class EventEditorComponent implements OnInit, OnDestroy {
  /** The event being changed; leave out to add a new one. */
  @Input() event?: F3Event;
  /** 'YYYY-MM-DD' to start a new event on. */
  @Input() day?: string;
  @Input() createdBy = '';
  @Input() createdByName = '';
  /** Offer to fill a new event in from a pasted screenshot or flyer. */
  @Input() canScan = false;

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

  /**
   * Filling the form in from a picture: nothing yet, reading it, filled in,
   * or couldn't.
   */
  scanState: 'idle'|'reading'|'done'|'failed' = 'idle';
  /** The picture itself, shrunk, shown beside what it's doing. */
  scanThumb = '';
  /** Why it couldn't, or what it couldn't find for him to fill in himself. */
  scanNote = '';
  /** A picture is being dragged over the dialog. */
  dragOver = false;
  /** The parts a picture just filled in, lit up for a moment. */
  filled = new Set<FormPart>();
  /** The form as it was before the picture, for Undo. */
  private beforeScan?: FormValues;
  /** Counts scans, so a slow answer can't land on a newer picture. */
  private scanRun = 0;
  private filledTimer?: ReturnType<typeof setTimeout>;
  private dragDepth = 0;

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

  ngOnDestroy() {
    // an answer still on its way has nowhere to land
    this.scanRun++;
    clearTimeout(this.filledTimer);
  }

  @ViewChild('titleInput') private titleInput?: ElementRef<HTMLInputElement>;

  /** Only a new event can be filled in from a picture. */
  get scanOffered(): boolean {
    return this.canScan && !this.isEdit;
  }

  /** A picture pasted anywhere in the dialog fills the form in. */
  @HostListener('document:paste', ['$event'])
  onPaste(event: ClipboardEvent) {
    if (!this.scanOffered) return;
    const picture = pictureIn(event.clipboardData);
    if (!picture) return;  // text pasted into a field is just text
    event.preventDefault();
    this.scan(picture);
  }

  @HostListener('dragenter', ['$event'])
  onDragEnter(event: DragEvent) {
    if (!this.scanOffered || !carriesFiles(event)) return;
    event.preventDefault();
    this.dragDepth++;
    this.dragOver = true;
  }

  @HostListener('dragover', ['$event'])
  onDragOver(event: DragEvent) {
    // without this the browser opens a dropped picture instead
    if (this.scanOffered && carriesFiles(event)) event.preventDefault();
  }

  @HostListener('dragleave')
  onDragLeave() {
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0) this.dragOver = false;
  }

  @HostListener('drop', ['$event'])
  onDrop(event: DragEvent) {
    this.dragDepth = 0;
    this.dragOver = false;
    if (!this.scanOffered || !carriesFiles(event)) return;
    event.preventDefault();
    const picture = pictureIn(event.dataTransfer);
    if (picture) this.scan(picture);
  }

  onPicturePicked(input: HTMLInputElement) {
    const picture = input.files?.[0];
    // so picking the same picture again still counts as a change
    input.value = '';
    if (picture) this.scan(picture);
  }

  /** Read an event out of the picture and fill the form in with it. */
  async scan(picture: File) {
    if (!this.scanOffered || this.saving) return;
    const run = ++this.scanRun;
    // Undo goes back to before the first picture, however many are tried
    this.beforeScan = this.beforeScan ?? this.values();
    this.scanState = 'reading';
    this.scanNote = '';
    this.scanThumb = '';
    this.setFilled([]);

    try {
      const dataUrl = await shrink(picture);
      if (run !== this.scanRun) return;
      this.scanThumb = dataUrl;
      const found = await this.eventsService.scanImage(
          dataUrl.slice(dataUrl.indexOf(',') + 1), 'image/jpeg');
      if (run !== this.scanRun) return;
      if (!found.isEvent || (!found.title && !found.date)) {
        this.scanState = 'failed';
        this.scanNote = 'Couldn\'t find an event in that picture.';
        return;
      }
      this.fillFrom(found);
      this.scanState = 'done';
    } catch (error) {
      if (run !== this.scanRun) return;
      this.scanState = 'failed';
      this.scanNote = error instanceof Error && error.message ?
          error.message :
          'Couldn\'t read that picture. Try another.';
    }
  }

  /** Put the form back the way it was before any picture. */
  undoScan() {
    this.scanRun++;
    if (this.beforeScan) Object.assign(this, this.beforeScan);
    this.beforeScan = undefined;
    this.scanState = 'idle';
    this.scanNote = '';
    this.scanThumb = '';
    this.setFilled([]);
  }

  private values(): FormValues {
    return {
      title: this.title,
      date: this.date,
      endDate: this.endDate,
      startTime: this.startTime,
      endTime: this.endTime,
      allDay: this.allDay,
      multiDay: this.multiDay,
      location: this.location,
      category: this.category,
      link: this.link,
      description: this.description,
    };
  }

  /**
   * Lay what the picture said over the form. A field it said nothing about
   * keeps what was there, and the two he must get right, the day and the
   * time, are called out when the picture didn't give them.
   */
  private fillFrom(found: ScannedEvent) {
    const parts: FormPart[] = [];
    const missing: string[] = [];
    if (found.title) {
      this.title = found.title;
      parts.push('title');
    }
    if (found.category) {
      this.category = found.category;
      parts.push('category');
    }
    if (found.date) {
      this.date = found.date;
      this.multiDay = !!found.endDate && found.endDate > found.date;
      this.endDate = this.multiDay ? found.endDate : '';
      this.allDay = found.allDay && !found.startTime;
      if (found.startTime) {
        this.startTime = found.startTime;
        this.endTime = found.endTime;
      } else if (!this.allDay) {
        missing.push('time');
      }
      parts.push('when');
    } else {
      missing.push('date');
    }
    if (found.location) {
      this.location = found.location;
      parts.push('location');
    }
    if (found.link) {
      this.link = found.link;
      parts.push('link');
    }
    if (found.description) {
      this.description = found.description;
      parts.push('description');
    }
    this.scanNote = missing.length ?
        `It didn't give a ${missing.join(' or ')}, so set that yourself.` :
        '';
    this.tried = false;
    this.error = '';
    this.setFilled(parts);
  }

  private setFilled(parts: FormPart[]) {
    clearTimeout(this.filledTimer);
    this.filled = new Set(parts);
    if (parts.length) {
      this.filledTimer =
          setTimeout(() => this.filled = new Set(), FILLED_FLASH_MS);
    }
  }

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

/** The first picture on a clipboard or in a drop, if there is one. */
function pictureIn(data: DataTransfer|null): File|null {
  for (const item of Array.from(data?.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      return item.getAsFile();
    }
  }
  return null;
}

function carriesFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

/**
 * The picture as a JPEG data URL no bigger than it needs to be to read: a
 * phone screenshot is several megabytes, and none of that helps.
 */
async function shrink(picture: File): Promise<string> {
  const url = URL.createObjectURL(picture);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () =>
          reject(new Error('That file isn\'t a picture this can read.'));
      image.src = url;
    });
    const scale = Math.min(
        1, SCAN_MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Couldn\'t read that picture. Try another.');
    // a transparent screenshot would otherwise turn black as a JPEG
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
}
