import {Component, OnDestroy, OnInit} from '@angular/core';
import {NavigationEnd, Router} from '@angular/router';
import {filter, Subscription} from 'rxjs';
import {STATIC_PAGES} from 'src/app/config/static-pages';
import {SidebarService} from 'src/app/services/sidebar.service';

interface Tab {
  label: string;
  icon: string;
  activeIcon: string;
  route: string;
  /** URL prefixes that count as "inside" this tab. */
  matches: string[];
  isActive: boolean;
}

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

  tabs: Tab[] = [
    {
      label: 'Today',
      icon: 'sunny-outline',
      activeIcon: 'sunny',
      route: '/stats',
      matches: ['/stats'],
      isActive: false,
    },
    {
      label: 'Workouts',
      icon: 'location-outline',
      activeIcon: 'location',
      route: '/tomorrow',
      matches: ['/tomorrow', '/q-line-up', '/map'],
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

  /** The side menu is open (the More tab opened it, or the toolbar did). */
  menuOpen = false;
  /** On a page none of the tabs cover, so it's somewhere under More. */
  private elsewhere = false;

  private routerSubscription?: Subscription;
  private menuSubscription?: Subscription;
  private resizeListener?: () => void;

  constructor(
      private readonly router: Router,
      private readonly sidebarService: SidebarService,
  ) {}

  ngOnInit() {
    this.routerSubscription =
        this.router.events.pipe(filter(event => event instanceof NavigationEnd))
            .subscribe(() => this.update());
    this.menuSubscription =
        this.sidebarService.isOpen$.subscribe(open => this.menuOpen = open);
    this.resizeListener = () => this.update();
    window.addEventListener('resize', this.resizeListener);
    this.update();
  }

  ngOnDestroy() {
    this.routerSubscription?.unsubscribe();
    this.menuSubscription?.unsubscribe();
    if (this.resizeListener) {
      window.removeEventListener('resize', this.resizeListener);
    }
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

  private update() {
    const url = this.router.url.split('?')[0];
    const isYearRoute = /^\/(\d{4})$/.test(url);
    const isMobile = window.innerWidth < 1024;
    this.visible = isMobile && !STATIC_PAGES.includes(url) && !isYearRoute;

    const lower = url.toLowerCase();
    for (const tab of this.tabs) {
      tab.isActive = tab.matches.some(prefix => {
        const dir = prefix.endsWith('/') ? prefix : prefix + '/';
        return lower === prefix || lower.startsWith(dir);
      });
    }
    this.elsewhere = !this.tabs.some(tab => tab.isActive);
  }
}
