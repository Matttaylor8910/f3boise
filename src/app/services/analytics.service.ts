import {Injectable, NgZone} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {AngularFireFunctions} from '@angular/fire/compat/functions';
import {ActivatedRouteSnapshot, NavigationEnd, Route, Router} from '@angular/router';
import firebase from 'firebase/compat/app';
import {firstValueFrom} from 'rxjs';
import {filter} from 'rxjs/operators';
import {environment} from 'src/environments/environment';

import {ANALYTICS_BATCHES, ANALYTICS_VERSION, AnalyticsBatch, AnalyticsDevice, AnalyticsEvent, AnalyticsSignals, AppMode, DeviceType} from './analytics.types';
import {AuthService} from './auth.service';
import {CurrentPaxService} from './current-pax.service';

/** Where the device's random id is kept. */
const VISITOR_KEY = 'analyticsVisitor';
/** The visit in progress: its id and when it was last heard from. */
const SESSION_KEY = 'analyticsSession';
/** When this device last said hello, and whether it had been touched. */
const HELLO_KEY = 'analyticsHello';
/** Hello waits this long, so a man who taps at once says it only once. */
const HELLO_AFTER_MS = 4000;
/** What only a hand does: a script can scroll a page without one. */
const TOUCHES = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'mousemove'];
/** A gap this long ends a visit; the next page starts a new one. */
const SESSION_GAP_MS = 30 * 60 * 1000;
/** Events are sent this soon after a page opens, so a short visit counts. */
const FLUSH_SOON_MS = 2500;
/** And at least this often while events are waiting. */
const FLUSH_EVERY_MS = 15000;
/** Sent at once when this many are waiting; the rules allow 60 a batch. */
const FLUSH_AT = 25;
/** Raw batches are only needed until they are added up; kept 90 days. */
const KEEP_DAYS = 90;
const LABEL_MAX = 48;
/** While he's using the app, say so this often, for the live view. */
const PING_EVERY_MS = 60 * 1000;
/** A screen left open and untouched this long stops saying so. */
const IDLE_AFTER_MS = 10 * 60 * 1000;

/** What counts as "something he clicked". */
const CLICKABLE = [
  '[data-track]',
  'button',
  'a',
  'ion-button',
  'ion-fab-button',
  'ion-tab-button',
  'ion-segment-button',
  'ion-item[button]',
  '[role="button"]',
  '[role="tab"]',
  '.btn',
].join(',');

/**
 * The app's own usage analytics: which pages get opened and what gets
 * clicked, by whom and on what. Events wait a few seconds and go to
 * Firestore together; a Cloud Function adds them up by day and by device,
 * and the Usage tab of the admin page reads those sums.
 *
 * Nothing typed into a form is ever read: a click is recorded by the label
 * of the button, never by a field's value.
 *
 * Off outside production. On localhost,
 * `localStorage.setItem('analyticsDebug', '1')` prints each batch to the
 * console instead of sending it.
 */
