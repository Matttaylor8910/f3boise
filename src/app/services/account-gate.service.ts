import {Injectable} from '@angular/core';
import {Router} from '@angular/router';
import {BehaviorSubject, firstValueFrom} from 'rxjs';
import {Pax} from 'types';

import {REGION, REGION_LABELS} from '../../../constants';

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
    {kind: 'loading-profile'}|
    /** Found him: his name and region, for a beat, and then he's in. */
    {kind: 'welcome', pax: Pax, region?: string}|
    /** The number isn't tied to any PAX: nobody has invited it yet. */
    {kind: 'unlinked', phone: string}|
    /** He says he's in Slack: a sign-in link is on its way to that email. */
    {kind: 'link-sent', phone: string, email: string, paxName: string}|
    /**
     * He opened the link somewhere that never saw the number, so he is
     * asked whether it is his before it goes on his account.
     */
    {kind: 'confirm-link', phone: string, paxName: string}|
    /** Number and Slack email are tied together: he's in. */
    {
      kind: 'linked',
      phone: string,
      email: string,
      paxName: string,
      region?: string
    }|
    /** The emailed link was stale, used already, or couldn't be finished. */
    {kind: 'link-failed', message: string}|
    /** Linked while he waited, onto an account he must sign in to afresh. */
    {kind: 'relogin', paxName?: string};

/** How often to ask Firebase whether the link has landed. */
const LINK_POLL_MS = 1000;
/** How long to wait for it before giving up. */
const LINK_TIMEOUT_MS = 25_000;
/** How long "welcome back" stays up: long enough to read, no longer. */
export const WELCOME_MS = 1700;
/**
 * Marks the emailed sign-in link that ties a phone to a Slack email, so
 * this service finishes it and nothing else in the app tries to.
 *
 * Not `link`: Firebase reads a query parameter of that name as the real
 * link wrapped inside this one, and then finds no sign-in code in it.
 */
const PHONE_LINK_PARAM = 'tie';
/** The first links sent used `link=phone`, which is why they did nothing. */
const OLD_PHONE_LINK_PARAM = 'link';

/**
 * The address Firebase should be shown when this page was opened by a link
 * that ties a phone to a Slack email, or null when it wasn't.
 */
export function phoneLinkHref(): string|null {
  const url = new URL(window.location.href);
  const marked = url.searchParams.get(PHONE_LINK_PARAM) === 'phone' ||
      url.searchParams.get(OLD_PHONE_LINK_PARAM) === 'phone';
  if (!marked) return null;
  url.searchParams.delete(OLD_PHONE_LINK_PARAM);
  return url.toString();
}
/** localStorage: the number and email of the link this browser asked for. */
const PENDING_LINK_KEY = 'pendingPhoneLink';

