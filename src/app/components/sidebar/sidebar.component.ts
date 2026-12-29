import {FeatureFlagService} from 'src/app/services/feature-flag.service';
import {MARKETING_ROUTES} from 'src/app/guards/installed-app.guard';
import {isInstalledApp} from 'src/app/util/installed-app';
import {Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {NavigationEnd, NavigationExtras, Router} from '@angular/router';
import {ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {filter, Subscription} from 'rxjs';
import {AuthService} from 'src/app/services/auth.service';
import {ChallengesService} from 'src/app/services/challenges.service';
import {CurrentPaxService, MyAo} from 'src/app/services/current-pax.service';
import {PaxService} from 'src/app/services/pax.service';
import {phoneLinkHref} from 'src/app/services/account-gate.service';
import {SidebarService} from 'src/app/services/sidebar.service';

import {isAoHome} from '../tab-bar/tab-bar.component';
import {UtilService} from 'src/app/services/util.service';
import {Challenge, Pax} from 'types';

import {CANYON_AOS, CITY_OF_TREES_AOS, HIGH_DESERT_AOS, REGION_AGNOSTIC_AOS, SETTLERS_AOS} from '../../../../constants';

interface NavigationItem {
  label: string;
  route: string;
  icon: string;
  /** The filled icon, shown while the item is the current page. */
  activeIcon?: string;
  /** URL prefixes that count as "inside" this item. */
  matches: string[];
  isActive: boolean;
}

interface NavGroup {
  key: string;
  title: string;
  items: NavigationItem[];
  collapsed: boolean;
}

interface SearchEntry {
  name: string;
  normalizedName: string;
  kind: 'PAX'|'AO';
  route: string;
}

/** A match, with the name cut around the part that was typed. */
interface SearchResult {
  entry: SearchEntry;
  pre: string;
  hit: string;
  post: string;
  /** Starts a new kind (AOs, then PAX), so it gets a heading. */
  first: boolean;
}

@Component({
  selector: 'app-sidebar',
  templateUrl: './sidebar.component.html',
  styleUrls: ['./sidebar.component.scss'],
})
export class SidebarComponent implements OnInit, OnDestroy {
  isOpen = false;
  isMobile = false;
  shouldHide = false;
  private subscription?: Subscription;
  private routerSubscription?: Subscription;
  private flagSubscription?: Subscription;
  private resizeListener?: () => void;

  // Routes that should hide sidebar (public static pages and special views)
  private staticPages = ['/', '/fng', '/workouts', '/sign-in'];

  /**
   * The things people check on daily or weekly, in the order they ask:
   * what's going on, where do I post, what's coming up, how are we doing.
   */
  mainItems: NavigationItem[] = [
    {
      label: 'Today',
      route: '/stats',
      icon: 'sunny-outline',
      activeIcon: 'sunny',
      matches: ['/stats'],
      isActive: false,
    },
    {
      label: 'Workouts',
      route: '/tomorrow',
      icon: 'location-outline',
      activeIcon: 'location',
      matches: ['/tomorrow', '/q-line-up', '/map', '/find'],
      isActive: false,
    },
    {
      label: 'Events',
      route: '/calendar',
      icon: 'calendar-outline',
      activeIcon: 'calendar',
      matches: ['/calendar'],
      isActive: false,
    },
    {
      label: 'Stats',
      route: '/aos',
      icon: 'stats-chart-outline',
      activeIcon: 'stats-chart',
      matches: ['/aos', '/ao/', '/region/', '/dd/', '/pax/'],
      isActive: false,
    },
    {
      label: 'Backblasts',
      route: '/backblasts',
      icon: 'document-text-outline',
      activeIcon: 'document-text',
      matches: ['/backblasts'],
      isActive: false,
    },
    {
      label: 'Challenges',
      route: '/challenges',
      icon: 'trophy-outline',
      activeIcon: 'trophy',
      matches: ['/challenges'],
      isActive: false,
    },
    {
      label: 'Tools',
      route: '/tools',
      icon: 'stopwatch-outline',
      activeIcon: 'stopwatch',
      matches: ['/tools'],
      isActive: false,
    },
  ];

  /** The fun stuff and the public site, grouped and collapsible. */
  groups: NavGroup[] = [
    {
      key: 'explore',
      title: 'Explore',
      collapsed: false,
      items: [
        {
          label: 'Monthly Summary',
          route: '/summary',
          icon: 'calendar-number-outline',
          matches: ['/summary'],
          isActive: false,
        },
        {
          label: 'Family Tree',
          route: '/family-tree',
          icon: 'git-network-outline',
          matches: ['/family-tree'],
          isActive: false,
        },
        {
          label: 'Bestie Web',
          route: '/bestie-web',
          icon: 'people-outline',
          matches: ['/bestie-web'],
          isActive: false,
        },
        {
          label: 'Head to Head',
          route: '/vs',
          icon: 'swap-horizontal-outline',
          matches: ['/vs'],
          isActive: false,
        },
        {
          label: `${new Date().getFullYear()} in Review`,
          route: `/${new Date().getFullYear()}`,
          icon: 'sparkles-outline',
          matches: [`/${new Date().getFullYear()}`],
          isActive: false,
        },
        {
          label: 'Random Backblast',
          route: '/lucky',
          icon: 'shuffle-outline',
          matches: ['/lucky'],
          isActive: false,
        },
      ],
    },
    {
      key: 'about',
      title: 'About F3',
      collapsed: true,
      items: [
        {
          label: 'Main site',
          route: '/',
          icon: 'globe-outline',
          matches: ['/'],
          isActive: false,
        },
        {
          label: 'New here? (FNG)',
          route: '/fng',
          icon: 'hand-right-outline',
          matches: ['/fng'],
          isActive: false,
        },
        {
          label: 'Workouts & schedule',
          route: '/workouts',
          icon: 'map-outline',
          matches: ['/workouts'],
          isActive: false,
        },
        {
          label: 'Exicon',
          route: '/exicon',
          icon: 'book-outline',
          matches: ['/exicon'],
          isActive: false,
        },
      ],
    },
  ];

  currentChallenges: Challenge[] = [];
  private challengesSubscription?: Subscription;

  pax?: Pax;
  myAos: MyAo[] = [];
  activeAo = '';
  private paxSubscription?: Subscription;

  @ViewChild('paxSearchInput') paxSearchInput?: ElementRef<HTMLInputElement>;
  paxSearchOpen = false;
  paxSearchQuery = '';
  paxSearchResults: SearchResult[] = [];
  paxSearchLoading = false;
  /** The roster couldn't be fetched: only AOs can be found for now. */
  paxSearchFailed = false;
  /** The result the arrow keys are on; Enter opens it. */
  activeIndex = 0;
  /** There were more matches than the list shows. */
  moreResults = false;
  readonly skeletons = [0, 1, 2, 3, 4, 5];
  private allPaxEntries: SearchEntry[] = [];
  private aoEntries: SearchEntry[] = [];
  private readonly maxPaxResults = 30;

  constructor(
      private readonly sidebarService: SidebarService,
      private readonly router: Router,
      public readonly utilService: UtilService,
      private readonly authService: AuthService,
      private readonly toastController: ToastController,
      private readonly challengesService: ChallengesService,
      private readonly paxService: PaxService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly host: ElementRef<HTMLElement>,
      private readonly flags: FeatureFlagService,
  ) {}

  ngOnInit() {
    // Chat is behind a feature flag: it joins the menu for the men who have it
    this.flagSubscription = this.flags.has$('messaging').subscribe(on => {
      const at = this.mainItems.findIndex(item => item.route === '/chat');
      if (on && at < 0) {
        this.mainItems.splice(2, 0, {
          label: 'Chat',
          route: '/chat',
          icon: 'chatbubbles-outline',
          activeIcon: 'chatbubbles',
          matches: ['/chat'],
          isActive: false,
        });
      } else if (!on && at >= 0) {
        this.mainItems.splice(at, 1);
      }
    });
    // the installed app leaves the website's marketing pages out
    if (isInstalledApp()) {
      for (const group of this.groups) {
        group.items = group.items.filter(
            item => !MARKETING_ROUTES.includes(item.route));
      }
    }
    // Handle email link sign-in (check on every page load)
    this.handleEmailLinkSignIn();

    // Every AO is searchable alongside PAX
    const allAos = new Set<string>([
      ...CITY_OF_TREES_AOS,
      ...HIGH_DESERT_AOS,
      ...SETTLERS_AOS,
      ...CANYON_AOS,
      ...REGION_AGNOSTIC_AOS,
    ]);
    this.aoEntries = Array.from(allAos)
                         .map((ao): SearchEntry => ({
                                name: ao,
                                normalizedName: this.utilService.normalizeName(ao),
                                kind: 'AO',
                                route: `/ao/${ao}`,
                              }))
                         .sort((a, b) => a.normalizedName.localeCompare(b.normalizedName));

    // Remember which groups the viewer collapsed
    this.groups = this.groups.map(group => {
      const stored = localStorage.getItem(`sidebar-group-collapsed-${group.key}`);
      return {
        ...group,
        collapsed: stored !== null ? stored === 'true' : group.collapsed,
      };
    });

    this.subscription = this.sidebarService.isOpen$.subscribe(isOpen => {
      this.isOpen = isOpen;
    });

    // Subscribe to router events to update active states
    this.routerSubscription =
        this.router.events.pipe(filter(event => event instanceof NavigationEnd))
            .subscribe(() => {
              // Use setTimeout to ensure router URL is updated
              setTimeout(() => {
                this.checkIfShouldHide();
                this.updateActiveStates();
              }, 0);
            });

    this.checkMobile();
    this.checkIfShouldHide();
    this.updateActiveStates();  // Initial update
    this.resizeListener = () => {
      this.checkMobile();
      this.handleResize();
    };
    window.addEventListener('resize', this.resizeListener);

    // Load current challenges
    this.loadCurrentChallenges();

    // Pin the signed-in PAX's own AOs
    this.paxSubscription =
        this.currentPaxService.pax$.subscribe(async (pax: Pax|undefined) => {
          this.pax = pax;
          this.myAos = pax ? await this.currentPaxService.getMyAos(pax.name) :
                             [];
        });
  }

  checkMobile() {
    this.isMobile = window.innerWidth < 1024;
    this.checkIfShouldHide();
  }

  private checkIfShouldHide() {
    const currentUrl = this.router.url.split('?')[0];
    // Check if it's a year route (4 digits)
    const isYearRoute = /^\/(\d{4})$/.test(currentUrl);
    this.shouldHide = this.staticPages.includes(currentUrl) || isYearRoute;
    // Close sidebar if it should be hidden
    if (this.shouldHide && this.isOpen) {
      this.sidebarService.close();
    }
  }

  ngOnDestroy() {
    this.subscription?.unsubscribe();
    this.routerSubscription?.unsubscribe();
    this.flagSubscription?.unsubscribe();
    this.challengesSubscription?.unsubscribe();
    this.paxSubscription?.unsubscribe();
    if (this.resizeListener) {
      window.removeEventListener('resize', this.resizeListener);
    }
  }

  @HostListener('window:resize', ['$event'])
  handleResize() {
    // On large screens, always keep sidebar open
    if (window.innerWidth >= 1024) {
      this.sidebarService.open();
    }
  }

  toggle() {
    this.sidebarService.toggle();
  }

  close() {
    // Only close on small screens
    if (window.innerWidth < 1024) {
      this.sidebarService.close();
    }
  }

  /** Results are showing in place of the menu. */
  get searching(): boolean {
    return !!this.paxSearchQuery.trim();
  }

  /**
   * "/" (when not typing somewhere) or Cmd/Ctrl-K jumps to the search field;
   * Esc closes the drawer on a phone.
   */
  @HostListener('document:keydown', ['$event'])
  handleShortcut(event: KeyboardEvent) {
    if (this.shouldHide || event.defaultPrevented) return;

    if (event.key === 'Escape') {
      if (this.isMobile && this.isOpen && !this.searching) this.close();
      return;
    }

    const commandK =
        (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
    const slash = event.key === '/' && !event.metaKey && !event.ctrlKey &&
        !event.altKey && !this.isTyping(event.target);
    if (!commandK && !slash) return;
    // leave the shortcut alone while a dialog is up
    if (document.querySelector('ion-modal, ion-popover, ion-alert')) return;

    event.preventDefault();
    this.sidebarService.open();
    // the drawer has to be on screen before it can take focus
    setTimeout(() => {
      const input = this.paxSearchInput?.nativeElement;
      input?.focus();
      input?.select();
    }, this.isMobile ? 60 : 0);
  }

  private isTyping(target: EventTarget|null): boolean {
    const el = target as HTMLElement | null;
    if (!el || !el.tagName) return false;
    return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) ||
        el.isContentEditable || !!el.closest?.('ion-input, ion-textarea, ion-searchbar');
  }

  /** Load the roster the first time the search field is used. */
  async openPaxSearch() {
    this.paxSearchOpen = true;
    if (this.allPaxEntries.length > 0 || this.paxSearchLoading) return;

    this.paxSearchLoading = true;
    this.paxSearchFailed = false;
    try {
      const allPax = await this.paxService.getAllData();
      this.allPaxEntries =
          allPax
              .map((pax): SearchEntry => ({
                     name: pax.name,
                     normalizedName: this.utilService.normalizeName(pax.name),
                     kind: 'PAX',
                     route: `/pax/${pax.name.toLowerCase()}`,
                   }))
              .sort((a, b) => a.normalizedName.localeCompare(b.normalizedName));
    } catch {
      // AOs still search; the roster gets another try on the next focus
      this.paxSearchFailed = true;
    } finally {
      this.paxSearchLoading = false;
    }
    this.filterPaxResults();
  }

  clearPaxSearch(refocus = false) {
    this.paxSearchOpen = false;
    this.paxSearchQuery = '';
    this.paxSearchResults = [];
    this.activeIndex = 0;
    this.moreResults = false;
    if (refocus) this.paxSearchInput?.nativeElement?.focus();
  }

  /** Arrows walk the results, Enter opens one, Esc backs out. */
  onSearchKey(event: KeyboardEvent) {
    const count = this.paxSearchResults.length;
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        if (!count) return;
        event.preventDefault();
        this.activeIndex = event.key === 'ArrowDown' ?
            (this.activeIndex + 1) % count :
            (this.activeIndex - 1 + count) % count;
        this.scrollActiveIntoView();
        break;
      case 'Home':
      case 'End':
        if (!count) return;
        event.preventDefault();
        this.activeIndex = event.key === 'Home' ? 0 : count - 1;
        this.scrollActiveIntoView();
        break;
      case 'Enter': {
        const result = this.paxSearchResults[this.activeIndex];
        if (result) {
          event.preventDefault();
          this.selectPax(result.entry);
        }
        break;
      }
      case 'Escape':
        event.preventDefault();
        if (this.paxSearchQuery) {
          this.clearPaxSearch();
        } else {
          this.paxSearchInput?.nativeElement?.blur();
        }
        break;
    }
  }

  private scrollActiveIntoView() {
    setTimeout(() => this.scrollToItem(`#sidebar-result-${this.activeIndex}`));
  }

  filterPaxResults() {
    const query = this.paxSearchQuery.toLowerCase().trim();
    this.activeIndex = 0;
    if (!query) {
      this.paxSearchResults = [];
      this.moreResults = false;
      return;
    }
    // names that start with what was typed, then words that do, then the rest
    const rank = (entry: SearchEntry) => {
      const at = entry.normalizedName.toLowerCase().indexOf(query);
      if (at < 0) return -1;
      if (at === 0) return 0;
      return /[\s\-_.']/.test(entry.normalizedName[at - 1]) ? 1 : 2;
    };
    const pick = (entries: SearchEntry[]) =>
        entries.map(entry => ({entry, rank: rank(entry)}))
            .filter(match => match.rank >= 0)
            .sort((a, b) => a.rank - b.rank)
            .map(match => match.entry);
    // AOs first (there are only a few), then PAX
    const all = [...pick(this.aoEntries), ...pick(this.allPaxEntries)];
    this.moreResults = all.length > this.maxPaxResults;
    this.paxSearchResults =
        all.slice(0, this.maxPaxResults).map((entry, index, list) => {
          const name = entry.normalizedName;
          const at = name.toLowerCase().indexOf(query);
          return {
            entry,
            pre: name.slice(0, at),
            hit: name.slice(at, at + query.length),
            post: name.slice(at + query.length),
            first: index === 0 || list[index - 1].kind !== entry.kind,
          };
        });
  }

  selectPax(entry: SearchEntry, event?: Event) {
    this.goFromSearch(entry.route, event);
  }

  /** Leave the search for a page; plain clicks stay inside the app. */
  goFromSearch(route: string, event?: Event) {
    const mouse = event as MouseEvent | undefined;
    // let Cmd/Ctrl-click open a new tab the way a link should
    if (mouse && (mouse.metaKey || mouse.ctrlKey || mouse.shiftKey)) return;
    event?.preventDefault();
    this.clearPaxSearch();
    this.paxSearchInput?.nativeElement?.blur();
    this.navigate(route);
  }

  trackByResult(index: number, result: SearchResult): string {
    return result.entry.kind + result.entry.name;
  }

  navigate(route: string) {
    const navigationExtras: NavigationExtras = {
      replaceUrl: true,  // Replace current history state instead of pushing
    };
    this.router.navigateByUrl(route, navigationExtras).then(() => {
      // Update active states after navigation completes
      this.updateActiveStates();
    });
    this.close();
  }

  isCollapsed(group: NavGroup): boolean {
    return group.collapsed;
  }

  toggleGroup(group: NavGroup, event: Event) {
    event.stopPropagation();
    group.collapsed = !group.collapsed;
    localStorage.setItem(
        `sidebar-group-collapsed-${group.key}`, String(group.collapsed));
  }

  private loadCurrentChallenges() {
    this.challengesSubscription =
        this.challengesService.getChallenges().subscribe(challenges => {
          const today = moment().startOf('day');
          // Filter to only current challenges (endDate >= today)
          this.currentChallenges = challenges.filter(challenge => {
            const endDate = moment(challenge.endDate).startOf('day');
            return endDate.isSameOrAfter(today);
          });
          // Sort by end date (soonest first)
          this.currentChallenges.sort((a, b) => {
            return moment(a.endDate).diff(moment(b.endDate));
          });
        });
  }

  isChallengeActive(challenge: Challenge): boolean {
    const currentUrl = this.router.url.split('?')[0];
    return currentUrl === `/challenges/${challenge.id}`;
  }

  isMyAoActive(ao: MyAo): boolean {
    return this.activeAo === ao.name;
  }

  private updateActiveStates() {
    const currentUrl = this.router.url.split('?')[0];  // Remove query params
    const lower = currentUrl.toLowerCase();

    const aoHome = isAoHome(lower);
    const isInside = (item: NavigationItem) => item.matches.some(prefix => {
      if (prefix === '/') return lower === '/';
      // an AO's own page belongs to Workouts; its numbers to Stats
      if (aoHome) return prefix === '/tomorrow';
      const dir = prefix.endsWith('/') ? prefix : prefix + '/';
      return lower === prefix || lower.startsWith(dir);
    });

    this.mainItems.forEach(item => item.isActive = isInside(item));
    for (const group of this.groups) {
      const before = group.items.find(item => item.isActive)?.route;
      group.items.forEach(item => item.isActive = isInside(item));
      const now = group.items.find(item => item.isActive)?.route;
      // arriving on a page inside a folded group opens it, so the current
      // page is always marked somewhere in the menu
      if (now && now !== before && !this.shouldHide) {
        group.collapsed = false;
      }
    }

    this.revealCurrent();

    // Highlight the pinned AO when viewing its page
    this.activeAo = '';
    if (lower.startsWith('/ao/')) {
      let aoNameFromUrl = lower.replace('/ao/', '').split('/')[0].trim();
      try {
        aoNameFromUrl = decodeURIComponent(aoNameFromUrl);
      } catch (e) {
        // If decoding fails, use as-is (already decoded)
      }
      this.activeAo = aoNameFromUrl.replace(/\+/g, ' ').toLowerCase().trim();
    }
  }

  /** On a short window the current page's link can be scrolled out of view. */
  private revealCurrent() {
    setTimeout(() => this.scrollToItem('[aria-current="page"]'), 250);
  }

  /**
   * Scroll the menu (and only the menu: scrollIntoView would also drag the
   * page sideways while the drawer is off screen) so an item shows.
   */
  private scrollToItem(selector: string) {
    const scroller = this.host.nativeElement.querySelector<HTMLElement>(
        '.sidebar-scrollable');
    const item = scroller?.querySelector<HTMLElement>(selector);
    if (!scroller || !item) return;
    const box = scroller.getBoundingClientRect();
    const at = item.getBoundingClientRect();
    if (at.top < box.top) {
      scroller.scrollTop -= box.top - at.top + 8;
    } else if (at.bottom > box.bottom) {
      scroller.scrollTop += at.bottom - box.bottom + 8;
    }
  }

  private async handleEmailLinkSignIn() {
    // a link that ties a phone to an account is the account gate's to finish
    if (phoneLinkHref()) return;
    if (this.authService.isSignInWithEmailLink()) {
      try {
        await this.authService.signInWithEmailLink();
        const toast = await this.toastController.create({
          message: 'Successfully signed in!',
          duration: 3000,
          color: 'success',
          position: 'top',
        });
        await toast.present();
        // Clean up the URL by removing the query parameters
        const currentUrl = this.router.url.split('?')[0];
        this.router.navigate([currentUrl], {
          queryParams: {},
          replaceUrl: true,
        });
      } catch (error: any) {
        const toast = await this.toastController.create({
          message: error.message || 'Failed to sign in. Please try again.',
          duration: 5000,
          color: 'danger',
          position: 'top',
        });
        await toast.present();
      }
    }
  }
}