@Injectable({providedIn: 'root'})
export class AnalyticsService {
  private started = false;
  private readonly mode: 'send'|'log'|'off' = analyticsMode();
  private readonly vid = visitorId();
  private queue: AnalyticsEvent[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  /** When the waiting events are due to be sent. */
  private flushDue = 0;
  /** The route on screen, as configured: what a click is filed under. */
  private page = '/';
  /** The address on screen, "/pax/stickshift". */
  private path = '/';
  /** When he last touched, typed or scrolled. */
  private lastInput = Date.now();
  private uid?: string;
  private name?: string;
  private src?: 'auth'|'chosen';
  /** The top-level routes, as segment lists, for naming where a link goes. */
  private patterns: string[][] = [];
  private helloTimer?: ReturnType<typeof setTimeout>;

  constructor(
      private readonly router: Router,
      private readonly zone: NgZone,
      private readonly firestore: AngularFirestore,
      private readonly functions: AngularFireFunctions,
      private readonly authService: AuthService,
      private readonly currentPaxService: CurrentPaxService,
  ) {}

  /** Begin recording. Called once, from the app's root component. */
  start() {
    if (this.started || this.mode === 'off') return;
    this.started = true;
    this.patterns = routePatterns(this.router.config);

    this.authService.authState$.subscribe(user => this.uid = user?.uid);
    this.currentPaxService.current$.subscribe(current => {
      this.name = current?.pax.name;
      this.src = current?.source;
    });

    this.router.events
        .pipe(filter(
            (event): event is NavigationEnd => event instanceof NavigationEnd))
        .subscribe(event => {
          this.page = configuredPath(this.router.routerState.snapshot.root);
          this.path = event.urlAfterRedirects.split('?')[0].slice(0, 120);
          this.lastInput = Date.now();
          this.record({t: Date.now(), k: 'view', p: this.page, u: this.path});
          this.flushSoon(FLUSH_SOON_MS);
        });

    // none of this should ever make Angular re-check the page
    this.zone.runOutsideAngular(() => {
      document.addEventListener(
          'click', event => this.onClick(event), {capture: true, passive: true});
      // a phone rarely tells a page it is closing, only that it was hidden
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush();
      });
      window.addEventListener('pagehide', () => this.flush());

      // still here: a heartbeat while the app is on screen and in use
      const touched = () => this.lastInput = Date.now();
      for (const type of ['pointerdown', 'keydown', 'scroll', 'touchstart']) {
        document.addEventListener(type, touched, {capture: true, passive: true});
      }
      setInterval(() => {
        const inUse = document.visibilityState === 'visible' &&
            Date.now() - this.lastInput < IDLE_AFTER_MS;
        if (!inUse) return;
        this.record({t: Date.now(), k: 'ping', p: this.page, u: this.path});
        this.flush();
      }, PING_EVERY_MS);

      this.startHello();
    });
  }

  /**
   * Say hello to the server once a visit, and again the first time a hand
   * is on the device. Batches go to Firestore, which tells nobody where
   * they came from; this call is how the Usage tab knows where a device is
   * and whether a man or a program is at it.
   */
  private startHello() {
    const said = lastHello();
    const fresh = !!said && Date.now() - said.at < SESSION_GAP_MS;
    if (fresh && said!.touched) return;
    if (!fresh) {
      this.helloTimer = setTimeout(() => this.hello(false), HELLO_AFTER_MS);
    }
    const onTouch = (event: Event) => {
      if (!event.isTrusted) return;
      for (const type of TOUCHES) {
        document.removeEventListener(type, onTouch, {capture: true});
      }
      if (this.helloTimer) clearTimeout(this.helloTimer);
      // a moment for sign-in to settle, so the server knows who is calling
      this.helloTimer = setTimeout(() => this.hello(true), 1500);
    };
    for (const type of TOUCHES) {
      document.addEventListener(type, onTouch, {capture: true, passive: true});
    }
  }

  private hello(touched: boolean) {
    this.helloTimer = undefined;
    const call = {vid: this.vid, sig: describeSignals(), touched};
    try {
      localStorage.setItem(
          HELLO_KEY, JSON.stringify({at: Date.now(), touched}));
    } catch {
      // without storage it is said again next time, which does no harm
    }
    if (this.mode === 'log') {
      console.log('[analytics] hello', call);
      return;
    }
    firstValueFrom(this.functions.httpsCallable('analyticsHello')(call))
        .catch(() => undefined);
  }

  /**
   * Record something that isn't a click on a button or a link, by name:
   * `track('Shared a milestone')`.
   */
  track(label: string) {
    if (!this.started) return;
    this.record({t: Date.now(), k: 'click', p: this.page, l: clean(label)});
    this.flushSoon(FLUSH_EVERY_MS);
  }

  private onClick(event: Event) {
    const target = event.target as Element | null;
    const el = target?.closest?.(CLICKABLE);
    if (!el || el.closest('[data-track-ignore]')) return;
    const label = this.labelOf(el);
    if (!label) return;
    this.record({t: Date.now(), k: 'click', p: this.page, l: label});
    this.flushSoon(FLUSH_EVERY_MS);
  }

  /**
   * What to call the thing that was clicked. A link to one PAX or one
   * backblast is named for where it goes ("Link: /pax/:name"), so a
   * thousand names add up under one heading.
   */
  private labelOf(el: Element): string {
    const given = el.getAttribute('data-track');
    if (given) return clean(given);

    const href = el.closest('a')?.getAttribute('href');
    if (href && href.startsWith('/')) {
      const pattern = this.patternOf(href);
      if (pattern.includes(':')) return `Link: ${pattern}`;
    }

    const text = el.getAttribute('aria-label') || el.getAttribute('title') ||
        (el as HTMLElement).innerText || '';
    // the first line is the label; anything under it is detail
    const label = clean(text.trim().split('\n')[0]);
    if (label) return label;

    // an icon with no words: fall back to the icon's name
    const icon = el.querySelector('ion-icon')?.getAttribute('name');
    return icon ? `Icon: ${icon}` : '';
  }

  /** The configured route an address belongs to: "/pax/:name". */
  private patternOf(href: string): string {
    const segments = href.split(/[?#]/)[0].split('/').filter(s => !!s);
    const match = this.patterns.find(
        pattern => pattern.length === segments.length &&
            pattern.every(
                (part, i) => part.startsWith(':') || part === segments[i]));
    return '/' + (match ?? segments).join('/');
  }

  private record(event: AnalyticsEvent) {
    this.queue.push(event);
    if (this.queue.length >= FLUSH_AT) this.flush();
  }

  /** Send what's waiting within this long, if nothing sends it sooner. */
  private flushSoon(ms: number) {
    const due = Date.now() + ms;
    // a click waits a while for company, but a page view right after it
    // shouldn't have to wait as long
    if (this.timer && this.flushDue <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.flushDue = due;
    this.zone.runOutsideAngular(() => {
      this.timer = setTimeout(() => this.flush(), ms);
    });
  }

  private flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.queue.length === 0) return;
    const events = this.queue;
    this.queue = [];

    const session = currentSession(events[events.length - 1].t);
    const batch: AnalyticsBatch = {
      v: ANALYTICS_VERSION,
      vid: this.vid,
      sid: session.id,
      first: session.first,
      dev: describeDevice(),
      ev: events,
    };
    if (this.uid) batch.uid = this.uid;
    if (this.name) {
      batch.name = this.name.slice(0, 60);
      batch.src = this.src;
    }

    if (this.mode === 'log') {
      console.log('[analytics]', batch);
      return;
    }
    const expires = new Date(Date.now() + KEEP_DAYS * 24 * 60 * 60 * 1000);
    this.zone.runOutsideAngular(() => {
      this.firestore.collection(ANALYTICS_BATCHES)
          .add({
            ...batch,
            at: firebase.firestore.FieldValue.serverTimestamp(),
            exp: firebase.firestore.Timestamp.fromDate(expires),
          })
          // analytics never gets to break the app, or to nag about itself
          .catch(() => undefined);
    });
  }
}

