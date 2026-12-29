import {Location} from '@angular/common';
import {Component, NgZone, Optional} from '@angular/core';
import {ActivatedRoute} from '@angular/router';
import {ActionSheetButton, ActionSheetController, IonRouterOutlet, ModalController, NavController} from '@ionic/angular';
import {BestiesGridComponent} from 'src/app/components/besties-grid/besties-grid.component';
import {MilestoneModalComponent} from 'src/app/components/milestone-modal/milestone-modal.component';
import {BackblastService} from 'src/app/services/backblast.service';
import {ChallengeStanding, ChallengeStandingsService} from 'src/app/services/challenge-standings.service';
import {MilestoneOutlook, MilestoneWatchService} from 'src/app/services/milestone-watch.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {aoColor} from 'src/app/util/ao-colors';
import * as moment from 'moment';
import {Backblast, BBType, Pax, PaxOrigin} from 'types';

interface PaxStats {
  name: string;
  posts: number;
  favoriteAo: string;
  qs: number;
  qRate: number;
  firstBdDate: string;
  firstBdPax: string[];
  firstAo: string;
  lastBdDate: string;
  lastAo: string;
  firstQDate?: string;
  lastQDate?: string;
  firstQAo?: string;
  lastQAo?: string;
  parentLabel?: string|null;
  parentIsPax?: boolean;
  invited?: number;
  familySize?: number;
  bestie?: string;
  bestieCount?: number;
  paxTally?: number;
  avgPaxAsQ?: number;
  topBesties?: {name: string; count: number}[];
}

interface AoStats {
  name: string;
  total: number;
  /** Share of this PAX's posts, 0-1. */
  share?: number;
  /** Bar length next to their most-visited AO, 0-100. */
  width?: number;
  color?: string;
}

interface Badge {
  text: string;
  tone: ''|'accent'|'gold'|'green';
}

/** One stop on the firsts-and-lasts timeline. */
interface TimelineStep {
  label: string;
  date?: string;
  ago?: string;
  ao?: string;
  backblastId?: string;
  /** Hasn't happened yet, e.g. no first Q. */
  pending?: string;
}

const POST_MILESTONES = [1000, 750, 500, 250, 100, 50, 25];
const Q_MILESTONES = [250, 100, 50, 25, 10];
/** Posted within this many days counts as still showing up. */
const ACTIVE_DAYS = 30;

/**
 * PAX whose pages get a confetti celebration on every visit, and the
 * emojis that rain (well, rise) for each of them.
 */
const CONFETTI_PAX = new Map<string, string[]>([
  ['strings', ['🔥']],
  ['sushi', ['🍣', '🍣', '🍣', '🍱', '🍤', '🥢', '🍙']],
  ['riot', ['🍆']],
]);
const CONFETTI_DURATION_MS = 6000;

/** PAX whose pages swap the background for a gym full of lifting bears. */
const CARE_BEAR_PAX = new Set(['blade']);
@Component({
  selector: 'app-pax',
  templateUrl: './pax.page.html',
  styleUrls: ['./pax.page.scss'],
})
export class PaxPage {
  name: string;

  readonly BBType = BBType;
  statsType = BBType.BACKBLAST;
  bdCount = 0;
  ddCount = 0;

  badges: Badge[] = [];
  timeline: TimelineStep[] = [];
  /** "Jul 2024", the month of the first post on record. */
  since = '';
  /** Average posts a week from the first post to the last, 0 if too new. */
  perWeek = 0;

  readonly limit = 5;
  showMoreAos = false;

  stats?: PaxStats;
  favoriteAos?: AoStats[];
  allBds?: Backblast[];
  recentBds?: Backblast[];

  private confettiStop?: () => void;

  constructor(
      public readonly utilService: UtilService,
      private readonly route: ActivatedRoute,
      private readonly backblastService: BackblastService,
      private readonly paxService: PaxService,
      private readonly challengeStandingsService: ChallengeStandingsService,
      private readonly milestoneWatchService: MilestoneWatchService,
      private readonly actionSheetController: ActionSheetController,
      private readonly modalController: ModalController,
      private readonly zone: NgZone,
      private readonly location: Location,
      private readonly navController: NavController,
      @Optional() private readonly outlet: IonRouterOutlet,
  ) {
    this.name = this.route.snapshot.params['name']?.toLowerCase();

    // load the statsType if it exists
    const statsType = localStorage.getItem('BBTYPE');
    if (statsType !== null) this.statsType = statsType as BBType;
    localStorage.removeItem('BBTYPE');
  }

  /** The running challenges this PAX is in, with where he stands. */
  challenges: ChallengeStanding[] = [];

