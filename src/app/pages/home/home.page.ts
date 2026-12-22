import {Component, OnDestroy, OnInit} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {BackblastService} from 'src/app/services/backblast.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {WorkoutService} from 'src/app/services/workout.service';
import {Pax} from 'types';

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

  constructor(
      private readonly backblastService: BackblastService,
      private readonly router: Router,
      private readonly currentPaxService: CurrentPaxService,
      private readonly workoutService: WorkoutService,
      private readonly route: ActivatedRoute,
  ) {}

  ngOnInit() {
    this.paxSubscription =
        this.currentPaxService.pax$.subscribe((pax: Pax|undefined) => {
          this.pax = pax;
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
