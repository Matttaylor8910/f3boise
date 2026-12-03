import {Component} from '@angular/core';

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
  readonly serverDown$ = this.http.down$;

  constructor(
      private readonly appUpdate: AppUpdateService,
      private readonly http: HttpService,
      manifest: ManifestService,
  ) {
    appUpdate.start();
    manifest.start();
    disablePageZoom();
  }

  reload() {
    window.location.reload();
  }
}
