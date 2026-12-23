import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import firebase from 'firebase/compat/app';
import {Observable, of} from 'rxjs';
import {catchError, map, shareReplay} from 'rxjs/operators';

const DOC = 'siteSettings/breakdown';

/**
 * Whether this year's Beatdown Breakdown is out to every man. An admin
 * turns it on from the Admin page, and it takes effect at once, with no
 * deploy: the switch is the `live` field of `siteSettings/breakdown`.
 *
 * Until it is on, only men with the `breakdown` feature flag can open this
 * year's. firestore.rules lets anyone read the switch and only an admin
 * change it.
 */
@Injectable({providedIn: 'root'})
export class BreakdownLiveService {
  /** Off until Firestore says otherwise, and off if it can't be read. */
  readonly live$: Observable<boolean> =
      this.firestore.doc<{live?: boolean}>(DOC).valueChanges().pipe(
          map(doc => doc?.live === true),
          catchError(() => of(false)),
          shareReplay({bufferSize: 1, refCount: true}),
      );

  constructor(private readonly firestore: AngularFirestore) {}

  /** Admins only (the rules refuse anyone else). */
  async set(live: boolean, by: string): Promise<void> {
    await this.firestore.doc(DOC).set({
      live,
      by,
      at: firebase.firestore.FieldValue.serverTimestamp(),
    });
  }
}
