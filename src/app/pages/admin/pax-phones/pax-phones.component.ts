import {Component, OnDestroy, OnInit} from '@angular/core';
import {ToastController} from '@ionic/angular';
import {Subscription} from 'rxjs';
import {PaxPhone, paxPhoneId, PaxPhonesService} from 'src/app/services/pax-phones.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {formatNational, formatPhone, phoneErrorMessage, toE164} from 'src/app/util/phone';
import {Pax} from 'types';

/** Rows drawn at once; searching narrows the rest into view. */
const MAX_ROWS = 60;

/** One PAX in the list, with the number he signs in with, if any. */
export interface PaxPhoneRow {
  readonly pax: Pax;
  readonly displayName: string;
  /** Lowercased roster email, '' when the roster has none for him. */
  readonly email: string;
  readonly phone?: PaxPhone;
  /** The number formatted for the button, e.g. "(208) 555-0123". */
  readonly phoneLabel: string;
}

/**
 * Admin view of the roster for attaching phone numbers. A PAX with a number
 * signs in with a text code and lands on his own profile, with no password
 * or confirmation email. Saving writes `paxPhones/{email}`; the row shows
 * the Cloud Function's answer as it arrives.
 */
@Component({
  selector: 'app-admin-pax-phones',
  templateUrl: './pax-phones.component.html',
  styleUrls: ['./pax-phones.component.scss'],
})
export class PaxPhonesComponent implements OnInit, OnDestroy {
  loading = true;
  error = '';

  query = '';
  filter: 'all'|'with' = 'all';

  /** The rows on screen, after search, filter and the cap. */
  rows: PaxPhoneRow[] = [];
  /** How many matched before the cap. */
  matchCount = 0;
  withPhoneCount = 0;

  /** The PAX whose number is being edited. */
  editing?: PaxPhoneRow;
  draft = '';
  saving = false;
  dialogError = '';

  private roster: Pax[] = [];
  private phones = new Map<string, PaxPhone>();
  private readonly subs = new Subscription();

  constructor(
      private readonly paxService: PaxService,
      private readonly paxPhones: PaxPhonesService,
      private readonly utilService: UtilService,
      private readonly toast: ToastController,
  ) {}

  async ngOnInit(): Promise<void> {
    this.subs.add(this.paxPhones.watchAll().subscribe({
      next: phones => {
        this.phones = new Map(phones.map(p => [p.email, p]));
        this.rebuild();
      },
      error: err => {
        this.error = phoneErrorMessage(err);
      },
    }));
    try {
      this.roster = [...await this.paxService.getAllData()].sort(
          (a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      this.error = 'Couldn\'t load the roster. Reload to try again.';
    } finally {
      this.loading = false;
    }
    this.rebuild();
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
  }

  get draftE164(): string|null {
    return toE164(this.draft);
  }

  /** The draft is a complete number and differs from what is saved. */
  get canSave(): boolean {
    return !this.saving && !!this.draftE164 &&
        this.draftE164 !== this.editing?.phone?.phone;
  }

  onSearch(event: Event): void {
    const target = event.target as HTMLIonSearchbarElement|null;
    this.query = target?.value ?? '';
    this.rebuild();
  }

  setFilter(filter: 'all'|'with'): void {
    this.filter = filter;
    this.rebuild();
  }

  open(row: PaxPhoneRow): void {
    if (!row.email) return;
    this.editing = row;
    this.draft = row.phone?.phone.startsWith('+1') ?
        formatNational(row.phone.phone.slice(2)) :
        '';
    this.dialogError = '';
  }

  closeDialog(): void {
    this.editing = undefined;
    this.saving = false;
  }

  onDraft(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.draft = input.value = formatNational(input.value);
  }

  async save(): Promise<void> {
    const row = this.editing;
    const phone = this.draftE164;
    if (!row || !phone || !this.canSave) return;
    this.saving = true;
    this.dialogError = '';
    try {
      await this.paxPhones.attach(row.email, row.pax.name, phone);
      this.closeDialog();
    } catch (e) {
      this.dialogError = phoneErrorMessage(e);
      this.saving = false;
    }
  }

  async remove(): Promise<void> {
    const row = this.editing;
    if (!row || this.saving) return;
    this.saving = true;
    this.dialogError = '';
    try {
      await this.paxPhones.remove(row.email);
      this.closeDialog();
      const toast = await this.toast.create({
        message: `Removed ${row.displayName}'s number. He can still sign in with email.`,
        duration: 3500,
        position: 'top',
      });
      await toast.present();
    } catch (e) {
      this.dialogError = phoneErrorMessage(e);
      this.saving = false;
    }
  }

  trackRow(_index: number, row: PaxPhoneRow): string {
    return row.pax.id || row.pax.name;
  }

  private rebuild(): void {
    const query = this.query.toLowerCase().trim();
    const all = this.roster.map(pax => this.toRow(pax));
    this.withPhoneCount = all.filter(row => row.phone).length;

    let matches = all;
    if (this.filter === 'with') matches = matches.filter(row => row.phone);
    if (query) {
      const digits = query.replace(/\D/g, '');
      const starts: PaxPhoneRow[] = [];
      const contains: PaxPhoneRow[] = [];
      for (const row of matches) {
        const name = row.pax.name.toLowerCase();
        if (name.startsWith(query)) {
          starts.push(row);
        } else if (
            name.includes(query) || row.email.includes(query) ||
            (digits.length >= 3 && row.phone?.phone.includes(digits))) {
          contains.push(row);
        }
      }
      matches = [...starts, ...contains];
    }
    this.matchCount = matches.length;
    this.rows = matches.slice(0, MAX_ROWS);

    // keep the open dialog pointed at the live row
    if (this.editing) {
      const id = this.trackRow(0, this.editing);
      this.editing =
          all.find(row => this.trackRow(0, row) === id) ?? this.editing;
    }
  }

  private toRow(pax: Pax): PaxPhoneRow {
    const email = pax.email ? paxPhoneId(pax.email) : '';
    const phone = email ? this.phones.get(email) : undefined;
    return {
      pax,
      displayName: this.utilService.normalizeName(pax.name),
      email,
      phone,
      phoneLabel: formatPhone(phone?.phone),
    };
  }
}
