import {Component, EventEmitter, HostBinding, Input, OnChanges, OnDestroy, OnInit, Output} from '@angular/core';
import {Router} from '@angular/router';
import {AlertController} from '@ionic/angular';
import {Subscription} from 'rxjs';
import {BeatdownPlanService} from 'src/app/services/beatdown-plan.service';
import {CurrentPax, CurrentPaxService} from 'src/app/services/current-pax.service';
import {FeatureFlagService} from 'src/app/services/feature-flag.service';
import {QClaimService} from 'src/app/services/q-claim.service';
import {UpcomingBd} from 'src/app/services/upcoming-bd.service';
import {goToSignIn} from 'src/app/util/sign-in';
import {openSlack} from 'src/app/util/slack';

/**
 * What the viewer can do about a beatdown that's coming up: take an open Q,
 * or HC once its preblast is posted. Both land in Slack and on the
 * beatdown's F3 Nation event under his name, so a man who only picked his
 * name from the roster is sent to sign in first.
 *
 * It changes the beatdown it was given as it goes (the Q, the HC list) and
 * says so through `changed`, for a page that keeps counts of either.
 */
@Component({
  selector: 'app-bd-commit',
  templateUrl: './bd-commit.component.html',
  styleUrls: ['./bd-commit.component.scss'],
})
export class BdCommitComponent implements OnInit, OnChanges, OnDestroy {
  @Input() bd!: UpcomingBd;
  /**
   * The page's one main button, full width and spelled out, as on a
   * workout's own page. Otherwise a small pill for a row in a list.
   */
  @HostBinding('class.big') @Input() big = false;
  /** In a list of dates: an outlined button, so a column of them stays calm. */
  @HostBinding('class.quiet') @Input() quiet = false;
  /** After the Q or the HC list on the beatdown changed. */
  @Output() changed = new EventEmitter<void>();

  /** The preblast is up, so an HC has somewhere to go. */
  hcOpen = false;
  busy = false;

  private me?: CurrentPax;
  /** HCs from the app are a preview: on only for men with the `hc` flag. */
  private hcOn = false;
  private subscription?: Subscription;
  private checked = '';

  constructor(
      private readonly plan: BeatdownPlanService,
      private readonly currentPax: CurrentPaxService,
      private readonly qClaim: QClaimService,
      private readonly alertController: AlertController,
      private readonly router: Router,
      private readonly flags: FeatureFlagService,
  ) {}

  ngOnInit() {
    this.subscription =
        this.currentPax.current$.subscribe(current => this.me = current);
    this.subscription.add(
        this.flags.has$('hc').subscribe(on => this.hcOn = on));
  }

  ngOnChanges() {
    const key = `${this.bd.date}|${this.bd.route}`;
    if (key === this.checked) return;
    this.checked = key;
    this.hcOpen = false;
    // preblasts go up the day before; further out there is nothing to HC on
    if (this.bd.day === 'later') return;
    this.plan.takesHcs(this.bd.route, this.bd.date).then(open => {
      if (this.checked === key) this.hcOpen = open;
    });
  }

  ngOnDestroy() {
    this.subscription?.unsubscribe();
  }

  private get myName(): string {
    return this.me?.pax.name.trim().toLowerCase() ?? '';
  }

  /** The viewer is this beatdown's Q, who is committed already. */
  get isQ(): boolean {
    const mine = this.myName;
    return !!mine &&
        [this.bd.q ?? '', ...this.bd.coQs].some(
            name => name.trim().toLowerCase() === mine);
  }

  /** The viewer has HC'd. */
  get hcd(): boolean {
    const mine = this.myName;
    return !!mine && this.bd.hcs.some(name => name.toLowerCase() === mine);
  }

  /**
   * The Q is his alone and he is signed in, so he can hand it back from
   * wherever he sees it.
   */
  get canRelease(): boolean {
    const mine = this.myName;
    return !!mine && this.me?.source === 'auth' &&
        (this.bd.q ?? '').trim().toLowerCase() === mine;
  }

  get showHc(): boolean {
    return this.hcOn && this.hcOpen && !this.isQ;
  }

  get when(): string {
    return this.bd.day === 'today' ? 'today' : 'tomorrow';
  }

  async takeQ(event: Event) {
    event.stopPropagation();
    if (this.busy) return;
    this.busy = true;
    const before = this.bd.q;
    try {
      const outcome = await this.qClaim.takeFor(
          {
            ao: this.bd.ao,
            route: this.bd.route,
            date: this.bd.date,
            start: this.bd.start,
          },
          // his straight away; the line up takes a second or two
          name => {
            this.bd.q = name;
            this.changed.emit();
          });
      if (outcome === 'refused') {
        this.bd.q = before;
        this.changed.emit();
      }
    } finally {
      this.busy = false;
    }
  }

  /** Hand his Q back: open at once, and his again if the line up says no. */
  async giveBack(event: Event) {
    event.stopPropagation();
    if (this.busy || !this.canRelease) return;
    const before = this.bd.q;
    this.busy = true;
    try {
      const changed = await this.qClaim.release(
          {
            ao: this.bd.ao,
            route: this.bd.route,
            date: this.bd.date,
            start: this.bd.start,
          },
          () => {
            this.bd.q = null;
            this.changed.emit();
          });
      if (!changed) {
        this.bd.q = before;
        this.changed.emit();
      }
    } finally {
      this.busy = false;
    }
  }

  async toggleHc(event: Event) {
    event.stopPropagation();
    if (this.busy) return;
    if (this.me?.source !== 'auth') {
      await goToSignIn(this.router);
      return;
    }
    if (!this.me.pax.id) {
      await this.offerSlack();
      return;
    }

    const mine = this.myName;
    const adding = !this.hcd;
    const before = this.bd.hcs;
    // show it straight away; Slack and Nation take a second or two
    this.bd.hcs = adding ? [...before, mine].sort() :
                           before.filter(name => name.toLowerCase() !== mine);
    this.changed.emit();
    this.busy = true;
    try {
      await this.plan.act(
          this.bd.route, this.bd.date, adding ? 'hc' : 'unhc', this.bd.start);
      await this.qClaim.toast(
          adding ? `You're HC'd for ${this.bd.ao} ${this.when}.` :
                   `Your HC for ${this.bd.ao} is off.`,
          'success');
    } catch (error) {
      this.bd.hcs = before;
      this.changed.emit();
      await this.qClaim.toast(
          this.qClaim.reason(error, 'Couldn\'t save your HC.'), 'danger');
    } finally {
      this.busy = false;
    }
  }

  private async offerSlack(): Promise<void> {
    const alert = await this.alertController.create({
      header: 'HC in Slack for now',
      message:
          'HCs go by Slack accounts, and your PAX record doesn\'t have one ' +
          'on file.',
      buttons: [
        {text: 'Cancel', role: 'cancel'},
        {text: 'Open Slack', handler: () => openSlack(this.bd.route)},
      ],
    });
    await alert.present();
  }
}
