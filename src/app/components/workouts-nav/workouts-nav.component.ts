import {Component, OnDestroy, OnInit} from '@angular/core';
import {NavigationEnd, Router} from '@angular/router';
import {filter, Subscription} from 'rxjs';
import {CurrentPaxService} from 'src/app/services/current-pax.service';

interface WorkoutsView {
  label: string;
  route: string;
  icon: string;
}

/**
 * Segment bar that ties the "where and when" pages together: the workouts
 * near you, tomorrow's beatdowns, the Q line up and the AO map.
 *
 * Plain buttons rather than ion-segment: Ionic keeps visited pages alive in
 * the router outlet, and a segment on a cached page would hold on to
 * whatever was tapped last instead of following the URL.
 */
@Component({
  selector: 'app-workouts-nav',
  templateUrl: './workouts-nav.component.html',
  styleUrls: ['./workouts-nav.component.scss'],
})
export class WorkoutsNavComponent implements OnInit, OnDestroy {
  /**
   * Find is for a man still looking for his first workout. A PAX has
   * Tomorrow for that, so he only sees Find if he's standing on it.
   */
  private readonly find: WorkoutsView =
      {label: 'Find', route: '/find', icon: 'navigate-outline'};
  private readonly rest: WorkoutsView[] = [
    {label: 'Tomorrow', route: '/tomorrow', icon: 'sunny-outline'},
    {label: 'Q Line Up', route: '/q-line-up', icon: 'calendar-outline'},
    {label: 'Map', route: '/map', icon: 'map-outline'},
  ];
  views: WorkoutsView[] = this.rest;
  /** Unknown until the first word on who this is, so Find never flashes. */
  private isPax?: boolean;
  private paxSubscription?: Subscription;

  /** The highlighted route: the URL, or the tap that's about to become it. */
  current = '';

  private routerSubscription?: Subscription;

  constructor(
      private readonly router: Router,
      private readonly currentPaxService: CurrentPaxService,
  ) {}

  ngOnInit() {
    this.current = this.routeFromUrl();
    this.routerSubscription =
        this.router.events.pipe(filter(event => event instanceof NavigationEnd))
            .subscribe(() => {
              this.current = this.routeFromUrl();
              this.pickViews();
            });
    this.paxSubscription = this.currentPaxService.pax$.subscribe(pax => {
      this.isPax = !!pax;
      this.pickViews();
    });
  }

  private pickViews() {
    const withFind = this.isPax === false || this.current === '/find';
    const views = withFind ? [this.find, ...this.rest] : this.rest;
    if (views.length !== this.views.length) this.views = views;
  }

  ngOnDestroy() {
    this.routerSubscription?.unsubscribe();
    this.paxSubscription?.unsubscribe();
  }

  go(route: string) {
    if (route === this.current) return;
    this.current = route;
    this.router.navigateByUrl(route);
  }

  private routeFromUrl(): string {
    return this.router.url.split('?')[0];
  }
}
