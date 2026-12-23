import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {AngularFireFunctions} from '@angular/fire/compat/functions';
import firebase from 'firebase/compat/app';
import {firstValueFrom, Observable} from 'rxjs';
import {map} from 'rxjs/operators';

import {AuthService} from './auth.service';

export const PAX_PHONES_COLLECTION = 'paxPhones';
export const PAX_PHONE_HINTS_COLLECTION = 'paxPhoneHints';

/**
 * What anyone may know about a PAX's number: that he has one to sign in
 * with, and how it ends. Kept by the `linkPaxPhone` Cloud Function.
 */
export interface PaxPhoneHint {
  /** The last two digits, to jog his memory of which number it is. */
  last2: string;
}

/**
 * Where a number stands. An admin's write starts out `pending`; the
 * `linkPaxPhone` Cloud Function then puts the number on the PAX's account
 * and answers `linked`, or `error` with the reason.
 */
export type PaxPhoneStatus = 'pending'|'linked'|'error';

/**
 * The phone number a PAX signs in with, at `paxPhones/{his roster email}`.
 * Only admins can read the collection; a PAX can read his own.
 */
export interface PaxPhone {
  /** Doc id: the PAX's roster email, lowercased. */
  email: string;
  /** E.164, e.g. "+12085550123". */
  phone: string;
  paxName: string;
  status: PaxPhoneStatus;
  /** Why linking failed, when `status` is `error`. */
  error?: string;
  /** An admin attached it, or the PAX added it himself. */
  source: 'admin'|'self';
}

/** What became of a number waiting to be tied to an email. */
export interface PhoneLinkResult {
  linked: boolean;
  /** The number now on his account, when `linked`. */
  phone?: string;
  /** A number waiting that he has to say is his before it is linked. */
  confirm?: string;
  /** His name on the roster. */
  name?: string;
}

export const PHONE_LINK_TOKENS_COLLECTION = 'phoneLinkTokens';

/** The link a man was sent in Slack, once its token has checked out. */
export interface OwnLink {
  /** The token's doc id: its SHA-256. */
  hash: string;
  /** Who it was sent to. */
  paxName: string;
}

/** What the `claimPhoneToken` function wrote back, once it has. */
export interface OwnLinkClaim {
  /** `spent`: the link had nothing left to do. Not an error. */
  status?: 'linked'|'spent'|'error';
  /** The number went onto an account he already had: sign in once more. */
  moved?: boolean;
  error?: string;
}

async function sha256(text: string): Promise<string> {
  const digest =
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('');
}

/** Doc ids are emails the way Firebase Auth stores them. */
export function paxPhoneId(email: string): string {
  return email.toLowerCase().trim();
}

/**
 * Ties phone numbers to PAX. There are two everyday ways a number gets onto
 * an account, and both end with one Firebase account holding the PAX's email
 * and his phone:
 *
 * - An admin writes the doc here (Firestore rules let nobody else), and the
 *   `linkPaxPhone` function attaches the number to the account for that
 *   email, creating it if he has never signed in.
 * - A signed-in PAX proves a number with a text code, which links it right
 *   in the browser; {@link recordOwn} then notes it here so admins see it.
 *
 * A third way is the PAX who isn't in yet but is in Slack: he proves a
 * number, then his Slack email, and the two are tied together for him. See
 * {@link requestLink} and {@link completeLink}.
 */
@Injectable({providedIn: 'root'})
export class PaxPhonesService {
  constructor(
      private readonly firestore: AngularFirestore,
      private readonly functions: AngularFireFunctions,
      private readonly auth: AuthService,
  ) {}

  /**
   * A PAX who is in Slack lets himself in: the phone that just signed in
   * asks to be tied to his Slack email. The number then waits (an hour)
   * for him to open the sign-in link sent to that address.
   * @returns His name on the roster
   * @throws With the server's words when the email isn't on the roster
   */
  async requestLink(email: string): Promise<string> {
    const result = await firstValueFrom(
        this.functions.httpsCallable<{email: string}, {name: string}>(
            'requestPhoneLink')({email}));
    return result.name;
  }

  /**
   * Called once the emailed link has signed him in: put the waiting number
   * on his account. Pass the number being linked; without it (the link was
   * opened on a device that never saw the number) the answer carries the
   * number in `confirm` for him to say yes or no to.
   */
  async completeLink(phone?: string): Promise<PhoneLinkResult> {
    return await firstValueFrom(
        this.functions.httpsCallable<{phone?: string}, PhoneLinkResult>(
            'completePhoneLink')({phone}));
  }

  /**
   * Whose link this is, read straight from Firestore by the token on it.
   * @returns The man it was sent to, or undefined when the link is spent,
   *     expired or not one of ours
   */
  async ownLink(token: string): Promise<OwnLink|undefined> {
    const hash = await sha256(token);
    const snap = await firstValueFrom(
        this.firestore.doc(`${PHONE_LINK_TOKENS_COLLECTION}/${hash}`).get());
    const data = snap.data() as Record<string, any>| undefined;
    if (!snap.exists || !data || data['usedAt']) return undefined;
    if (Date.now() > (data['expiresAt']?.toMillis?.() ?? 0)) return undefined;
    return {hash, paxName: String(data['paxName'] ?? '')};
  }