/** Sending in production, printing on request on localhost, else nothing. */
function analyticsMode(): 'send'|'log'|'off' {
  try {
    // the store apps serve themselves from "localhost" too
    const native = !!(window as unknown as {
      Capacitor?: {isNativePlatform?: () => boolean}
    }).Capacitor?.isNativePlatform?.();
    const local = !native &&
        ['localhost', '127.0.0.1'].includes(location.hostname);
    if (local) return localStorage.getItem('analyticsDebug') ? 'log' : 'off';
    return environment.production ? 'send' : 'off';
  } catch {
    return 'off';
  }
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

/** This device's id: made once and kept, or made fresh without storage. */
function visitorId(): string {
  try {
    const saved = localStorage.getItem(VISITOR_KEY);
    if (saved) return saved;
    const id = randomId();
    localStorage.setItem(VISITOR_KEY, id);
    return id;
  } catch {
    return randomId();
  }
}

/** The visit this moment belongs to, starting a new one after a long gap. */
function currentSession(now: number): {id: string, first: boolean} {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as
        {id: string, last: number} |
        null;
    const going = !!saved && now - saved.last < SESSION_GAP_MS;
    const id = going ? saved!.id : randomId();
    localStorage.setItem(SESSION_KEY, JSON.stringify({id, last: now}));
    return {id, first: !going};
  } catch {
    return {id: randomId(), first: false};
  }
}

