import {Component, Input, OnInit} from '@angular/core';
import {ModalController} from '@ionic/angular';
import * as moment from 'moment';
import {BackblastService, PaxEditResult} from 'src/app/services/backblast.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {Backblast} from 'types';

/** One man on the list being edited. */
interface Entry {
  /** The name as the stats server keeps it: lowercase. */
  name: string;
  shown: string;
  isQ: boolean;
  wasQ: boolean;
  isFng: boolean;
  /** On the backblast before this edit. */
  wasHere: boolean;
  removed: boolean;
}

/** A man who could be added. */
interface Suggestion {
  name: string;
  shown: string;
  /** Typed in by hand: nobody on the Slack roster has this name. */
  offRoster: boolean;
}

const MAX_SUGGESTIONS = 6;

/**
 * An admin corrects who was at a beatdown: add a man, take one off, or
 * change who led. Nothing is saved until Save, and a man taken off stays in
 * view, struck through, until then.
 */
@Component({
  selector: 'app-edit-pax-modal',
  templateUrl: './edit-pax-modal.component.html',
  styleUrls: ['./edit-pax-modal.component.scss'],
})
export class EditPaxModalComponent implements OnInit {
  @Input() backblast!: Backblast;

  heading = '';
  /** The day it happened, YYYY-MM-DD, as the date field holds it. */
  date = '';
  /** Today in Boise: a backblast can't be from a day still to come. */
  readonly today = moment().format('YYYY-MM-DD');
  entries: Entry[] = [];
  query = '';
  suggestions: Suggestion[] = [];
  saving = false;
  error = '';

  private roster: Suggestion[] = [];

  constructor(
      private readonly modalController: ModalController,
      private readonly backblastService: BackblastService,
      private readonly paxService: PaxService,
      private readonly utilService: UtilService,
  ) {}

  ngOnInit() {
    const bb = this.backblast;
    const ao = this.utilService.normalizeName(bb.ao);
    this.heading = `${bb.title?.trim() || ao + ' backblast'} · ${
        moment(bb.date).format('MMM D, YYYY')}`;

    this.date = moment(bb.date).format('YYYY-MM-DD');

    const qs = new Set((bb.qs ?? []).map(n => n.toLowerCase()));
    const fngs = new Set((bb.fngs ?? []).map(n => n.toLowerCase()));
    const seen = new Set<string>();
    for (const raw of [...(bb.qs ?? []), ...(bb.pax ?? [])]) {
      const name = raw.toLowerCase();
      if (seen.has(name)) continue;
      seen.add(name);
      this.entries.push({
        name,
        shown: this.utilService.normalizeName(name),
        isQ: qs.has(name),
        wasQ: qs.has(name),
        isFng: fngs.has(name),
        wasHere: true,
        removed: false,
      });
    }
    this.sort();

    this.paxService.getAllData()
        .then(all => {
          this.roster = all.map(pax => ({
                                  name: pax.name.trim().toLowerCase(),
                                  shown: this.utilService.normalizeName(
                                      pax.name),
                                  offRoster: false,
                                }))
                            .sort((a, b) => a.shown.localeCompare(b.shown));
          this.search();
        })
        .catch(() => {});
  }

  /** Qs, then FNGs, then everyone else; A to Z within each. */
  private sort() {
    const rank = (e: Entry) => e.wasQ || e.isQ ? 0 : e.isFng ? 1 : 2;
    this.entries.sort(
        (a, b) => rank(a) - rank(b) ||
            a.shown.localeCompare(b.shown, undefined, {sensitivity: 'base'}));
  }

