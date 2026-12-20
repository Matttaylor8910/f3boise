import {HTTP_INTERCEPTORS, HttpClientModule} from '@angular/common/http';
import {NgModule} from '@angular/core';
import {ScreenTrackingService, UserTrackingService} from '@angular/fire/analytics';
import {AngularFireModule} from '@angular/fire/compat';
import {AngularFireAnalyticsModule} from '@angular/fire/compat/analytics';
import {AngularFireAuthModule} from '@angular/fire/compat/auth';
import {AngularFirestoreModule, USE_EMULATOR as USE_FIRESTORE_EMULATOR} from '@angular/fire/compat/firestore';
import {AngularFireFunctionsModule} from '@angular/fire/compat/functions';
import {BrowserModule} from '@angular/platform-browser';
import {RouteReuseStrategy} from '@angular/router';
import {ServiceWorkerModule} from '@angular/service-worker';
import {AnimationController, IonicModule, IonicRouteStrategy} from '@ionic/angular';
import {environment} from 'src/environments/environment';

import {NativeHttpInterceptor} from './services/native-http.interceptor';

import {AppRoutingModule} from './app-routing.module';
import {AppComponent} from './app.component';
import {ComponentsModule} from './components/components.module';

/**
 * Local development only: run `localStorage.setItem('firestoreEmulator',
 * '1')` in the console to read and write the Firestore emulator
 * (localhost:8080) instead of production. Ignored anywhere but localhost.
 */
function firestoreEmulator(): [string, number]|undefined {
  try {
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    return local && localStorage.getItem('firestoreEmulator') ?
        ['localhost', 8080] :
        undefined;
  } catch {
    return undefined;
  }
}

@NgModule({
  declarations: [AppComponent],
  imports: [
    BrowserModule,
    IonicModule.forRoot({
      mode: 'md',
      navAnimation: _ => new AnimationController().create(),
    }),
    AppRoutingModule,
    HttpClientModule,
    AngularFireModule.initializeApp(environment.firebase),
    AngularFireAnalyticsModule,
    AngularFireAuthModule,
    AngularFirestoreModule,
    AngularFireFunctionsModule,
    ComponentsModule,
    // Register right away rather than waiting for Angular to report "stable":
    // Firestore's live listeners keep it from ever settling, so the default
    // strategy would wait the full 30s and a short first visit never got the
    // app shell cached for the next launch.
    ServiceWorkerModule.register('ngsw-worker.js', {
      enabled: environment.production,
      registrationStrategy: 'registerImmediately',
    }),
  ],
  providers: [
    ScreenTrackingService,
    UserTrackingService,
    {provide: RouteReuseStrategy, useClass: IonicRouteStrategy},
    {provide: USE_FIRESTORE_EMULATOR, useFactory: firestoreEmulator},
    {provide: HTTP_INTERCEPTORS, useClass: NativeHttpInterceptor, multi: true},
  ],
  bootstrap: [AppComponent],
})
export class AppModule {
}
