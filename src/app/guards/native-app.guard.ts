import {Injectable} from '@angular/core';
import {ActivatedRouteSnapshot, CanActivate, Router, UrlTree} from '@angular/router';
import {Capacitor} from '@capacitor/core';

/** The website's pages that pitch F3 to a man who hasn't posted yet. */
export const MARKETING_ROUTES = ['/', '/fng', '/workouts'];

/**
 * The installed app is for the PAX, so the website's marketing pages aren't
 * part of it: opening the app, or anything that leads to one of them, lands
 * on the dashboard (or tomorrow's beatdowns, for the workouts pitch). On
 * the web this lets every route through.
 */
@Injectable({providedIn: 'root'})
export class NativeAppGuard implements CanActivate {
  constructor(private readonly router: Router) {}

  canActivate(route: ActivatedRouteSnapshot): boolean|UrlTree {
    if (!Capacitor.isNativePlatform()) return true;
    return this.router.parseUrl(
        route.routeConfig?.path === 'workouts' ? '/tomorrow' : '/stats');
  }
}
