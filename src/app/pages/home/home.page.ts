import {Component, OnDestroy, OnInit} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {BackblastService} from 'src/app/services/backblast.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {WorkoutService} from 'src/app/services/workout.service';
import {Pax} from 'types';

/** Set once a linked PAX has been sent to their dashboard this session. */
const REDIRECTED_KEY = 'home-redirected-to-dashboard';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrls: ['home.page.scss'],
})
export class HomePage implements OnInit, OnDestroy {
  // default to these counts for the home page
  paxCount: number = 300;
  aoCount: number = 10;
  /** Places a man can work out this week. */
  locations = 0;
  currentYear = new Date().getFullYear();

  /** The signed-in PAX, when there is one. */
  pax?: Pax;
  private paxSubscription?: Subscription;

  /**
   * True when this page is the first thing the app routed to (a fresh load
   * or a bookmark), false when someone navigated here from inside the app.
   * The router flips `navigated` only after the first activation, so it has
   * to be read here in the constructor.
   */
  private readonly initialLoad: boolean;

  constructor(
      private readonly backblastService: BackblastService,
      private readonly router: Router,
      private readonly currentPaxService: CurrentPaxService,
      private readonly workoutService: WorkoutService,
      private readonly route: ActivatedRoute,
  ) {
    this.initialLoad = !this.router.navigated;
  }

  ngOnInit() {
    this.paxSubscription =
        this.currentPaxService.pax$.subscribe((pax: Pax|undefined) => {
          this.pax = pax;
          this.maybeRedirectToDashboard();
        });
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
  }

  ionViewWillEnter() {
    // /workouts is this page opened at its workouts: no ride down the hero
    const section = this.route.snapshot.data?.['section'];
    if (section) {
      // again once the fonts and the hero have settled to their real height
      for (const ms of [0, 350, 1000]) {
        setTimeout(() => document.getElementById(section)?.scrollIntoView(), ms);
      }
    }
  }

  ionViewDidEnter() {
    this.setAos();
  }

  /**
   * A PAX who opens the site lands on their dashboard, not the pitch for
   * FNGs. Only on a fresh load, and only once per session: the sidebar's
   * "Main site" link and the logo still bring them back here.
   */
  private maybeRedirectToDashboard() {
    if (!this.pax || !this.initialLoad) return;
    let alreadyRedirected = false;
    try {
      alreadyRedirected = sessionStorage.getItem(REDIRECTED_KEY) === 'true';
      sessionStorage.setItem(REDIRECTED_KEY, 'true');
    } catch (e) {
      // storage can be unavailable (private mode); redirect once regardless
    }
    if (alreadyRedirected) return;
    // a PAX who asked for the workouts gets his own list of them
    const to = this.route.snapshot.data?.['section'] ? '/tomorrow' : '/stats';
    this.router.navigateByUrl(to, {replaceUrl: true});
  }

  async setAos() {
    const aos = new Set<string>();
    const uniquePaxLast90Days = new Set<string>();

    const now = moment();
    const data = await this.backblastService.getAllData();
    data.forEach(bb => {
      aos.add(bb.ao);

      const days = now.diff(moment(bb.date), 'days');
      if (days <= 90) {
        bb.pax.forEach(name => uniquePaxLast90Days.add(name));
      }
    });

    try {
      this.locations = (await this.workoutService.getAllData()).length;
    } catch (e) {
      // the count just doesn't show
    }
    this.aoCount = aos.size;
    this.paxCount = uniquePaxLast90Days.size - (uniquePaxLast90Days.size % 25);
  }

  /** Down the page to one of its parts. */
  goTo(event: Event, id: string) {
    event.preventDefault();
    document.getElementById(id)?.scrollIntoView({behavior: 'smooth', block: 'start'});
  }

  navTo(url: string) {
    this.router.navigateByUrl(url);
  }
}
