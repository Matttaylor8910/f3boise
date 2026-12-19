import {Injectable} from '@angular/core';
import {Router} from '@angular/router';
import {BehaviorSubject, firstValueFrom} from 'rxjs';
import {Pax} from 'types';

import {AuthService} from './auth.service';
import {CurrentPaxService} from './current-pax.service';
import {PaxPhonesService} from './pax-phones.service';
import {PaxService} from './pax.service';

/** What the full-screen page over the app is showing, if anything. */
export type GateState =
    /** Nothing: the app is in view. */
    {kind: 'idle'}|
    /** An admin attached this number moments ago; the link is finishing. */
    {kind: 'setting-up', paxName?: string}|
    /** Signed in; finding his PAX record. */
    {kind: 'loading-profile', pax?: Pax}|
    /** The number isn't tied to any PAX. */
    {kind: 'unlinked', phone: string}|
    /** Linked while he waited, onto an account he must sign in to afresh. */
    {kind: 'relogin', paxName?: string};

/** How often to ask Firebase whether the link has landed. */
const LINK_POLL_MS = 1000;
/** How long to wait for it before giving up. */
const LINK_TIMEOUT_MS = 25_000;

/**
 * What happens right after a phone number signs in. Nearly always the
 * number is already on a PAX's account, so this finds his PAX record and
 * takes him to his profile. The page it shows is only ever seen when that
 * takes a moment.
 *
 * The rare cases are a number an admin attached seconds ago, where the
 * Cloud Function is still linking (wait for it), and a number nobody
 * attached at all (say so, and throw the empty account away).
 */
@Injectable({providedIn: 'root'})
export class AccountGateService {
  readonly state$ = new BehaviorSubject<GateState>({kind: 'idle'});

  private running = false;

  constructor(
      private readonly auth: AuthService,
      private readonly paxService: PaxService,
      private readonly paxPhones: PaxPhonesService,
      private readonly currentPax: CurrentPaxService,
      private readonly router: Router,
  ) {
    void this.resume();
  }

  /**
   * Call once a phone number has signed in.
   * @param landOn Where to take him once his PAX record is found, in place
   *     of his profile
   * @returns Whether he ended up signed in to a PAX's account
   */
  async afterPhoneSignIn(landOn?: string): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      return await this.run(false, landOn);
    } finally {
      this.running = false;
    }
  }

  /** Put the app back in view. */
  close(): void {
    this.state$.next({kind: 'idle'});
  }

  /**
   * The app was closed while a number was still being linked, leaving a
   * session with a phone and no email. Pick up where that left off.
   */
  private async resume(): Promise<void> {
    const user = await firstValueFrom(this.auth.authState$);
    if (!user || user.email || !user.phoneNumber || this.running) return;
    this.running = true;
    try {
      await this.run(true);
    } finally {
      this.running = false;
    }
  }

  private async run(quiet = false, landOn?: string): Promise<boolean> {
    if (!this.auth.currentUser) return false;

    if (!this.auth.currentUser.email) {
      const linked = await this.waitForLink(quiet);
      if (!linked) return false;
    }

    // Not worth a flash of a page if the roster is already in memory, so
    // the page fades in late: see the component's styles
    this.state$.next({kind: 'loading-profile'});
    let pax: Pax|undefined;
    try {
      pax = await this.paxService.getPaxByEmail(this.auth.currentUser.email);
    } catch (e) {
      // roster unreachable: he is signed in all the same
    }
    if (pax) {
      this.state$.next({kind: 'loading-profile', pax});
      this.currentPax.choose(pax);
      // Signing in to join a challenge shouldn't walk him away from it
      if (!quiet && !this.router.url.startsWith('/challenges')) {
        await this.router.navigateByUrl(
            landOn ?? `/pax/${encodeURIComponent(pax.name)}`,
            {replaceUrl: true});
      }
    }
    this.close();
    return true;
  }

  /**
   * The signed-in number has an account of its own with no email. If an
   * admin attached the number, the Cloud Function is about to give this
   * account the PAX's email, or move the number to the account he already
   * has. Otherwise the number isn't anybody's.
   * @returns Whether this session now belongs to a PAX's account
   */
  private async waitForLink(quiet: boolean): Promise<boolean> {
    const phone = this.auth.phoneNumber;
    if (!quiet) this.state$.next({kind: 'setting-up'});

    let paxName: string|undefined;
    try {
      const doc = await this.paxPhones.findForSignedInPhone();
      if (!doc || doc.status === 'error') return this.notLinked(phone, quiet);
      paxName = doc.paxName;
    } catch (e) {
      return this.notLinked(phone, quiet);
    }

    this.state$.next({kind: 'setting-up', paxName});
    const deadline = Date.now() + LINK_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const stillHere = await this.auth.refreshUser();
      if (!stillHere) {
        // He already had an account; the number moved to it and this
        // stand-in was deleted. A fresh code signs him in to the real one.
        await this.auth.signOut();
        this.state$.next({kind: 'relogin', paxName});
        return false;
      }
      if (this.auth.currentUser?.email) return true;
      await new Promise(resolve => setTimeout(resolve, LINK_POLL_MS));
    }
    return this.notLinked(phone, quiet);
  }

  private async notLinked(phone: string, quiet: boolean): Promise<false> {
    await this.auth.discardAccount();
    this.state$.next(quiet ? {kind: 'idle'} : {kind: 'unlinked', phone});
    return false;
  }
}