  /**
   * Note that a man's link was opened, so a send can be seen landing.
   * Best effort: it never holds anything up or shows an error.
   */
  async markOwnLinkOpened(token: string): Promise<void> {
    try {
      const hash = await sha256(token);
      await this.firestore
          .collection(`${PHONE_LINK_TOKENS_COLLECTION}/${hash}/opens`)
          .add({at: firebase.firestore.FieldValue.serverTimestamp()});
    } catch (e) {
      // counting only
    }
  }

  /**
   * The phone that just signed in asks for this link's man to be given its
   * number. Nothing waits on it: the `claimPhoneToken` function links the
   * number in its own time and {@link watchOwnLinkClaim} hears how it went.
   */
  async claimOwnLink(link: OwnLink): Promise<void> {
    const uid = this.auth.currentUser?.uid;
    if (!uid) throw new Error('Sign in with your phone number first.');
    await this.firestore
        .doc(`${PHONE_LINK_TOKENS_COLLECTION}/${link.hash}/claims/${uid}`)
        .set({at: firebase.firestore.FieldValue.serverTimestamp()});
  }

  /** How the claim this session made is going, live. */
  watchOwnLinkClaim(link: OwnLink): Observable<OwnLinkClaim> {
    const uid = this.auth.currentUser?.uid;
    return this.firestore
        .doc<OwnLinkClaim>(
            `${PHONE_LINK_TOKENS_COLLECTION}/${link.hash}/claims/${uid}`)
        .valueChanges()
        .pipe(map(claim => claim ?? {}));
  }

  /** It isn't his number: drop the request waiting under his email. */
  async declineLink(): Promise<void> {
    await firstValueFrom(
        this.functions.httpsCallable<{decline: boolean}, PhoneLinkResult>(
            'completePhoneLink')({decline: true}));
  }

  /**
   * Whether this PAX can sign in with a text code. Readable signed out, so
   * the sign-in screen can lead with it. Resolves undefined when he has no
   * number, or when we couldn't find out.
   */
  async getHint(email: string): Promise<PaxPhoneHint|undefined> {
    try {
      const snap = await firstValueFrom(
          this.firestore
              .doc(`${PAX_PHONE_HINTS_COLLECTION}/${paxPhoneId(email)}`)
              .get());
      const last2 = (snap.data() as {last2?: unknown} | undefined)?.last2;
      return snap.exists && typeof last2 === 'string' ? {last2} : undefined;
    } catch (e) {
      return undefined;
    }
  }

  /** Every attached number, live. Admins only. */
  watchAll(): Observable<PaxPhone[]> {
    return this.firestore.collection(PAX_PHONES_COLLECTION)
        .snapshotChanges()
        .pipe(map(actions => actions.map(a => toPaxPhone(a.payload.doc))));
  }

  /** Admin: attach a number to a PAX, replacing any he already had. */
  async attach(email: string, paxName: string, phoneE164: string):
      Promise<void> {
    const id = paxPhoneId(email);
    await this.firestore.doc(`${PAX_PHONES_COLLECTION}/${id}`).set({
      phone: phoneE164,
      paxName,
      status: 'pending',
      source: 'admin',
      setByUid: this.auth.currentUser?.uid ?? null,
      setAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }

  /** Admin: take a PAX's number away. He can still sign in with email. */
  async remove(email: string): Promise<void> {
    await this.firestore.doc(`${PAX_PHONES_COLLECTION}/${paxPhoneId(email)}`)
        .delete();
  }

  /**
   * Note the number the signed-in PAX just proved and linked himself. The
   * rules only accept the number on his own token, under his own email.
   */
  async recordOwn(paxName: string): Promise<void> {
    const user = this.auth.currentUser;
    if (!user?.email || !user.phoneNumber) return;
    const id = paxPhoneId(user.email);
    await this.firestore.doc(`${PAX_PHONES_COLLECTION}/${id}`).set({
      phone: user.phoneNumber,
      paxName,
      status: 'linked',
      source: 'self',
      setByUid: user.uid,
      setAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }

  /**
   * The doc an admin wrote for the phone number that just signed in, if any.
   * This is how a phone-only session finds out whether linking is on its
   * way or the number simply isn't tied to anybody.
   */
  async findForSignedInPhone(): Promise<PaxPhone|undefined> {
    const phone = this.auth.phoneNumber;
    if (!phone) return undefined;
    const snap = await firstValueFrom(
        this.firestore
            .collection(
                PAX_PHONES_COLLECTION,
                ref => ref.where('phone', '==', phone).limit(1))
            .get());
    return snap.docs.length ? toPaxPhone(snap.docs[0]) : undefined;
  }
}

function toPaxPhone(doc: {id: string, data(): unknown}): PaxPhone {
  const data = (doc.data() ?? {}) as Record<string, unknown>;
  const status = data['status'];
  return {
    email: doc.id,
    phone: typeof data['phone'] === 'string' ? data['phone'] : '',
    paxName: typeof data['paxName'] === 'string' ? data['paxName'] : '',
    status: status === 'linked' || status === 'error' ? status : 'pending',
    error: typeof data['error'] === 'string' ? data['error'] : undefined,
    source: data['source'] === 'self' ? 'self' : 'admin',
  };
}
