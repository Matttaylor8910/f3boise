import {Component, Input, OnInit} from '@angular/core';
import {Router} from '@angular/router';
import {ModalController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {firstValueFrom} from 'rxjs';
import {BackblastService} from 'src/app/services/backblast.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {MilestoneOutlook} from 'src/app/services/milestone-watch.service';
import {UtilService} from 'src/app/services/util.service';
import {Backblast} from 'types';

/** How many faces the circle shows before it turns into "+N". */
const CIRCLE_FACES = 10;
/** Century milestones: 100, 200, 300, ... */
const MILESTONE_STEP = 100;

interface Fact {
  value: string;
  label: string;
}

/**
 * The celebration for a PAX crossing a century of beatdowns: the number,
 * who was in the circle that morning, and how he got there. Given an
 * `outlook` it's the sheet for a century still on deck instead: how far off
 * it is, and where it should land if he's committed to a beatdown.
 */
@Component({
  selector: 'app-milestone-modal',
  templateUrl: './milestone-modal.component.html',
  styleUrls: ['./milestone-modal.component.scss'],
})
export class MilestoneModalComponent implements OnInit {
  /** The PAX who hit it, as the backblast names him. */
  @Input() paxName!: string;
  @Input() milestone!: number;
  /** YYYY-MM-DD */
  @Input() date!: string;
  @Input() backblastId!: string;
  /**
   * Opened from the page its button leads to (that backblast, or his
   * profile for a century on deck), so there is nowhere to go.
   */
  @Input() here = false;
  /** The century hasn't happened yet: this is how close he is. */
  @Input() outlook?: MilestoneOutlook;

  eyebrow = '';
  circleLabel = 'In the circle';
  /** "you were there", or "you're in" for a beatdown still to come. */
  viewerNote = 'you were there';

  displayName = '';
  dateLabel = '';
  /** "Q'd his own 700th at Bellagio." */
  headline = '';
  title = '';
  circle: string[] = [];
  circleMore = 0;
  circleCount = 0;
  viewerWasThere = false;
  facts: Fact[] = [];
  /** Rays behind the medal, by angle. */
  readonly rays = Array.from({length: 12}, (_, i) => i * 15);

  constructor(
      public readonly utilService: UtilService,
      private readonly modalController: ModalController,
      private readonly toastController: ToastController,
      private readonly router: Router,
      private readonly backblastService: BackblastService,
      private readonly currentPaxService: CurrentPaxService,
  ) {}

  async ngOnInit() {
    this.displayName = this.utilService.normalizeName(this.paxName);
    if (this.outlook) {
      await this.showOutlook(this.outlook);
      return;
    }
    this.dateLabel = moment(this.date).format('MMM D, YYYY');
    this.eyebrow = `Milestone · ${this.dateLabel}`;
    this.headline = `Posted his ${this.ordinal(this.milestone)}.`;

    let bds: Backblast[];
    try {
      bds = await this.backblastService.getAllData();
    } catch {
      return;
    }
    const lower = this.paxName.toLowerCase();
    const bd = bds.find(b => b.id === this.backblastId);
    if (bd) {
      const ao = this.utilService.normalizeName(bd.ao);
      const qd = (bd.qs ?? []).some(q => q.toLowerCase() === lower);
      this.headline = qd ? `Q'd his own ${this.ordinal(this.milestone)} at ${ao}.` :
                           `Posted his ${this.ordinal(this.milestone)} at ${ao}.`;
      this.title = bd.title ?? '';

      // the man of the hour first, then everyone who was there with him
      const others = bd.pax.filter(name => name.toLowerCase() !== lower);
      const everyone = [this.paxName, ...others];
      this.circleCount = everyone.length;
      this.circle = everyone.slice(0, CIRCLE_FACES);
      this.circleMore = everyone.length - this.circle.length;
      const viewer = (await firstValueFrom(this.currentPaxService.pax$))
                         ?.name?.toLowerCase();
      this.viewerWasThere = !!viewer && viewer !== lower &&
          bd.pax.some(name => name.toLowerCase() === viewer);
    }
    this.facts = this.buildFacts(bds, lower);
  }

  /** A century on deck: how far, how fast, and where it should land. */
  private async showOutlook(outlook: MilestoneOutlook) {
    const lower = this.paxName.toLowerCase();
    const nth = this.ordinal(outlook.next);
    const landing = outlook.landing;
    this.milestone = outlook.next;
    this.eyebrow = `Milestone watch · ${outlook.needed} to go`;
    this.facts = [
      {value: String(outlook.bds), label: 'beatdowns so far'},
      {value: String(outlook.needed), label: `to ${outlook.next}`},
      {value: outlook.perWeek.toFixed(1), label: 'a week lately'},
    ];
    if (!landing) {
      this.headline = `${outlook.needed} away from his ${nth}.`;
      this.title = outlook.paceLabel.charAt(0).toUpperCase() +
          outlook.paceLabel.slice(1);
      return;
    }

    this.headline = landing.qing ?
        `Qing his own ${nth} at ${landing.ao} ${landing.when}.` :
        `HC'd for ${landing.ao} ${landing.when}. Should hit his ${nth} there.`;
    this.title = landing.label;
    // the man of the hour first, then everyone who's said they're coming
    const everyone =
        [this.paxName, ...landing.pax.filter(name => name !== lower)];
    this.circleLabel = 'Committed so far';
    this.viewerNote = 'you\'re in';
    this.circleCount = everyone.length;
    this.circle = everyone.slice(0, CIRCLE_FACES);
    this.circleMore = everyone.length - this.circle.length;
    const viewer = (await firstValueFrom(this.currentPaxService.pax$))
                       ?.name?.toLowerCase();
    this.viewerWasThere =
        !!viewer && viewer !== lower && landing.pax.includes(viewer);
  }

  /**
   * Where he stands among everyone who has reached this number, how long it
   * took, and how far the next one is.
   */
  private buildFacts(bds: Backblast[], lower: string): Fact[] {
    // oldest first, so running totals show who got to the number before him
    const sorted = [...bds].sort((a, b) => a.date.localeCompare(b.date));
    const counts = new Map<string, number>();
    let reachedBefore = 0;
    let place = 0;
    let firstPost = '';
    for (const bd of sorted) {
      for (const name of bd.pax) {
        const key = name.toLowerCase();
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        if (key === lower && !firstPost) firstPost = bd.date;
        if (count !== this.milestone) continue;
        if (key === lower) {
          place = reachedBefore + 1;
        } else if (!place) {
          reachedBefore++;
        }
      }
    }

    const facts: Fact[] = [];
    if (place) {
      facts.push({
        value: this.ordinal(place),
        label: `in Boise to ${this.milestone}`,
      });
    }
    if (firstPost) {
      const months = moment(this.date).diff(moment(firstPost), 'months');
      facts.push(
          months >= 12 ?
              {value: (months / 12).toFixed(1), label: 'years to get here'} :
              {value: String(Math.max(months, 1)), label: months === 1 ? 'month to get here' : 'months to get here'});
    }
    const now = counts.get(lower) ?? this.milestone;
    const next = (Math.floor(now / MILESTONE_STEP) + 1) * MILESTONE_STEP;
    facts.push({value: String(next - now), label: `to ${next}`});
    return facts;
  }

  private ordinal(n: number): string {
    const tens = n % 100;
    if (tens >= 11 && tens <= 13) return `${n}th`;
    return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
  }

  dismiss() {
    this.modalController.dismiss();
  }

  async openBackblast() {
    await this.modalController.dismiss();
    if (this.here) return;
    this.router.navigateByUrl(`/backblasts/${this.backblastId}`);
  }

  async openPax() {
    await this.modalController.dismiss();
    if (this.here && this.outlook) return;
    this.router.navigateByUrl(`/pax/${this.paxName.toLowerCase()}`);
  }

  /** Hands the backblast link to the share sheet, or copies it. */
  async share() {
    const url = `${location.origin}/backblasts/${this.backblastId}`;
    const text = `${this.displayName} hit ${this.milestone} beatdowns!`;
    if (navigator.share) {
      try {
        await navigator.share({title: text, text, url});
      } catch {
        // closed the share sheet
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(`${text} ${url}`);
      const toast = await this.toastController.create(
          {message: 'Link copied', duration: 1800, position: 'bottom'});
      await toast.present();
    } catch {
      // nothing to share with
    }
  }
}
