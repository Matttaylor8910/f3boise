import {Location} from '@angular/common';
import {AfterViewInit, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, ViewEncapsulation} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import {Subscription} from 'rxjs';
import {PhoneVerifyComponent} from 'src/app/components/phone-verify/phone-verify.component';
import {AccountGateService} from 'src/app/services/account-gate.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {breakdownOpen} from 'src/app/util/beatdown-breakdown';

import {biggerPhoto, BreakdownData} from './data/breakdown-data';
import {BreakdownDataService} from './data/breakdown-data.service';
import {SceneDef, SCENES} from './scenes/scenes';

/**
 * - early: this year's isn't out yet
 * - gate: the title, and either the phone sign-in or "let's roll"
 * - story: the scenes
 * - empty: he's known, but has no posts this year
 */
type State = 'early'|'gate'|'story'|'empty';

/** Who the Breakdown is for, once that's known. */
interface Who {
  name: string;
  displayName: string;
  photoUrl: string|null;
}

/** A swipe has to travel this far sideways to count. */
const SWIPE_PX = 48;

/**
 * A man's year in the gloom, told as a story he taps through: /2026 and
 * every year after. (Earlier years are the original, pages/beatdown-breakdown.)
 *
 * It opens on a title and the phone sign-in, the same one as everywhere
 * else in the app. Once he's known his year is worked out by
 * {@link BreakdownDataService} and each scene under scenes/ shows a part of
 * it. This page is only the frame: who he is, which scene is up, and moving
 * between them.
 *
 * `?pax=<name>` shows that man's instead, with no sign-in: every number in
 * here is already public on his page. `?scene=<id>` opens straight at a
 * scene. `?preview=1` opens this year's before it is rolled out.
 *
 * Styles are not encapsulated: the `.bb-*` classes in the stylesheet are
 * the look the scenes share.
 */