  private async loadChallenges() {
    try {
      this.challenges =
          await this.challengeStandingsService.getActiveStandings(this.name);
    } catch {
      // the profile stands without them
      this.challenges = [];
    }
  }

  /** His next century, when he's closing in on it. */
  outlook?: MilestoneOutlook;

  private async loadOutlook() {
    try {
      this.outlook = await this.milestoneWatchService.outlook(this.name);
    } catch {
      this.outlook = undefined;
    }
  }

  /** How close he is and where it should land, on the on-deck sheet. */
  async openOutlook() {
    if (!this.outlook) return;
    const modal = await this.modalController.create({
      component: MilestoneModalComponent,
      cssClass: 'milestone-modal',
      componentProps:
          {paxName: this.outlook.name, outlook: this.outlook, here: true},
    });
    await modal.present();
  }

  ionViewDidEnter() {
    this.loadChallenges();
    this.loadOutlook();
    this.calculatePaxStats(this.statsType);
    this.determineShowDDButton();
    this.maybeCelebrate();
  }

  ionViewWillLeave() {
    // don't let the celebration rain onto the next page
    this.confettiStop?.();
  }

  /**
   * Certain legends get confetti falling from the sky whenever anyone
   * visits their page.
   */
  private async maybeCelebrate() {
    const emojis = CONFETTI_PAX.get(this.name);
    if (!emojis) return;

    // canvas-confetti is a CJS module; grab the callable regardless of interop
    const mod: any = await import('canvas-confetti');
    const confetti = (mod.default ?? mod) as typeof import('canvas-confetti');
    const shapes = emojis.map(text => confetti.shapeFromText({text, scalar: 2}));
    const end = Date.now() + CONFETTI_DURATION_MS;
    let stopped = false;
    this.confettiStop = () => {
      stopped = true;
      confetti.reset();
    };

    const random = (min: number, max: number) =>
        Math.random() * (max - min) + min;

    // rAF loop stays outside Angular so change detection doesn't run
    // every frame
    this.zone.runOutsideAngular(() => {
      const frame = () => {
        if (stopped || Date.now() > end) return;

        // spawn emojis just below the viewport; negative gravity sends
        // them rising, flat keeps them upright instead of tumbling
        confetti({
          particleCount: 2,
          startVelocity: 0,
          ticks: 400,
          origin: {x: Math.random(), y: random(1.05, 1.15)},
          gravity: random(-1.1, -0.6),
          scalar: random(1.2, 2),
          drift: random(-0.2, 0.2),
          shapes,
          flat: true,
          disableForReducedMotion: true,
        });

        requestAnimationFrame(frame);
      };
      frame();
    });
  }

  get showCareBearGym(): boolean {
    return CARE_BEAR_PAX.has(this.name);
  }

  get isDoubleDowns(): boolean {
    return this.statsType === BBType.DOUBLEDOWN;
  }

  /** Lowercase noun for what is being counted, to drop into sentences. */
  get postNoun(): string {
    return this.isDoubleDowns ? 'double downs' : 'beatdowns';
  }

  get displayName(): string {
    return this.utilService.normalizeName(this.name);
  }

  /** The toolbar's back button is hidden on a wide window; this stands in. */
  back() {
    if (this.outlet?.canGoBack()) {
      this.location.back();
    } else {
      this.navController.navigateBack('/aos');
    }
  }

  setStatsType(type: BBType) {
    if (type === this.statsType) return;
    this.statsType = type;
    this.calculatePaxStats(type);
  }

  get allowChangeParent(): boolean {
    return !!this.stats && !!this.stats.parentLabel &&
        location.href.includes('?reset');
  }

