import {Injectable} from '@angular/core';
import {ActivatedRouteSnapshot, CanActivate, Router, UrlTree} from '@angular/router';

import {AudienceService} from '../services/audience.service';
import {FeatureFlag, FeatureFlagService} from '../services/feature-flag.service';

/**
 * Keeps a page that's behind a feature flag (route data `flag`) to the men
 * it is switched on for. Anyone else goes to his usual first page, as if the
 * address didn't exist.
 */
@Injectable({providedIn: 'root'})
export class FeatureFlagGuard implements CanActivate {
  constructor(
      private readonly router: Router,
      private readonly flags: FeatureFlagService,
      private readonly audience: AudienceService,
  ) {}

  async canActivate(route: ActivatedRouteSnapshot): Promise<boolean|UrlTree> {
    const flag = route.data['flag'] as FeatureFlag;
    if (await this.flags.has(flag)) return true;
    return this.router.parseUrl(await this.audience.home());
  }
}
