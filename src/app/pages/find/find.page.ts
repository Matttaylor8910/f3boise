import {Component, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {Subscription} from 'rxjs';
import {WorkoutFinderComponent} from 'src/app/components/workout-finder/workout-finder.component';
import {CurrentPaxService} from 'src/app/services/current-pax.service';

/**
 * Find the gloom: where a guest lands (no account needed to read it, or to
 * show up), and one of the Workouts pages for a PAX. The list and the map
 * are the workout finder, which the website's home page shows too.
 */
@Component({
  selector: 'app-find',
  templateUrl: './find.page.html',
  styleUrls: ['./find.page.scss'],
})
export class FindPage implements OnInit, OnDestroy {
  /** Nobody we know: the bar says whose app this is. */
  guest = false;
  /** A PAX: the other Workouts pages are his too. Both wait on knowing. */
  isPax = false;

  @ViewChild(WorkoutFinderComponent) private readonly finder?: WorkoutFinderComponent;

  private paxSubscription?: Subscription;
  private entered = false;

  constructor(private readonly currentPaxService: CurrentPaxService) {}

  ngOnInit() {
    this.paxSubscription = this.currentPaxService.pax$.subscribe(pax => {
      this.guest = !pax;
      this.isPax = !!pax;
    });
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
  }

  ionViewDidEnter() {
    // the finder reads the calendar when it's made; after that, on each return
    if (this.entered) void this.finder?.refresh();
    this.entered = true;
  }
}