/** When hello was last said from this device, if it has been. */
function lastHello(): {at: number, touched: boolean}|null {
  try {
    const saved = JSON.parse(localStorage.getItem(HELLO_KEY) ?? 'null');
    return saved && typeof saved.at === 'number' ? saved : null;
  } catch {
    return null;
  }
}

/** One line, no runs of spaces, short enough to tally. */
function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
}

/** Every top-level route that isn't a redirect, as its segments. */
function routePatterns(config: Route[]): string[][] {
  return config
      .filter(route => !!route.path && route.path !== '**' && !route.redirectTo)
      .map(route => route.path!.split('/'));
}

/** The route on screen as it is configured: "/pax/:name", never the name. */
function configuredPath(root: ActivatedRouteSnapshot): string {
  const parts: string[] = [];
  for (let route: ActivatedRouteSnapshot|null = root; route;
       route = route.firstChild) {
    const path = route.routeConfig?.path;
    if (path) parts.push(path);
  }
  return '/' + parts.join('/');
}

function describeDevice(): AnalyticsDevice {
  const ua = navigator.userAgent;
  const touch = (navigator.maxTouchPoints ?? 0) > 1;
  // an iPad asks for desktop sites by calling itself a Mac
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && touch);
  const iphone = /iPhone|iPod/.test(ua);
  const android = /Android/.test(ua);

  const os = ipad || iphone ? 'iOS' :
      android ? 'Android' :
      /CrOS/.test(ua) ? 'ChromeOS' :
      /Windows/.test(ua) ? 'Windows' :
      /Macintosh|Mac OS X/.test(ua) ? 'macOS' :
      /Linux/.test(ua) ? 'Linux' :
                         'Other';

  const browser = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' :
      /SamsungBrowser/.test(ua) ? 'Samsung Internet' :
      /Firefox|FxiOS/.test(ua) ? 'Firefox' :
      /OPR\/|Opera/.test(ua) ? 'Opera' :
      /Chrome|CriOS/.test(ua) ? 'Chrome' :
      /Safari/.test(ua) ? 'Safari' :
                          'Other';

  const type: DeviceType = ipad || (android && !/Mobile/.test(ua)) ? 'tablet' :
      iphone || android ? 'phone' :
                          'desktop';

  const width = window.innerWidth;
  const screen = width < 400 ? 'Under 400' :
      width < 600 ? '400-599' :
      width < 900 ? '600-899' :
      width < 1280 ? '900-1279' :
                     '1280+';

  return {
    type,
    os,
    browser,
    screen,
    size: `${width}x${window.innerHeight}`,
    app: appMode(),
    theme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ?
        'dark' :
        'light',
  };
}

/** The store app, the site added to a home screen, or a browser tab. */
function appMode(): AppMode {
  const platform = (window as unknown as {
    Capacitor?: {getPlatform?: () => string}
  }).Capacitor?.getPlatform?.();
  if (platform === 'ios') return 'ios-app';
  if (platform === 'android') return 'android-app';
  const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      (navigator as unknown as {standalone?: boolean}).standalone === true;
  return standalone ? 'installed' : 'browser';
}

/** What the browser gives away about who, or what, is running it. */
function describeSignals(): AnalyticsSignals {
  const nav = navigator;
  let tz = '';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    // an old browser; the server makes nothing of a missing zone
  }
  let ref = '';
  try {
    ref = document.referrer ? new URL(document.referrer).hostname : '';
  } catch {
    // not an address
  }
  return {
    ua: nav.userAgent.slice(0, 300),
    wd: nav.webdriver === true,
    langs: (nav.languages ?? []).slice(0, 4).join(',').slice(0, 60),
    tz: tz.slice(0, 40),
    cores: nav.hardwareConcurrency ?? 0,
    plugins: nav.plugins?.length ?? 0,
    gl: graphics(),
    screen: `${window.screen?.width ?? 0}x${window.screen?.height ?? 0}`,
    outer: `${window.outerWidth}x${window.outerHeight}`,
    ref: ref.slice(0, 80),
    app: appMode(),
  };
}

/** What draws the graphics: a server with no card says "SwiftShader". */
function graphics(): string {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return 'none';
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) :
                        gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  } catch {
    return '';
  }
}
