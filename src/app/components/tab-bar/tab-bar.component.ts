import {Component, HostBinding, OnDestroy, OnInit} from '@angular/core';
import {NavigationEnd, Router} from '@angular/router';
import {filter, Subscription} from 'rxjs';
import {CHROMELESS_PAGES} from 'src/app/config/static-pages';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {SidebarService} from 'src/app/services/sidebar.service';
import {isInstalledApp} from 'src/app/util/installed-app';

interface Tab {
  label: string;
  icon: string;
  activeIcon: string;
  route: string;
  /** URL prefixes that count as "inside" this tab. */
  matches: string[];
  isActive: boolean;
}

/** /ao/bleach or /ao/bleach/details: the AO's own page, not its stats. */
export function isAoHome(path: string): boolean {
  const match = /^\/ao\/([^/]+)(\/details)?$/.exec(path);
  return !!match && match[1] !== 'all';
}

/** A PAX's own page: what's on today, for him. */
const TODAY_TAB: Tab = {
  label: 'Today',
  icon: 'sunny-outline',
  activeIcon: 'sunny',
  route: '/stats',
  matches: ['/stats'],
  isActive: false,
};

/**
 * What a guest in the installed app gets in its place: his Today page isn't
 * his until he signs in, and finding a workout is what he came for.
 */
const FIND_TAB: Tab = {
  label: 'Find',
  icon: 'navigate-outline',
  activeIcon: 'navigate',
  route: '/find',
  matches: ['/find'],
  isActive: false,
};

/** The way in, for a guest who already posts. */
const SIGN_IN_TAB: Tab = {
  label: 'Sign in',
  icon: 'person-circle-outline',
  activeIcon: 'person-circle',
  route: '/sign-in',
  matches: ['/sign-in'],
  isActive: false,
};

/**
 * Bottom tab bar shown on phones in place of digging through the side menu.
 * The fifth tab opens the side menu for everything else (backblasts,
 * challenges, the explore pages).
 */
@Component({
  selector: 'app-tab-bar',
  templateUrl: './tab-bar.component.html',
  styleUrls: ['./tab-bar.component.scss'],
})
export class TabBarComponent implements OnInit, OnDestroy {
  visible = false;

  /** What a PAX gets. */
  private readonly paxTabs: Tab[] = [
    TODAY_TAB,
    {
      label: 'Workouts',
      icon: 'location-outline',
      activeIcon: 'location',
      route: '/tomorrow',
      matches: ['/tomorrow', '/q-line-up', '/map', '/find'],
      isActive: false,
    },
    {
      label: 'Events',
      icon: 'calendar-outline',
      activeIcon: 'calendar',
      route: '/calendar',
      matches: ['/calendar'],
      isActive: false,
    },
    {
      label: 'Stats',
      icon: 'stats-chart-outline',
      activeIcon: 'stats-chart',
      route: '/aos',
      matches: ['/aos', '/ao/', '/region/', '/dd/', '/pax/', '/summary'],
      isActive: false,
    },
  ];

  /**
   * What a guest in the installed app gets: finding a workout, what's on,
   * and the way in. The Q line up and the stats mean nothing to a man who
   * hasn't posted yet (they are still under More).
   */
  private readonly guestTabs: Tab[] = [
    FIND_TAB,
    this.paxTabs.find(tab => tab.route === '/calendar')!,
    SIGN_IN_TAB,
  ];

  tabs: Tab[] = this.paxTabs;
  private known = true;

  /** The side menu is open (the More tab opened it, or the toolbar did). */
  menuOpen = false;
  /** On a page none of the tabs cover, so it's somewhere under More. */
  private elsewhere = false;

  /**
   * iPhone Duo puts the status bar in a vertical rail down one side and
   * reports it as that side's safe-area inset. When the inset is wide enough
   * for a control the tabs move into it as a floating column under the
   * clock, and the page keeps the full height. Recognised by geometry, not a
   * device check: a wide inset on one side only (a phone in landscape has
   * both). `?rail=<px>` forces one, for looking at it on a plain screen.
   */
  @HostBinding('class.in-rail') inRail = false;
  railSide: 'left'|'right' = 'right';
  railWidth = 0;
  private railProbe?: HTMLElement;
  private readonly forcedRail =
      Number(new URLSearchParams(location.search).get('rail')) || 0;

  private routerSubscription?: Subscription;
  private menuSubscription?: Subscription;
  private paxSubscription?: Subscription;
  private resizeListener?: () => void;

  constructor(
      private readonly router: Router,
      private readonly sidebarService: SidebarService,
      private readonly currentPaxService: CurrentPaxService,
  ) {}

