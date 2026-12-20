import {Component, OnDestroy, OnInit} from '@angular/core';
import {Subscription} from 'rxjs';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {Pax} from 'types';

/** New to F3: what a first morning is like, and how little it takes. */
@Component({
  selector: 'app-fng',
  templateUrl: './fng.page.html',
  styleUrls: ['./fng.page.scss'],
})
export class FNGPage implements OnInit, OnDestroy {
  currentYear = new Date().getFullYear();
  /** A man we know gets the way back to his own page. */
  pax?: Pax;
  private paxSubscription?: Subscription;

  constructor(private readonly currentPaxService: CurrentPaxService) {}

  ngOnInit() {
    this.paxSubscription =
        this.currentPaxService.pax$.subscribe(pax => this.pax = pax);
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
  }

  /** Down the page to one of its parts. */
  goTo(event: Event, id: string) {
    event.preventDefault();
    document.getElementById(id)?.scrollIntoView(
        {behavior: 'smooth', block: 'start'});
  }
}