@Component({
  selector: 'app-breakdown',
  templateUrl: './breakdown.page.html',
  styleUrls: ['./breakdown.page.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class BreakdownPage implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('stage', {static: true})
  private readonly stage!: ElementRef<HTMLElement>;
  @ViewChild(PhoneVerifyComponent) private readonly phone?: PhoneVerifyComponent;

  readonly year: number;
  state: State = 'gate';

  /** Named in the address: no sign-in, and it isn't "yours". */
  readonly override: string|null;
  /** We know whether he's signed in (it takes a moment to find out). */
  resolved = false;
  who: Who|null = null;
  data: BreakdownData|null = null;
  loading = false;
  failed = false;
  /** He tapped "let's roll" before his year was ready: go when it is. */
  rolling = false;

  scenes: SceneDef[] = [];
  index = 0;
  /** The scene up has asked that a tap not move on yet. */
  held = false;
  /** He has moved on at least once, so he knows how. */
  moved = false;

  private readonly startAt: string|null;
  private readonly subscriptions = new Subscription();
  private resizeObserver?: ResizeObserver;
  private touchStart?: {x: number, y: number};
  /** A swipe just moved the story: the click that follows it shouldn't. */
  private swiped = false;
  private loadToken = 0;

  constructor(
      private readonly route: ActivatedRoute,
      private readonly router: Router,
      private readonly location: Location,
      private readonly currentPax: CurrentPaxService,
      private readonly paxService: PaxService,
      private readonly gate: AccountGateService,
      private readonly util: UtilService,
      private readonly breakdown: BreakdownDataService,
  ) {
    const query = this.route.snapshot.queryParamMap;
    this.year = Number(this.route.snapshot.params['year']);
    this.override = query.get('pax');
    this.startAt = query.get('scene');
    if (!breakdownOpen(this.year, query.has('preview') || !!this.override)) {
      this.state = 'early';
    }
  }

  get scene(): SceneDef|undefined {
    return this.scenes[this.index];
  }

  get isLast(): boolean {
    return this.index >= this.scenes.length - 1;
  }

  /** When this year's opens, for the man who is early. */
  get opens(): string {
    return this.year > new Date().getFullYear() ?
        `December 20th, ${this.year}` :
        'late December';
  }

  ngOnInit(): void {
    if (this.state === 'early') return;
    if (this.override) {
      void this.identifyByName(this.override);
      return;
    }
    // Only a man who has signed in: one who just picked his name on this
    // device is asked to sign in like anyone else
    this.subscriptions.add(this.currentPax.current$.subscribe(current => {
      this.resolved = true;
      if (current?.source !== 'auth') {
        this.who = null;
        return;
      }
      if (this.who?.name === current.pax.name.toLowerCase()) return;
      this.identify(current.pax.name, current.pax.img_url);
    }));
  }

  ngAfterViewInit(): void {
    // The stage is a fixed portrait box, so scenes size themselves from it
    // and not from the window: --bb-u and --bb-v are 1% of its width and
    // height, in pixels.
    const el = this.stage.nativeElement;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      el.style.setProperty('--bb-u', `${rect.width / 100}px`);
      el.style.setProperty('--bb-v', `${rect.height / 100}px`);
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(measure);
      this.resizeObserver.observe(el);
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.resizeObserver?.disconnect();
    this.loadToken++;
  }

  /** The phone number checked out: find out whose it is. */
  async onVerified(): Promise<void> {
    const linked = await this.gate.afterPhoneSignIn(this.router.url);
    // Nobody's number: the gate is explaining. Leave the form ready for
    // another go underneath it.
    if (!linked) this.phone?.edit();
  }

  roll(): void {
    if (!this.who) return;
    if (!this.data) {
      this.rolling = true;
      if (this.failed) this.load();
      return;
    }
    this.begin();
  }

  retry(): void {
    this.rolling = true;
    this.load();
  }

  next(): void {
    if (this.state !== 'story' || this.isLast) return;
    this.go(this.index + 1);
  }

  back(): void {
    if (this.state !== 'story' || this.index === 0) return;
    this.go(this.index - 1);
  }

  /** Leave: back to where he came from, or to the stats. */
  async close(): Promise<void> {
    const cameFromApp = (window.history.state?.navigationId ?? 1) > 1;
    if (cameFromApp) {
      this.location.back();
    } else {
      await this.router.navigateByUrl('/stats', {replaceUrl: true});
    }
  }

  onTap(event: MouseEvent): void {
    if (this.state !== 'story') return;
    if (this.swiped) {
      this.swiped = false;
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest(
            'button, a, input, select, textarea, label, [data-bb-hold]')) {
      return;
    }
    const rect = this.stage.nativeElement.getBoundingClientRect();
    const across = (event.clientX - rect.left) / rect.width;
    if (across < 0.28) {
      this.back();
    } else if (!this.held) {
      this.next();
    }
  }

  onTouchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    this.touchStart = {x: touch.clientX, y: touch.clientY};
    this.swiped = false;
  }

  onTouchEnd(event: TouchEvent): void {
    const start = this.touchStart;
    this.touchStart = undefined;
    if (!start || this.state !== 'story') return;
    const target = event.target as HTMLElement;
    if (target.closest('[data-bb-hold]')) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    this.swiped = true;
    if (dx < 0) {
      if (!this.held) this.next();
    } else {
      this.back();
    }
  }

  @HostListener('document:keydown', ['$event'])
  onKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      void this.close();
      return;
    }
    if (this.state !== 'story') return;
    const target = event.target as HTMLElement|null;
    if (target?.closest('input, textarea, select')) return;
    if (event.key === 'ArrowRight' || event.key === ' ') {
      // a focused button takes the space bar for itself
      if (event.key === ' ' && target?.closest('button, a')) return;
      event.preventDefault();
      if (!this.held) this.next();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.back();
    }
  }

  trackScene(_index: number, scene: SceneDef): string {
    return scene.id;
  }

  private async identifyByName(name: string): Promise<void> {
    let photo: string|undefined;
    let found = name;
    try {
      const pax = await this.paxService.getPax(name);
      if (pax) {
        found = pax.name;
        photo = pax.img_url;
      }
    } catch (e) {
      // roster unreachable: the load below will say so
    }
    this.resolved = true;
    this.identify(found, photo);
  }

  private identify(name: string, photoUrl?: string): void {
    this.who = {
      name: name.toLowerCase(),
      displayName: this.util.normalizeName(name),
      photoUrl: biggerPhoto(photoUrl),
    };
    this.load();
  }

  private load(): void {
    if (!this.who) return;
    const token = ++this.loadToken;
    this.loading = true;
    this.failed = false;
    this.data = null;
    this.breakdown.load(this.who.name, this.year)
        .then(data => {
          if (token !== this.loadToken) return;
          this.data = data;
          this.loading = false;
          this.scenes = SCENES.filter(
              scene => !scene.available || scene.available(data));
          // straight in when the address names a scene, or he already asked
          if (this.rolling || this.startAt) this.begin();
        })
        .catch(error => {
          if (token !== this.loadToken) return;
          console.error('Could not work out the Breakdown', error);
          this.loading = false;
          this.failed = true;
          this.rolling = false;
        });
  }

  private begin(): void {
    if (!this.data) return;
    this.rolling = false;
    if (this.data.totals.posts === 0) {
      this.state = 'empty';
      return;
    }
    const at = this.scenes.findIndex(scene => scene.id === this.startAt);
    this.index = Math.max(at, 0);
    this.held = false;
    this.state = 'story';
  }

  private go(index: number): void {
    this.index = index;
    this.held = false;
    this.moved = true;
  }
}