  async calculatePaxStats(type: BBType) {
    // load the data and no-op if they have no data
    const data =
        await this.backblastService.getBackblastsForPax(this.name, type);

    // get the name of the PAX who invited them out, see if this a pax name
    const parent = await this.paxService.getParent(this.name, true);
    const parentIsPax = parent ? parent.type === PaxOrigin.PAX : false;
    const parentLabel = parent ?
        (parent.type === PaxOrigin.PAX ?
             parent.name :
             this.paxService.getOriginLabel(parent.type)) :
        '';

    // how many PAX they've invited out per the family tree
    const {directs: invited, descendants: familySize} =
        await this.paxService.getInvitedFamily(this.name);

    this.allBds = data;
    this.recentBds = data.slice(0, 10);
    if (data.length === 0) {
      return;
    }

    const aoCount = new Map<string, AoStats>();
    let qCount = 0;
    let totalPaxAsQ = 0;
    let firstQDate = undefined;
    let lastQDate = undefined;
    let firstQAo = undefined;
    let lastQAo = undefined;

    const besties = new Map<string, number>();

    for (const post of data) {
      const ao = aoCount.get(post.ao) ?? {name: post.ao, total: 0};
      ao.total++;
      aoCount.set(ao.name, ao);

      post.pax.forEach(pax => {
        if (this.name.toLowerCase() !== pax.toLowerCase()) {
          const count = besties.get(pax) ?? 0;
          besties.set(pax, count + 1);
        }
      });

      // data is date descending, so set the new first Q each time
      if (post.qs.includes(this.name)) {
        qCount++;
        totalPaxAsQ += post.pax.length - post.qs.length;  // don't include qs
        firstQDate = post.date;
        firstQAo = post.ao;

        // the first post in the list where this pax is the Q, that's their most
        // recent (or last) Q date
        if (!lastQDate) {
          lastQDate = post.date;
          lastQAo = post.ao;
        }
      }
    }

    this.favoriteAos =
        Array.from(aoCount.values()).sort((a, b) => b.total - a.total);
    const mostPosts = this.favoriteAos[0].total;
    for (const ao of this.favoriteAos) {
      ao.share = ao.total / data.length;
      ao.width = Math.max(2, (ao.total / mostPosts) * 100);
      ao.color = aoColor(ao.name);
    }

    // sort besties and pick your top one
    const sorted = Array.from(besties.entries()).sort(([, a], [, b]) => b - a);
    // someone who has only ever posted alone has no bestie
    const [bestie, bestieCount] = sorted[0] ?? [];

    // Store top 10 besties for the modal
    const topBesties =
        sorted.slice(0, 10).map(([name, count]) => ({name, count}));

    // grab some fields off the first beatdown
    const {date, ao, pax} = data[data.length - 1];

    this.stats = {
      name: this.name,
      posts: data.length,
      favoriteAo: this.favoriteAos[0].name,
      qs: qCount,
      qRate: qCount / data.length,
      firstBdDate: this.utilService.getRelativeDate(date),
      firstAo: ao,
      firstBdPax: pax,
      lastBdDate: this.utilService.getRelativeDate(data[0].date),
      lastAo: data[0].ao,
      firstQDate: this.utilService.getRelativeDate(firstQDate),
      lastQDate: this.utilService.getRelativeDate(lastQDate),
      firstQAo,
      lastQAo,
      parentLabel,
      parentIsPax,
      invited,
      familySize,
      bestie,
      bestieCount,
      paxTally: sorted.length,
      avgPaxAsQ: qCount === 0 ? 0 : totalPaxAsQ / qCount,
      topBesties,
    };

    const firstBd = data[data.length - 1];
    const lastBd = data[0];
    const firstQ = [...data].reverse().find(bd => bd.qs.includes(this.name));
    const lastQ = data.find(bd => bd.qs.includes(this.name));

    this.since = moment(firstBd.date).format('MMM YYYY');
    // a rate means nothing off a handful of posts or a couple of weeks
    const weeks = moment(lastBd.date).diff(moment(firstBd.date), 'days') / 7;
    this.perWeek = data.length >= 5 && weeks >= 2 ? data.length / weeks : 0;

    const firstLabel = type === BBType.DOUBLEDOWN ? 'First double down' :
                                                    'First beatdown';
    this.timeline = [
      this.toStep(firstLabel, firstBd),
      firstQ ? this.toStep('First Q', firstQ) :
               {label: 'First Q', pending: 'Has not been the Q yet'},
      ...(lastQ && lastQ !== firstQ ?
              [this.toStep('Most recent Q', lastQ)] :
              []),
      this.toStep('Last seen', lastBd),
    ];
    this.badges = this.buildBadges(data.length, qCount, lastBd, type);
  }

  private toStep(label: string, bd: Backblast): TimelineStep {
    const days = moment().startOf('day').diff(moment(bd.date), 'days');
    return {
      label,
      date: this.utilService.getRelativeDate(bd.date),
      // the relative date already says today, yesterday or the weekday
      ago: days >= 7 ? moment(bd.date).fromNow() : undefined,
      ao: bd.ao,
      backblastId: bd.id,
    };
  }