  search() {
    const typed = this.query.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!typed) {
      this.suggestions = [];
      return;
    }
    const here = new Set(this.entries.map(e => e.name));
    // names that start with what was typed come before names that hold it
    const starts: Suggestion[] = [];
    const holds: Suggestion[] = [];
    for (const pax of this.roster) {
      if (here.has(pax.name)) continue;
      const at = pax.name.indexOf(typed);
      if (at === 0) starts.push(pax);
      else if (at > 0) holds.push(pax);
    }
    this.suggestions = [...starts, ...holds].slice(0, MAX_SUGGESTIONS);
    const known = here.has(typed) || this.roster.some(p => p.name === typed);
    if (!known && typed.length >= 2) {
      this.suggestions.push({
        name: typed,
        shown: this.utilService.normalizeName(typed),
        offRoster: true,
      });
    }
  }

  /** Whether what was typed is already on the list. */
  get alreadyHere(): Entry|undefined {
    const typed = this.query.replace(/\s+/g, ' ').trim().toLowerCase();
    return typed ? this.entries.find(e => e.name === typed) : undefined;
  }

  add(pick: Suggestion) {
    this.entries.push({
      name: pick.name,
      shown: pick.shown,
      isQ: false,
      wasQ: false,
      isFng: false,
      wasHere: false,
      removed: false,
    });
    this.sort();
    this.query = '';
    this.suggestions = [];
    this.error = '';
  }

  /** Enter in the search box takes the first suggestion. */
  addFirst() {
    if (this.suggestions.length) this.add(this.suggestions[0]);
  }

  remove(entry: Entry) {
    this.error = '';
    if (entry.wasHere) {
      entry.removed = true;
      entry.isQ = false;
    } else {
      // never saved, so there is nothing to keep in view
      this.entries = this.entries.filter(e => e !== entry);
    }
  }

  restore(entry: Entry) {
    entry.removed = false;
    entry.isQ = entry.wasQ;
    this.error = '';
  }

  toggleQ(entry: Entry) {
    entry.isQ = !entry.isQ;
    this.error = '';
  }

  get added(): number {
    return this.entries.filter(e => !e.wasHere).length;
  }

  get removed(): number {
    return this.entries.filter(e => e.removed).length;
  }

  get qChanged(): boolean {
    return this.entries.some(e => !e.removed && e.isQ !== e.wasQ);
  }

  get count(): number {
    return this.entries.filter(e => !e.removed).length;
  }

  get hasQ(): boolean {
    return this.entries.some(e => e.isQ && !e.removed);
  }

  /** The day was moved, to one that has already happened. */
  get dateChanged(): boolean {
    return this.dateOk &&
        this.date !== moment(this.backblast.date).format('YYYY-MM-DD');
  }

  get dateOk(): boolean {
    return /^\d{4}-\d{2}-\d{2}$/.test(this.date) &&
        moment(this.date, 'YYYY-MM-DD', true).isValid() &&
        this.date <= this.today;
  }

  get dirty(): boolean {
    return this.added > 0 || this.removed > 0 || this.qChanged ||
        this.dateChanged;
  }

  /** "2 added · 1 removed · Q changed", or what is stopping a save. */
  get summary(): string {
    if (!this.hasQ) return 'Pick a Q before saving';
    if (!this.dateOk) return 'Pick a day that has already happened';
    const parts: string[] = [];
    if (this.dateChanged) {
      parts.push(`Moved to ${moment(this.date).format('ddd, MMM D')}`);
    }
    if (this.added) parts.push(`${this.added} added`);
    if (this.removed) parts.push(`${this.removed} removed`);
    if (this.qChanged) parts.push('Q changed');
    return parts.join(' · ') || 'No changes yet';
  }

  async save() {
    if (!this.dirty || !this.hasQ || !this.dateOk || this.saving) return;
    this.saving = true;
    this.error = '';
    const kept = this.entries.filter(e => !e.removed);
    try {
      const result: PaxEditResult = await this.backblastService.editPax(
          this.backblast.id, kept.filter(e => e.isQ).map(e => e.name),
          kept.map(e => e.name), this.dateChanged ? this.date : undefined);
      await this.modalController.dismiss(result, 'saved');
    } catch (e) {
      // the server's own words say what it would not do
      this.error = (e as {message?: string})?.message ||
          'That didn\'t save. Try again.';
      this.saving = false;
    }
  }

  close() {
    this.modalController.dismiss();
  }

  trackByName(_index: number, entry: Entry) {
    return entry.name;
  }
}
