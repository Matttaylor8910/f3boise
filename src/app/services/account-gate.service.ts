import {Injectable} from '@angular/core';
import {NavigationEnd, Router} from '@angular/router';
import {BehaviorSubject, firstValueFrom} from 'rxjs';
import {filter, take, timeout} from 'rxjs/operators';
import {Pax} from 'types';

import {REGION, REGION_LABELS} from '../../../constants';

import {AuthService} from './auth.service';
import {CurrentPaxService} from './current-pax.service';
import {OwnLink, PaxPhonesService} from './pax-phones.service';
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
/** How long the number has to land on his account, from his own link. */
const OWN_LINK_TIMEOUT_MS = 60_000;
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
/**
 * The query parameter carrying a man's own token, on the link he was sent
 * in Slack: `/2026?k=...`. Good once, for putting the number he signs in
 * with on his account.
 */
const OWN_LINK_PARAM = 'k';
/** sessionStorage: that token, held while he types his number and code. */
const OWN_LINK_KEY = 'ownLinkToken';
/** localStorage: the number and email of the link this browser asked for. */
const PENDING_LINK_KEY = 'pendingPhoneLink';
/** On the emailed link: the page he was on his way to when he asked. */
const AFTER_LINK_PARAM = 'n';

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
  /** Where the emailed link should leave him once he is in. */
  private afterLink?: string;
  /** Whose link the app was opened with, looked up once. */
  private ownLinkLookup?: Promise<OwnLink|undefined>;

  constructor(
      private readonly auth: AuthService,
      private readonly paxService: PaxService,
      private readonly paxPhones: PaxPhonesService,
      private readonly currentPax: CurrentPaxService,
      private readonly router: Router,
  ) {
    this.holdOwnLink();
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

  /**
   * Who the link this visit came by was sent to, when it is still good:
   * the sign-in form can greet him before he has typed a thing. Read
   * straight from Firestore, so it is there at once.
   */
  ownLink(): Promise<OwnLink|undefined> {
    const token = readOwnLink();
    if (!token) return Promise.resolve(undefined);
    this.ownLinkLookup ??= this.paxPhones.ownLink(token).catch(() => undefined);
    return this.ownLinkLookup;
  }

  /**
   * His phone number just checked out and he came by his own link: ask for
   * the number to go on his account, and don't wait for it. The page that
   * calls this carries on with the name it answers; the session becomes
   * his account a moment later, behind him.
   * @returns His F3 name, or undefined when there is no good link and the
   *     ordinary {@link afterPhoneSignIn} should run
   */
  async claimOwnLink(): Promise<string|undefined> {
    const user = this.auth.currentUser;
    if (!user || user.email || this.auth.member || this.running) {
      return undefined;
    }
    const link = await this.ownLink();
    if (!link) return undefined;
    try {
      await this.paxPhones.claimOwnLink(link);
    } catch (e) {
      return undefined;
    }
    this.running = true;
    void this.settleOwnLink(link, true).finally(() => this.running = false);
    return link.paxName;
  }

  /**
   * The page a man was headed for when he asked for his emailed link, to
   * take him to now that it has let him in. Answers once.
   */
  takeAfterLink(): string|undefined {
    const after = this.afterLink;
    this.afterLink = undefined;
    return after;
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
    // Where he was headed (his Breakdown, say), so the link takes him back
    // there and not just to the front of the app
    const here = this.router.url.startsWith('/sign-in') ?
        this.router.parseUrl(this.router.url).queryParams['next'] :
        this.router.url;
    const url = `${window.location.origin}/sign-in?${PHONE_LINK_PARAM}=phone` +
        `&e=${encodeURIComponent(email)}` +
        (typeof here === 'string' && here ?
             `&${AFTER_LINK_PARAM}=${encodeURIComponent(here)}` :
             '');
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
    const after =
        new URLSearchParams(window.location.search).get(AFTER_LINK_PARAM);
    // Only ever a page of this app
    if (after && /^\/(?!\/)/.test(after)) this.afterLink = after;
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
    // Already somebody: his link has nothing left to do
    if (this.auth.currentUser.email || member) dropOwnLink();
    if (!this.auth.currentUser.email && !member) {
      const linked =
          await this.useOwnLink(quiet) ?? await this.waitForLink(quiet);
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
   * Take the token off the address the app was opened with and keep it for
   * the sign-in that follows. A man who is already in has no use for it.
   */
  private holdOwnLink(): void {
    const token =
        new URLSearchParams(window.location.search).get(OWN_LINK_PARAM);
    if (!token) return;
    void this.paxPhones.markOwnLinkOpened(token);
    try {
      sessionStorage.setItem(OWN_LINK_KEY, token);
    } catch (e) {
      // no storage: he signs in the ordinary way
    }
    // Out of the address bar, and out of anything he shares or bookmarks
    this.router.events
        .pipe(filter(event => event instanceof NavigationEnd), take(1))
        .subscribe(() => {
          const tree = this.router.parseUrl(this.router.url);
          if (!(OWN_LINK_PARAM in tree.queryParams)) return;
          delete tree.queryParams[OWN_LINK_PARAM];
          // The link also asked the service worker to step aside, so an
          // old cached copy of the app never opens it. That is done now.
          delete tree.queryParams['ngsw-bypass'];
          void this.router.navigateByUrl(tree, {replaceUrl: true});
        });
    void firstValueFrom(this.auth.authState$).then(user => {
      if (this.auth.isIn(user)) dropOwnLink();
    });
  }

  /**
   * The number that just signed in is nobody's yet. If he came by his own
   * link, it says whose it is: claim it and wait for the number to land.
   * This is the sign-in page's way; a page with something to show him in
   * the meantime uses {@link claimOwnLink} and doesn't wait.
   * @returns True when this session is now his account; false when what
   *     happened is on screen and there is nothing more to do; undefined
   *     when he has no good link, so the ordinary checks go on
   */
  private async useOwnLink(quiet: boolean): Promise<boolean|undefined> {
    const link = await this.ownLink();
    if (!link) return undefined;
    if (!quiet) this.state$.next({kind: 'setting-up', paxName: link.paxName});
    try {
      await this.paxPhones.claimOwnLink(link);
    } catch (e) {
      return undefined;
    }
    return this.settleOwnLink(link, false);
  }

  /**
   * Hear how the claim went and bring the session up to date.
   * @param behind He is already looking at something else: say nothing
   *     unless it failed
   * @returns Whether this session is now his account; undefined when the
   *     link turned out to be spent and the ordinary checks should go on
   */
  private async settleOwnLink(link: OwnLink, behind: boolean):
      Promise<boolean|undefined> {
    let claim: {status?: string, moved?: boolean, error?: string} = {};
    try {
      claim = await firstValueFrom(this.paxPhones.watchOwnLinkClaim(link).pipe(
          filter(c => !!c.status), timeout(OWN_LINK_TIMEOUT_MS)));
    } catch (e) {
      // Reading it was refused or it never came. The first means this
      // stand-in account is gone, which is what `moved` looks like.
      claim = await this.auth.refreshUser() ?
          {status: 'error', error: ''} :
          {status: 'linked', moved: true};
    }
    dropOwnLink();
    this.ownLinkLookup = undefined;

    if (claim.status === 'linked') {
      const stillHere = await this.auth.refreshUser();
      if (claim.moved || !stillHere) {
        // He already had an account; the number went onto it and this
        // stand-in was deleted. A fresh code signs him in to the real one.
        await this.auth.signOut();
        if (!behind) {
          this.state$.next({kind: 'relogin', paxName: link.paxName});
        }
        return false;
      }
      // Behind him: make the app know him, without a "welcome" in his way
      if (behind) await this.run(true);
      return true;
    }
    if (claim.status === 'spent') {
      // The link had nothing left to give. That is never an error to him:
      // go on as if he had signed in without one.
      if (!behind) return undefined;
      await this.run();
      return false;
    }
    // The stand-in account is nobody's: don't leave him signed in to it
    if (!this.auth.currentUser?.email) await this.auth.discardAccount();
    this.state$.next({
      kind: 'link-failed',
      message: claim.error ||
          'We couldn\'t link your number just now. Check your connection ' +
              'and try again.',
    });
    return false;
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

function readOwnLink(): string|null {
  try {
    return sessionStorage.getItem(OWN_LINK_KEY);
  } catch (e) {
    return null;
  }
}

function dropOwnLink(): void {
  try {
    sessionStorage.removeItem(OWN_LINK_KEY);
  } catch (e) {
    // nothing to clear
  }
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