  private pickTabs() {
    const tabs = this.known ? this.paxTabs : this.guestTabs;
    if (this.tabs === tabs) return;
    this.tabs = tabs;
    this.update();
  }

  ngOnInit() {
    if (isInstalledApp()) {
      this.paxSubscription = this.currentPaxService.pax$.subscribe(pax => {
        this.known = !!pax;
        this.pickTabs();
      });
    }
    this.routerSubscription =
        this.router.events.pipe(filter(event => event instanceof NavigationEnd))
            .subscribe(() => this.update());
    this.menuSubscription =
        this.sidebarService.isOpen$.subscribe(open => this.menuOpen = open);
    this.resizeListener = () => this.update();
    window.addEventListener('resize', this.resizeListener);
    window.visualViewport?.addEventListener('resize', this.resizeListener);

    // CSS env() can't be read from script, so the insets come off a probe.
    this.railProbe = document.createElement('div');
    this.railProbe.setAttribute('aria-hidden', 'true');
    this.railProbe.style.cssText =
        'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
        'padding-right:env(safe-area-inset-right);padding-left:env(safe-area-inset-left)';
    document.body.appendChild(this.railProbe);
    if (this.forcedRail) {
      const root = document.documentElement.style;
      root.setProperty('--safe-area-inset-right', `${this.forcedRail}px`);
      root.setProperty('--ion-safe-area-right', `${this.forcedRail}px`);
    }
    this.update();
    // the inset can land a beat after the geometry does (a fold, a rotation)
    for (const ms of [250, 1000, 2500]) {
      setTimeout(() => this.update(), ms);
    }
  }

  ngOnDestroy() {
    this.routerSubscription?.unsubscribe();
    this.menuSubscription?.unsubscribe();
    this.paxSubscription?.unsubscribe();
    if (this.resizeListener) {
      window.removeEventListener('resize', this.resizeListener);
      window.visualViewport?.removeEventListener('resize', this.resizeListener);
    }
    this.railProbe?.remove();
    document.documentElement.classList.remove('rail-right', 'rail-left');
    document.documentElement.style.removeProperty('--rail-width');
  }

  go(tab: Tab, event?: Event) {
    event?.preventDefault();
    this.sidebarService.close();
    this.router.navigateByUrl(tab.route);
  }

  /** More lights up for the pages it leads to, and while the menu is open. */
  get moreActive(): boolean {
    return this.menuOpen || this.elsewhere;
  }

  openMenu() {
    this.sidebarService.toggle();
  }

  private measureRail() {
    if (!this.railProbe) return;
    const style = getComputedStyle(this.railProbe);
    const right = this.forcedRail || parseFloat(style.paddingRight) || 0;
    const left = this.forcedRail ? 0 : parseFloat(style.paddingLeft) || 0;
    const onRight = right >= 44 && left < 20;
    const onLeft = !onRight && left >= 44 && right < 20;
    this.railSide = onLeft ? 'left' : 'right';
    this.railWidth = onLeft ? left : right;
    this.inRail = this.visible && (onRight || onLeft);

    // The page stands clear of the rail whether or not the tabs are in it
    // (the clock is there either way); global.scss does the insetting.
    const root = document.documentElement;
    root.classList.toggle('rail-right', onRight);
    root.classList.toggle('rail-left', onLeft);
    if (onRight || onLeft) {
      root.style.setProperty('--rail-width', `${this.railWidth}px`);
    } else {
      root.style.removeProperty('--rail-width');
    }
  }

  private update() {
    const url = this.router.url.split('?')[0];
    const isYearRoute = /^\/(\d{4})$/.test(url);
    const isMobile = window.innerWidth < 1024;
    this.visible = isMobile && !CHROMELESS_PAGES.includes(url) && !isYearRoute;

    this.measureRail();

    const lower = url.toLowerCase();
    // the first tab that covers the page wins, so Find lights up alone
    // when it is there and Workouts covers it when it isn't
    let found = false;
    // an AO's own page is where a man posts, so it sits under Workouts; its
    // numbers (/ao/x/stats, /ao/x/kotter) sit under Stats
    const aoHome = isAoHome(lower);
    for (const tab of this.tabs) {
      if (aoHome && tab.route === '/tomorrow') {
        tab.isActive = !found;
        found = true;
        continue;
      }
      tab.isActive = !found && !aoHome && tab.matches.some(prefix => {
        const dir = prefix.endsWith('/') ? prefix : prefix + '/';
        return lower === prefix || lower.startsWith(dir);
      });
      found = found || tab.isActive;
    }
    this.elsewhere = !this.tabs.some(tab => tab.isActive);
  }
}
