import {Component, NgZone, OnDestroy, OnInit} from '@angular/core';
import {DomSanitizer, SafeHtml} from '@angular/platform-browser';
import {ActivatedRoute} from '@angular/router';
import {marked} from 'marked';
import * as moment from 'moment';
import {ModalController, ToastController} from '@ionic/angular';
import {Subscription} from 'rxjs';
import {EditPaxModalComponent} from 'src/app/components/edit-pax-modal/edit-pax-modal.component';
import {MilestoneModalComponent} from 'src/app/components/milestone-modal/milestone-modal.component';
import {AdminCapabilityService} from 'src/app/services/admin-capability.service';
import {BackblastService, PaxEditResult} from 'src/app/services/backblast.service';
import {MilestoneService, PaxMilestone} from 'src/app/services/milestone.service';
import {UtilService} from 'src/app/services/util.service';
import {Backblast} from 'types';

/** Someone on the PAX list, with what they were that morning. */
interface Person {
  name: string;
  isQ: boolean;
  isFng: boolean;
}

/** The backblast before or after this one at the same AO. */
interface Neighbor {
  id: string;
  title: string;
  date: string;
}

/** How long to wait on the moleskine before settling for the roll call. */
const STORY_TIMEOUT_MS = 10000;

@Component({
  selector: 'app-backblast-detail',
  templateUrl: './backblast-detail.page.html',
  styleUrls: ['./backblast-detail.page.scss'],
})
export class BackblastDetailPage implements OnInit, OnDestroy {
  id: string;
  backblast?: Backblast;
  /** Admins may correct the roll call. */
  canEdit = false;
  private adminSub?: Subscription;
  /** Set when the backblast could not be fetched. */
  failed = false;
  /** Still waiting on the fetch that brings the moleskine. */
  storyPending = true;

  moleskine: SafeHtml = '';
  title = '';
  dateLabel = '';
  /** Everyone who posted: Qs, then FNGs, then the rest, each A to Z. */
  people: Person[] = [];
  /** PAX who crossed a century of beatdowns at this one. */
  milestones: PaxMilestone[] = [];
  older?: Neighbor;
  newer?: Neighbor;

  constructor(
      public readonly utilService: UtilService,
      private readonly route: ActivatedRoute,
      private readonly backblastService: BackblastService,
      private readonly domSanitizer: DomSanitizer,
      private readonly ngZone: NgZone,
      private readonly milestoneService: MilestoneService,
      private readonly modalController: ModalController,
      private readonly toastController: ToastController,
      private readonly adminCapability: AdminCapabilityService,
  ) {
    this.id = this.route.snapshot.params['id'];
  }

  ngOnInit() {
    this.adminSub = this.adminCapability.capabilities$.subscribe(
        caps => this.canEdit = caps.canEditArbitraryRoles);

    // The single fetch carries the moleskine, but it can hang on a backblast
    // the API won't serve alone. The full list has everything else, so the
    // roll call shows from whichever answers first.
    this.backblastService.getBackblast(this.id)
        .then(backblast => {
          // a miss can come back as an empty body rather than an error
          if (!backblast?.id) return;
          this.storyPending = false;
          this.failed = false;
          this.backblast = backblast;
          this.describe(backblast);
        })
        .catch(() => {});

    this.backblastService.getAllData()
        .then(all => {
          const here = all.find(bb => bb.id === this.id);
          if (here && !this.backblast) {
            this.backblast = here;
            this.describe(here);
          }
          this.findNeighbors(all);
          this.milestones = this.milestoneService.hitAt(this.id, all);
        })
        .catch(() => {});

    // run in the zone so the page repaints even if the fetches never answer
    setTimeout(() => this.ngZone.run(() => {
      this.storyPending = false;
      if (!this.backblast) this.failed = true;
    }), STORY_TIMEOUT_MS);
  }

  get ao(): string {
    if (!this.backblast?.ao) return '';

    return this.utilService.normalizeName(this.backblast?.ao);
  }

  goToRandomBackblast() {
    this.backblastService.goToRandomBackblast();
  }

  trackByName(_index: number, person: Person) {
    return person.name;
  }

