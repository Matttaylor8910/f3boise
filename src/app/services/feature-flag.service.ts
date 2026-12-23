import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {firstValueFrom, Observable, of} from 'rxjs';
import {catchError, map, shareReplay, switchMap, take} from 'rxjs/operators';

import {AuthService} from './auth.service';

/** Features that are built but only switched on for the men named. */
export type FeatureFlag = 'messaging'|'hc'|'breakdown';

/**
 * A feature is on for a man when Firestore has
 * `featureFlags/<flag>/members/<his uid>`. Those documents are written by
 * hand (scripts/feature-flag.js), never from the app, and the same check
 * guards the feature's data in firestore.rules: hiding the screens is a
 * courtesy, the rules are the lock.
 */
@Injectable({providedIn: 'root'})
export class FeatureFlagService {
  private readonly streams = new Map<FeatureFlag, Observable<boolean>>();

  constructor(
      private readonly authService: AuthService,
      private readonly firestore: AngularFirestore,
  ) {}

  /** Whether the feature is on for whoever is signed in, as that changes. */
  has$(flag: FeatureFlag): Observable<boolean> {
    let stream = this.streams.get(flag);
    if (!stream) {
      stream = this.authService.authState$.pipe(
          switchMap(user => {
            if (!user || !this.authService.isIn(user)) return of(false);
            return this.firestore.doc(`featureFlags/${flag}/members/${user.uid}`)
                .get()
                .pipe(map(doc => doc.exists), catchError(() => of(false)));
          }),
          shareReplay({bufferSize: 1, refCount: false}),
      );
      this.streams.set(flag, stream);
    }
    return stream;
  }

  has(flag: FeatureFlag): Promise<boolean> {
    return firstValueFrom(this.has$(flag).pipe(take(1)));
  }
}
