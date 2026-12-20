import {Injectable} from '@angular/core';
import {ActivatedRouteSnapshot, CanActivate, Router, UrlTree} from '@angular/router';

import {AudienceService} from '../services/audience.service';

/** The website's pages that pitch F3 to a man who hasn't posted yet. */
export const MARKETING_ROUTES = ['/', '/fng', '/workouts'];

/**
 * Decides where the installed app (the App Store build, or the site pinned
 * to a home screen) opens, and keeps the website's marketing pages out of
 * it:
 *
 * - a PAX lands on his Today page;
 * - a guest lands on the welcome screen the first time, and on the workout
 *   finder after that. His Today page isn't his until he is signed in.
 *
 * In a browser tab the website is unchanged: every route goes through,
 * except that a PAX has no use for the welcome screen.
 */
@Injectable({providedIn: 'root'})
export class InstalledAppGuard implements CanActivate {
  constructor(
      private readonly router: Router,
      private readonly audience: AudienceService,
  ) {}

  async canActivate(route: ActivatedRouteSnapshot): Promise<boolean|UrlTree> {
    const path = route.routeConfig?.path ?? '';
    if (path === 'welcome') {
      return await this.audience.isKnown() ? this.router.parseUrl('/stats') :
                                             true;
    }
    if (!this.audience.installed) return true;

    const home = await this.audience.home();
    // his own page, once he is known
    if (path === 'stats' && home === '/stats') return true;
    // the workouts pitch has an in-app counterpart
    if (path === 'workouts') {
      return this.router.parseUrl(home === '/stats' ? '/tomorrow' : '/find');
    }
    return this.router.parseUrl(home);
  }
}
