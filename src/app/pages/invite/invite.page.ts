import {Component, ElementRef, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {Router} from '@angular/router';
import {firstValueFrom, Subscription} from 'rxjs';
import {AuthService} from 'src/app/services/auth.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {AppPax, nameKey, PaxInviteService} from 'src/app/services/pax-invite.service';
import {PaxPhonesService} from 'src/app/services/pax-phones.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {formatNational, formatPhone, toE164} from 'src/app/util/phone';
import {goToSignIn} from 'src/app/util/sign-in';
import {Pax} from 'types';

import {REGION, REGION_LABELS} from '../../../../constants';

/** How many names the list offers at once. */
const MAX_MATCHES = 6;
/** Letters before the list starts guessing. */
const MIN_QUERY = 2;

/** A man the name field can land on. */
interface Candidate {
  /** On the Slack roster, or only named in the app so far. */
  kind: 'roster'|'app';
  /** The name as stored, for the avatar and the request. */
  name: string;
  /** The name as shown. */
  label: string;
  key: string;
  /** Roster email: what a roster PAX is invited by. */
  email?: string;
  region?: REGION;
  /** What the list says under his name. */
  note: string;
  /** He already has a number to sign in with. */
  hasPhone: boolean;
  last2?: string;
}

/** What just happened, for the page that says so. */
interface Outcome {
  label: string;
  /** Formatted, or '' when he was added without one. */
  phone: string;
}

/**
 * Bring a man into the app: his F3 name, then his phone number. The name
 * field knows everyone on the roster and everyone already named in the app,
 * so a man is only ever typed in once; a name nobody knows can be added on
 * the spot, with his number if it's known and without if it isn't.
 *
 * Open to anyone who is in. The Cloud Function has the last word on who may
 * do what (changing a number that's already set is for admins).
 */
@Component({
  selector: 'app-invite',
  templateUrl: './invite.page.html',
  styleUrls: ['./invite.page.scss'],
})
export class InvitePage implements OnInit, OnDestroy {
  @ViewChild('nameInput') private readonly nameInput?: ElementRef<HTMLElement>;
  @ViewChild('phoneInput')
  private readonly phoneInput?: ElementRef<HTMLElement>;

  readonly regions = Object.values(REGION).map(
      id => ({id, label: REGION_LABELS[id]}));

  query = '';
  matches: Candidate[] = [];
  /** The typed name isn't anybody's, so it can be added. */
  canAddNew = false;
  /** Which row the arrow keys are on; the last one is "add a new man". */
  active = 0;

  /** The man chosen from the list. */
  picked?: Candidate;
  /** A name nobody knows, being added. */
  newName = '';
  region?: REGION;
  national = '';
  busy = false;
  error = '';
  done?: Outcome;

  private everyone: Candidate[] = [];
  private roster: Candidate[] = [];
  private subs = new Subscription();

  constructor(
      readonly utilService: UtilService,
      private readonly auth: AuthService,
      private readonly router: Router,
      private readonly paxService: PaxService,
      private readonly currentPax: CurrentPaxService,
      private readonly invites: PaxInviteService,
      private readonly paxPhones: PaxPhonesService,
  ) {}

  async ngOnInit() {
    const user = await firstValueFrom(this.auth.authState$);
    if (!this.auth.isIn(user)) {
      await goToSignIn(this.router);
      return;
    }
    void this.loadRoster();
    this.subs.add(this.invites.watchAppPax().subscribe({
      next: appPax => this.merge(appPax),
      error: () => this.merge([]),
    }));
    void this.guessRegion();
  }

  ngOnDestroy() {
    this.subs.unsubscribe();
  }

  /** A name is settled, one way or the other. */
  get chosen(): boolean {
    return !!this.picked || !!this.newName;
  }

  get chosenLabel(): string {
    return this.picked?.label ?? this.newName;
  }

  get e164(): string|null {
    return toE164(this.national);
  }

  /** A man who isn't on the roster can be added before his number is known. */
  get phoneOptional(): boolean {
    return !this.picked || this.picked.kind === 'app';
  }

  get canSubmit(): boolean {
    if (this.busy || !this.chosen) return false;
    if (this.newName && !this.region) return false;
    return !!this.e164 || (this.phoneOptional && !this.national.trim());
  }

  get submitLabel(): string {
    if (this.e164) return this.picked?.hasPhone ? 'Change his number' : 'Invite him';
    return this.phoneOptional ? 'Add him without a number' : 'Invite him';
  }

  onQuery(event: Event) {
    this.query = (event.target as HTMLInputElement).value;
    this.search();
  }

  onPhone(event: Event) {
    const input = event.target as HTMLInputElement;
    this.national = formatNational(input.value);
    input.value = this.national;
    this.error = '';
  }

  /** Arrow keys and Enter work the list without leaving the field. */
  onKey(event: KeyboardEvent) {
    const rows = this.matches.length + (this.canAddNew ? 1 : 0);
    if (!rows) return;
    if (event.key === 'ArrowDown') {
      this.active = (this.active + 1) % rows;
    } else if (event.key === 'ArrowUp') {
      this.active = (this.active - 1 + rows) % rows;
    } else if (event.key === 'Enter') {
      const match = this.matches[this.active];
      if (match) {
        void this.pick(match);
      } else {
        this.addNew();
      }
    } else {
      return;
    }
    event.preventDefault();
  }

  async pick(candidate: Candidate) {
    this.picked = candidate;
    this.newName = '';
    this.error = '';
    this.focusPhone();
    if (candidate.kind === 'roster' && candidate.email && !candidate.hasPhone) {
      // whether he already signs in with a number, and how it ends
      const hint = await this.paxPhones.getHint(candidate.email);
      if (hint && this.picked === candidate) {
        candidate.hasPhone = true;
        candidate.last2 = hint.last2;
      }
    }
  }

  addNew() {
    this.picked = undefined;
    this.newName = this.query.replace(/\s+/g, ' ').trim();
    this.error = '';
    this.focusPhone();
  }

  /** Back to the name field, with what was typed still in it. */
  change() {
    this.picked = undefined;
    this.newName = '';
    this.error = '';
    setTimeout(() => this.nameInput?.nativeElement.focus());
  }

  async submit() {
    if (!this.canSubmit) return;
    this.busy = true;
    this.error = '';
    const phone = this.e164 ?? undefined;
    try {
      const result = await this.invites.invite(
          this.picked?.kind === 'roster' ?
              {email: this.picked.email, phone} :
              {
                name: this.picked?.name ?? this.newName,
                region: this.picked?.region ?? this.region,
                phone,
              });
      this.done = {
        label: this.picked?.label ?? result.name,
        phone: result.invited ? formatPhone(phone) : '',
      };
    } catch (e) {
      this.error = reason(e);
    } finally {
      this.busy = false;
    }
  }

  /** Clear the form for the next man. */
  another() {
    this.done = undefined;
    this.picked = undefined;
    this.newName = '';
    this.query = '';
    this.national = '';
    this.matches = [];
    this.canAddNew = false;
    setTimeout(() => this.nameInput?.nativeElement.focus());
  }

  trackByKey(_index: number, candidate: Candidate) {
    return candidate.kind + candidate.key;
  }

  private async loadRoster() {
    let pax: Pax[] = [];
    try {
      pax = await this.paxService.getAllData();
    } catch (e) {
      // the roster is down: men named in the app can still be found
    }
    this.roster = pax.map(p => ({
                            kind: 'roster',
                            name: p.name,
                            label: this.utilService.normalizeName(p.name),
                            key: nameKey(p.name),
                            email: p.email,
                            note: 'On the roster',
                            hasPhone: false,
                          }));
    this.everyone = [...this.roster, ...this.everyone.filter(c => c.kind === 'app')];
    this.search();
  }

  private merge(appPax: AppPax[]) {
    const named: Candidate[] = appPax.filter(p => p.name).map(p => {
      const where = p.region ? REGION_LABELS[p.region] : '';
      const by = p.addedByName ?
          `Added by ${this.utilService.normalizeName(p.addedByName)}` :
          'Added in the app';
      return {
        kind: 'app',
        name: p.name,
        label: p.name,
        key: nameKey(p.name),
        region: p.region,
        note: [where, p.hasPhone ? 'Already in' : `${by}, no number yet`]
                  .filter(Boolean)
                  .join(' · '),
        hasPhone: p.hasPhone,
        last2: p.last2,
      };
    });
    this.everyone = [...this.roster, ...named];
    this.search();
  }

  /** Names that start with what was typed, then names that contain it. */
  private search() {
    const key = nameKey(this.query);
    this.active = 0;
    if (key.length < MIN_QUERY) {
      this.matches = [];
      this.canAddNew = false;
      return;
    }
    const starts = this.everyone.filter(c => c.key.startsWith(key));
    const contains =
        this.everyone.filter(c => !c.key.startsWith(key) && c.key.includes(key));
    const byLength = (a: Candidate, b: Candidate) => a.key.length - b.key.length;
    this.matches =
        [...starts.sort(byLength), ...contains.sort(byLength)].slice(
            0, MAX_MATCHES);
    this.canAddNew = !this.everyone.some(c => c.key === key);
  }

  /** A new man most likely posts where the PAX adding him does. */
  private async guessRegion() {
    const member = this.auth.member?.region;
    const known = Object.values(REGION).find(r => r === member);
    if (known) {
      this.region = known;
      return;
    }
    try {
      const me = await firstValueFrom(this.currentPax.pax$);
      if (me) this.region = this.region ?? await this.currentPax.getRegion(me.name);
    } catch (e) {
      // he picks it himself
    }
  }

  private focusPhone() {
    setTimeout(() => this.phoneInput?.nativeElement.focus());
  }
}

/** The Cloud Function's own words when it gave any. */
function reason(error: unknown): string {
  const e = error as {code?: string, message?: string};
  if (e?.code === 'functions/internal' || !e?.message || e.message === 'internal') {
    return 'Couldn\'t add him. Check your connection and try again.';
  }
  return e.message;
}