/**
 * What happens right after a phone number signs in. The app is invite only,
 * so the number either belongs to a PAX or to nobody:
 *
 * - Someone who is in gave it for a man: this finds his PAX record, shows
 *   his name and region with a "welcome back", and lets him in.
 * - Nobody has: say so, point him at what he can still browse, and throw
 *   the empty account away. He gets in the first time he signs in after
 *   someone adds his number.
 *
 * The rare case in between is a number an admin attached seconds ago, where
 * the Cloud Function is still linking: wait for it.
 *
 * A PAX who is already in Slack doesn't have to wait for an invite. From
 * the "nobody has" page he gives the email his Slack account is under, we
 * email him a sign-in link, and opening it ties the number he just proved
 * to the account for that email ({@link sendLink}, {@link finishLink}).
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
    const link = phoneLinkHref();
    if (link && this.auth.isSignInWithEmailLink(link)) {
      void this.finishLink(link);
    } else {
      void this.resume();
    }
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
   * Leave the "you're not in yet" page: the account that number signed in
   * to is nobody's, so it goes.
   */
  async leaveUnlinked(): Promise<void> {
    if (this.auth.currentUser && !this.auth.isIn()) {
      await this.auth.discardAccount();
    }
    this.close();
  }

  /**
   * From the "you're not in yet" page: he's in Slack, under this email.
   * Notes the number he just proved against it and emails him a link that
   * signs him in and ties the two together.
   * @throws With words for him when the email isn't on the Slack roster or
   *     the link couldn't be sent
   */
  async sendLink(email: string): Promise<void> {
    const phone = this.auth.phoneNumber;
    email = email.toLowerCase().trim();
    if (!phone) throw new Error('Sign in with your phone number first.');

    const paxName = await this.paxPhones.requestLink(email);
    const url = `${window.location.origin}/sign-in?${PHONE_LINK_PARAM}=phone` +
        `&e=${encodeURIComponent(email)}`;
    await this.auth.sendSignInLink(email, url);
    try {
      localStorage.setItem(PENDING_LINK_KEY, JSON.stringify({phone, email}));
    } catch (e) {
      // no storage: he'll be asked to confirm the number instead
    }
    this.state$.next({kind: 'link-sent', phone, email, paxName});
  }

  /** He opened the link elsewhere and says the number shown is his. */
  async confirmLink(phone: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.link(phone);
    } catch (e) {
      this.state$.next({kind: 'link-failed', message: linkError(e)});
    } finally {
      this.running = false;
    }
  }

  /** The number shown isn't his: drop it, and he's signed in without one. */
  async declineLink(): Promise<void> {
    try {
      await this.paxPhones.declineLink();
    } catch (e) {
      // it expires on its own within the hour
    }
    await this.run();
  }

  /**
   * The app was opened by the emailed link. Sign in as the owner of that
   * email, then put the waiting number on his account.
   */
  private async finishLink(link: string): Promise<void> {
    this.running = true;
    this.state$.next({kind: 'loading-profile'});
    // The address is in the link for when it's opened on another device.
    // It's no secret: roster emails are public.
    const email = (this.auth.getStoredEmail() ||
                   new URLSearchParams(window.location.search).get('e') || '')
                      .toLowerCase();
    try {
      await this.auth.signInWithEmailLink(email, link);
    } catch (e) {
      this.state$.next({
        kind: 'link-failed',
        message: 'That link has expired or was already used. Sign in with ' +
            'your phone number and we\'ll send a fresh one.',
      });
      this.running = false;
      return;
    }
    try {
      // the link is spent: don't leave it in the address bar
      await this.router.navigateByUrl('/sign-in', {replaceUrl: true});
      const pending = readPendingLink();
      await this.link(pending?.email === email ? pending.phone : undefined);
    } catch (e) {
      this.state$.next({kind: 'link-failed', message: linkError(e)});
    } finally {
      this.running = false;
    }
  }

  /**
   * Put the waiting number on the signed-in account.
   * @param phone The number, when this browser knows which it is
   */
  private async link(phone?: string): Promise<void> {
    const result = await this.paxPhones.completeLink(phone);
    if (result.confirm) {
      this.state$.next({
        kind: 'confirm-link',
        phone: result.confirm,
        paxName: result.name ?? '',
      });
      return;
    }
    if (!result.linked) {
      // nothing was waiting: an ordinary sign-in
      await this.run();
      return;
    }
    try {
      localStorage.removeItem(PENDING_LINK_KEY);
    } catch (e) {
      // nothing to clear
    }
    // pick up the number now on the account
    await this.auth.refreshUser();
    const email: string = this.auth.currentUser?.email ?? '';
    let pax: Pax|undefined;
    let region: REGION|undefined;
    try {
      pax = await this.paxService.getPaxByEmail(email);
      if (pax) {
        this.currentPax.choose(pax);
        region = await this.currentPax.getRegion(pax.name);
      }
    } catch (e) {
      // roster unreachable: he is linked all the same
    }
    this.state$.next({
      kind: 'linked',
      phone: result.phone ?? '',
      email,
      paxName: pax?.name ?? result.name ?? '',
      region: region ? REGION_LABELS[region] : undefined,
    });
  }

  /**
   * The app was closed while a number was still being linked, leaving a
   * session with a phone and no email. Pick up where that left off.
   */
  private async resume(): Promise<void> {
    const user = await firstValueFrom(this.auth.authState$);
    if (!user || user.email || !user.phoneNumber || this.running) return;
    // invited without an email: nothing is pending, this is his account
    if (this.auth.member) return;
    this.running = true;
    try {
      await this.run(true);
    } finally {
      this.running = false;
    }
  }

  private async run(quiet = false, landOn?: string): Promise<boolean> {
    if (!this.auth.currentUser) return false;

    if (!quiet) this.state$.next({kind: 'loading-profile'});
    // A man invited without a roster email is known by his account's claim
    const member =
        this.auth.currentUser.email ? undefined : await this.auth.loadMember();
    if (!this.auth.currentUser.email && !member) {
      const linked = await this.waitForLink(quiet);
      if (!linked) return false;
      if (!quiet) this.state$.next({kind: 'loading-profile'});
    }

    let pax: Pax|undefined;
    let region: REGION|undefined;
    try {
      pax = member ?
          await this.currentPax.memberPax(member) :
          await this.paxService.getPaxByEmail(this.auth.currentUser.email);
      if (pax && !quiet) {
        const known = Object.values(REGION).find(r => r === member?.region);
        region = known ?? await this.currentPax.getRegion(pax.name);
      }
    } catch (e) {
      // roster unreachable: he is signed in all the same
    }
    if (pax) {
      this.currentPax.choose(pax);
      if (!quiet) {
        this.state$.next({
          kind: 'welcome',
          pax,
          region: region ? REGION_LABELS[region] : undefined,
        });
        await new Promise(resolve => setTimeout(resolve, WELCOME_MS));
        // Signing in to join a challenge shouldn't walk him away from it
        if (!this.router.url.startsWith('/challenges')) {
          await this.router.navigateByUrl(
              landOn ?? `/pax/${encodeURIComponent(pax.name)}`,
              {replaceUrl: true});
        }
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
    if (quiet) {
      await this.auth.discardAccount();
      this.state$.next({kind: 'idle'});
      return false;
    }
    // The session stays while the page is up: it is the proof the number is
    // his, should he go on to tie it to his Slack email. Leaving the page
    // throws the empty account away (leaveUnlinked), and so does the next
    // start of the app (resume).
    this.state$.next({kind: 'unlinked', phone});
    return false;
  }
}

/** The server's own words when it gave any. */
function linkError(error: unknown): string {
  const e = error as {code?: string, message?: string};
  if (!e?.message || e.code === 'functions/internal' ||
      e.message === 'internal') {
    return 'You\'re signed in, but we couldn\'t link your number. Check ' +
        'your connection and try again.';
  }
  return e.message;
}

function readPendingLink(): {phone: string, email: string}|undefined {
  try {
    const pending = JSON.parse(localStorage.getItem(PENDING_LINK_KEY) ?? '');
    return typeof pending?.phone === 'string' &&
            typeof pending?.email === 'string' ?
        pending :
        undefined;
  } catch (e) {
    return undefined;
  }
}