  private describe(bb: Backblast) {
    this.title = bb.title?.trim() || `${this.ao} backblast`;
    this.dateLabel = moment(bb.date).format('dddd, MMMM D, YYYY');
    this.moleskine = bb.moleskine ?
        this.domSanitizer.bypassSecurityTrustHtml(
            marked(bb.moleskine, {breaks: true}) as string) :
        '';

    const qs = new Set((bb.qs ?? []).map(name => name.toLowerCase()));
    const fngs = new Set((bb.fngs ?? []).map(name => name.toLowerCase()));
    const seen = new Set<string>();
    const people: Person[] = [];
    // Qs who left themselves off the PAX list still belong on it
    for (const name of [...(bb.qs ?? []), ...(bb.pax ?? [])]) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      people.push({name, isQ: qs.has(key), isFng: fngs.has(key)});
    }
    // Qs, then FNGs, then everyone else; A to Z within each
    const rank = (p: Person) => p.isQ ? 0 : p.isFng ? 1 : 2;
    const shown = (p: Person) => this.utilService.normalizeName(p.name);
    this.people = people.sort(
        (a, b) => rank(a) - rank(b) ||
            shown(a).localeCompare(shown(b), undefined, {sensitivity: 'base'}));
  }

  ngOnDestroy() {
    this.adminSub?.unsubscribe();
  }

  /** An admin adds or removes PAX, or changes who led. */
  async openEdit() {
    if (!this.backblast) return;
    const modal = await this.modalController.create({
      component: EditPaxModalComponent,
      cssClass: 'edit-pax-modal',
      componentProps: {backblast: this.backblast},
      backdropDismiss: false,
    });
    await modal.present();
    const {data, role} = await modal.onDidDismiss<PaxEditResult>();
    if (role !== 'saved' || !data || !this.backblast) return;

    this.backblast = {
      ...this.backblast,
      qs: data.qs,
      pax: data.pax,
      date: data.date || this.backblast.date,
    };
    this.describe(this.backblast);
    const toast = await this.toastController.create({
      message: this.savedMessage(data),
      duration: data.nation === 'failed' || data.nation === 'skipped' ?
          8000 :
          3500,
      position: 'top',
    });
    await toast.present();
  }

  /** What to tell the admin once his edit is in. */
  private savedMessage(result: PaxEditResult): string {
    if (result.nation === 'failed' || result.nation === 'skipped') {
      return `Saved to F3 Boise. F3 Nation wasn't updated: ${
          result.nationNote || 'it will be retried within the hour'}`;
    }
    if (result.unmatched.length) {
      const names = result.unmatched.join(', ');
      return `Saved. F3 Nation has no account for ${
          names}, so its attendance leaves ${
          result.unmatched.length === 1 ? 'him' : 'them'} off.`;
    }
    return 'Saved to F3 Boise and F3 Nation.';
  }

  /** The celebration sheet for a century crossed at this beatdown. */
  async openMilestone(m: PaxMilestone) {
    if (!this.backblast) return;
    const modal = await this.modalController.create({
      component: MilestoneModalComponent,
      cssClass: 'milestone-modal',
      componentProps: {
        paxName: m.name,
        milestone: m.milestone,
        date: this.backblast.date,
        backblastId: this.id,
        here: true,
      },
    });
    await modal.present();
  }

  private findNeighbors(all: Backblast[]) {
    const here = all.find(bb => bb.id === this.id);
    if (!here) return;

    // sort a copy: the shared list's order is not ours to change
    const atAo = all.filter(bb => bb.ao === here.ao)
                     .sort(
                         (a, b) => a.date.localeCompare(b.date) ||
                             a.id.localeCompare(b.id));
    const index = atAo.findIndex(bb => bb.id === this.id);
    this.older = this.toNeighbor(atAo[index - 1]);
    this.newer = this.toNeighbor(atAo[index + 1]);
  }

  private toNeighbor(bb?: Backblast): Neighbor|undefined {
    if (!bb) return undefined;
    return {
      id: bb.id,
      title: bb.title?.trim() || `${bb.ao} backblast`,
      date: moment(bb.date).format('ddd, MMM D, YYYY'),
    };
  }
}
