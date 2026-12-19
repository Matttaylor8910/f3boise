import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {AngularFireFunctions} from '@angular/fire/compat/functions';
import {firstValueFrom, Observable} from 'rxjs';
import {map} from 'rxjs/operators';

import {REGION} from '../../../constants';

export const APP_PAX_COLLECTION = 'appPax';

/**
 * A man who is in the app, or has been named in it, without being on the
 * Slack roster: an FNG, mostly. Kept by the `invitePax` Cloud Function and
 * readable by anyone who is in, so a name typed once turns up for the next
 * person who types it. Never holds his phone number.
 */
export interface AppPax {
  id: string;
  /** His F3 name, as first typed. */
  name: string;
  region?: REGION;
  /** Someone has given his number, so he can sign in. */
  hasPhone: boolean;
  /** How that number ends. */
  last2?: string;
  /** Who first named him in the app. */
  addedByName?: string;
}

export interface InviteRequest {
  /** His F3 name. Ignored for a man on the roster. */
  name?: string;
  /** E.164. Only a man who isn't on the roster can go without one. */
  phone?: string;
  /** Set when he was picked from the roster. */
  email?: string;
  /** Home region, for a man who isn't on the roster. */
  region?: REGION;
}

export interface InviteResult {
  name: string;
  kind: 'roster'|'app';
  /** False when he was only noted, with no number to sign in with yet. */
  invited: boolean;
}

/**
 * A name reduced to what makes it the same name: "Mr. Feeny", "mr-feeny"
 * and "MrFeeny" are one man. Matches the Cloud Function's.
 */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Bringing men into the app. It is invite only: someone who is in gives a
 * man's F3 name and phone number, and the next time that number signs in it
 * lands on his account. The Cloud Function does the work and decides who
 * may do what; this just asks.
 */
@Injectable({providedIn: 'root'})
export class PaxInviteService {
  constructor(
      private readonly firestore: AngularFirestore,
      private readonly functions: AngularFireFunctions,
  ) {}

  /** Everyone named in the app who isn't on the roster, live. */
  watchAppPax(): Observable<AppPax[]> {
    return this.firestore.collection(APP_PAX_COLLECTION)
        .snapshotChanges()
        .pipe(map(actions => actions.map(a => {
          const data = (a.payload.doc.data() ?? {}) as Record<string, unknown>;
          const region = Object.values(REGION).find(r => r === data['region']);
          return {
            id: a.payload.doc.id,
            name: typeof data['name'] === 'string' ? data['name'] : '',
            region,
            hasPhone: data['hasPhone'] === true,
            last2: typeof data['last2'] === 'string' ? data['last2'] :
                                                       undefined,
            addedByName: typeof data['addedByName'] === 'string' ?
                data['addedByName'] :
                undefined,
          };
        })));
  }

  /**
   * Add a man, with his number if it's known. Rejects with the server's own
   * words when it can't be done, e.g. "That number already belongs to
   * another PAX."
   */
  async invite(request: InviteRequest): Promise<InviteResult> {
    return await firstValueFrom(
        this.functions.httpsCallable<InviteRequest, InviteResult>('invitePax')(
            request));
  }
}
