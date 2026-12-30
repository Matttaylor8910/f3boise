import {Component} from '@angular/core';
import {combineLatest} from 'rxjs';
import {map} from 'rxjs/operators';

import {AnalyticsService} from './services/analytics.service';
import {HttpService} from './services/http.service';
import {AppUpdateService} from './services/app-update.service';
import {ManifestService} from './services/manifest.service';
import {disablePageZoom} from './util/page-zoom';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['app.component.scss'],
})
export class AppComponent {
  readonly showUpdateBanner$ = this.appUpdate.showBanner$;

  /** The stats server stopped answering, so pages can't load their data. */
  readonly serverDown$ =
      combineLatest([this.http.down$, this.http.savedCopyFrom$])
          .pipe(map(([down, savedAt]) => down || !!savedAt));

  /** When the saved copy being shown was taken, if one is on screen. */
  readonly savedCopyFrom$ = this.http.savedCopyFrom$;

  constructor(
      private readonly appUpdate: AppUpdateService,
      private readonly http: HttpService,
      manifest: ManifestService,
      analytics: AnalyticsService,
  ) {
    appUpdate.start();
    manifest.start();
    analytics.start();
    disablePageZoom();
  }

  reload() {
    window.location.reload();
  }
}
