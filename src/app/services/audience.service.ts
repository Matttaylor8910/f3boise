import {Injectable} from '@angular/core';
import {firstValueFrom} from 'rxjs';

import {isInstalledApp} from '../util/installed-app';

import {AuthService} from './auth.service';

/** Set once a man has been past the welcome screen as a guest. */
const WELCOMED_KEY = 'f3.welcomed';
/** The name a man picked for himself, kept by CurrentPaxService. */
const CHOSEN_PAX_KEY = 'chosenPaxName';
/** Firebase answers from the device, so this only guards a stuck start. */
const AUTH_WAIT_MS = 4000;

/**
 * Who the app is being opened by, for deciding where it opens:
 *
 * - a PAX (signed in and tied to his profile, or one who picked his name)
 *   gets his own Today page;
 * - anyone else is a guest: the welcome screen the first time, and after
 *   that the workout finder.
 */
@Injectable({providedIn: 'root'})
export class AudienceService {
  constructor(private readonly auth: AuthService) {}

  /** A PAX we know, as against a guest. Never waits on the roster. */
  async isKnown(): Promise<boolean> {
    if (read(CHOSEN_PAX_KEY)) return true;
    try {
      const user = await Promise.race([
        firstValueFrom(this.auth.authState$),
        new Promise<null>(done => setTimeout(() => done(null), AUTH_WAIT_MS)),
      ]);
      if (!user) return false;
      await this.auth.loadMember();
      return this.auth.isIn(user);
    } catch (e) {
      return false;
    }
  }

  /** Where the installed app opens for whoever this is. */
  async home(): Promise<string> {
    if (await this.isKnown()) return '/stats';
    return this.welcomed ? '/find' : '/welcome';
  }

  /** He has seen the welcome screen and chose to look around. */
  markWelcomed(): void {
    try {
      localStorage.setItem(WELCOMED_KEY, '1');
    } catch (e) {
      // no storage: he sees the welcome screen again next time
    }
  }

  get welcomed(): boolean {
    return !!read(WELCOMED_KEY);
  }

  /** The App Store build or a home-screen pin, not a browser tab. */
  get installed(): boolean {
    return isInstalledApp();
  }
}

function read(key: string): string|null {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}