  /** Small flags for the hero, all read off the posts already loaded. */
  private buildBadges(
      posts: number, qs: number, lastBd: Backblast, type: BBType): Badge[] {
    const badges: Badge[] = [];
    const noun = type === BBType.DOUBLEDOWN ? 'double downs' : 'posts';

    const postMilestone = POST_MILESTONES.find(n => posts >= n);
    if (postMilestone) {
      badges.push({text: `${postMilestone}+ ${noun}`, tone: 'gold'});
    }

    const qMilestone = Q_MILESTONES.find(n => qs >= n);
    if (qMilestone) {
      badges.push({text: `${qMilestone}+ Qs`, tone: 'accent'});
    } else if (qs > 0) {
      badges.push({text: 'Has Q\'d', tone: 'accent'});
    } else {
      badges.push({text: 'Yet to Q', tone: ''});
    }

    if (type === BBType.BACKBLAST) {
      const days = moment().startOf('day').diff(moment(lastBd.date), 'days');
      badges.push(
          days <= ACTIVE_DAYS ?
              {text: 'Posting lately', tone: 'green'} :
              {text: `Last seen ${moment(lastBd.date).fromNow()}`, tone: ''});
    }

    return badges;
  }

  async determineShowDDButton() {
    const [bds, dds] = await Promise.all([
      this.backblastService.getBackblastsForPax(this.name, BBType.BACKBLAST),
      this.backblastService.getBackblastsForPax(this.name, BBType.DOUBLEDOWN),
    ]);

    this.bdCount = bds.length;
    this.ddCount = dds.length;
  }

  async getParentSuggestions() {
    // create a button for each pax name
    const pax = this.stats?.firstBdPax ?? [];
    const nameButtons =
        pax.filter(name => name !== this.name).sort().map(name => {
          const normalized = this.utilService.normalizeName(name);
          return {text: normalized, role: name, icon: 'person-sharp'};
        });

    // build up the buttons
    const buttons: ActionSheetButton[] = [
      ...nameButtons,
      {
        text: this.paxService.getOriginLabel(PaxOrigin.AT_BD),
        role: PaxOrigin.AT_BD,
        icon: 'barbell-sharp',
      },
      {
        text: this.paxService.getOriginLabel(PaxOrigin.DR_EH),
        role: PaxOrigin.DR_EH,
        icon: 'people-sharp',
      },
      {
        text: this.paxService.getOriginLabel(PaxOrigin.MOVED),
        role: PaxOrigin.MOVED,
        icon: 'home-sharp',
      },
      {
        text: this.paxService.getOriginLabel(PaxOrigin.ONLINE),
        role: PaxOrigin.ONLINE,
        icon: 'qr-code-sharp',
      },
      {
        text: 'Other PAX',
        role: 'OTHER',
        icon: 'person-sharp',
      },
    ];

    // cancel should always be the last option
    buttons.push({text: 'Cancel', role: 'CANCEL', icon: 'close-sharp'});

    // display the sheet
    const header =
        `Who was ${this.utilService.normalizeName(this.name)} invited by?`;
    const sheet = await this.actionSheetController.create({header, buttons});
    await sheet.present();

    // if a PAX name was selected, set the parent
    sheet.onWillDismiss().then(({role}) => {
      if (role === 'OTHER') {
        this.getMoreSuggestions();
      }
      // pax name
      else if (role && pax.includes(role)) {
        this.setParent(role);
      }
      // other parent option
      else if (role && this.paxService.isPaxOrigin(role)) {
        this.setParent(role);
      }
    });
  }

  async getMoreSuggestions() {
    const seenPax = new Set<string>();
    const buttons: ActionSheetButton[] = [];
    const allBds = await this.backblastService.getAllData();

    for (const bd of allBds) {
      for (const name of bd.pax) {
        if (!seenPax.has(name)) {
          const normalized = this.utilService.normalizeName(name);
          buttons.push({text: normalized, role: name, icon: 'person-sharp'});
          seenPax.add(name);
        }
      }
    }

    buttons.sort((a, b) => a.role!.localeCompare(b.role!));

    // cancel should always be the last option
    buttons.push({text: 'Cancel', role: 'CANCEL', icon: 'close-sharp'});

    // display the sheet
    const header =
        `Who was ${this.utilService.normalizeName(this.name)} invited by?`;
    const sheet = await this.actionSheetController.create({header, buttons});
    await sheet.present();

    // if a PAX name was selected, set the parent
    sheet.onWillDismiss().then(({role}) => {
      if (role !== 'CANCEL' && buttons.find(button => button.role === role)) {
        this.setParent(role!);
      }
    });
  }

  async setParent(parent: string) {
    await this.paxService.setParent(this.name, parent);
    this.calculatePaxStats(this.statsType);
  }

  async showTopBesties() {
    if (!this.stats?.topBesties) return;

    // Create and present the modal using pre-calculated top besties
    const modal = await this.modalController.create({
      component: BestiesGridComponent,
      componentProps: {besties: this.stats.topBesties, paxName: this.name},
      cssClass: 'besties-modal',
      showBackdrop: true,
      backdropDismiss: true,
      presentingElement: await this.modalController.getTop()
    });

    await modal.present();
  }
}