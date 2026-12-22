import {AfterViewInit, Component, ElementRef, NgZone, OnDestroy, ViewChild} from '@angular/core';
import {YearGridComponent} from 'src/app/components/year-grid/year-grid.component';
import {ActivatedRoute, Router} from '@angular/router';
import {ModalController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {DateRange} from 'src/app/components/date-range-picker/date-range-picker.component';
import {DayOfWeekRow} from 'src/app/components/day-of-week-heatmap/day-of-week-heatmap.component';
import {Duo, DuosGridComponent} from 'src/app/components/duos-grid/duos-grid.component';
import {QDepthRow} from 'src/app/components/q-depth-chart/q-depth-chart.component';
import {WorkoutService} from 'src/app/services/workout.service';
import {AudienceService} from 'src/app/services/audience.service';
import {AuthService} from 'src/app/services/auth.service';
import {BackblastService} from 'src/app/services/backblast.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {computeMomentum, Momentum, PaxMomentum} from 'src/app/util/momentum';
import {AoPaxStats, Backblast, BBType} from 'types';

import {canonicalAoName, CANYON_AOS, CITY_OF_TREES_AOS, HIGH_DESERT_AOS, REGION, REGION_AGNOSTIC_AOS, SETTLERS_AOS} from '../../../../constants';

/** A reference to a single beatdown, for "first BD" / "record" style rows. */
interface BdRef {
  date: string;
  relativeDate: string;
  ao: string;       // display name
  aoRoute: string;  // lowercased route segment for /ao/:name
  backblastId: string;
  count: number;  // pax count at that beatdown
}

interface AoStats {
  totalUniqueQs: number;      // count of unique qs
  totalUniquePax: number;     // count of unique pax
  totalBeatdowns: number;     // count of total beatdowns at this AO
  totalPosts: number;         // total of all beatdowns * participants
  averageAttendance: number;  // total posts / total beatdowns
  totalFngs: number;          // count of unique FNGs welcomed
  record?: BdRef;             // highest-attendance beatdown
  firstBd?: BdRef;
  lastBd?: BdRef;
  topQ?: {name: string; qs: number};
  topDuo?: Duo;  // pair of PAX that posted together the most
}

interface PopularAo {
  name: string;   // display name
  route: string;  // lowercased route segment for /ao/:name
  bds: number;
  posts: number;
  avgAttendance: number;
  share: number;  // the ranked number relative to the top AO, 0..1, for the bar
}

/** A link in the trail above the headline. */
interface Crumb {
  label: string;
  link: string;
}

type QTab = 'top'|'bottom'|'none';
type MoversTab = 'up'|'down';

/** A PAX on the momentum board, with his row already worded. */
interface Mover extends PaxMomentum {
  metric: string;
  subtext: string;
}

const REGION_SETS: Array<[REGION, Set<string>]> = [
  [REGION.CITY_OF_TREES, CITY_OF_TREES_AOS],
  [REGION.HIGH_DESERT, HIGH_DESERT_AOS],
  [REGION.SETTLERS, SETTLERS_AOS],
  [REGION.CANYON, CANYON_AOS],
];

const LIMIT = 10;
/**
 * Over all time, a PAX needs at least this many posts to rank on the
 * Top/Bottom Q lists, so a one-and-done Q at 100% and a near-stranger at 1%
 * don't bookend them. A picked date range ranks everyone who has Q'd in it.
 */
const ALL_TIME_MIN_BDS_FOR_Q_LISTS = 10;
/**
 * Posts a PAX needs before his weekly rate is ranked: a rate off a handful
 * of posts says little, and three in one week would outrank years of
 * showing up.
 */
const PER_WEEK_MIN_BDS = 10;
/**
 * A range this short (a month, the last 30 days) has too few beatdowns in it
 * for that rule: hardly anyone would rank, so everyone who posted does.
 */
const SHORT_RANGE_DAYS = 31;

/** Charts at the top of the page always reflect this lookback. */
const TRAILING_DAYS = 90;

/** The momentum section compares the last N weeks with the N before. */
const MOMENTUM_WINDOWS = [4, 13];
const DEFAULT_MOMENTUM_WEEKS = 13;
/**
 * A PAX's posts have to move by at least this much to make the momentum
 * board: one post more or fewer is a coin flip, not a trend.
 */
const MOVER_MIN_CHANGE = 2;
/** Longest either momentum list gets. */
const MOVER_LIMIT = 100;

/**
 * "Regular attender" — posted ≥ this fraction of the AO's workouts in the
 * trailing window (e.g. 1/3 ⇒ shows up at least a third of the time).
 */
const REGULAR_ATTEND_FRACTION = 1 / 3;
/**
 * "Regular Q" — led ≥ this fraction of their fair-share Qs at this AO,
 * where fair-share = workouts / # of regular attenders.
 *
 * 1/2 means "led at least half what they'd lead if everyone Q'd equally".
 */
const REGULAR_Q_FAIR_SHARE_FRACTION = 1 / 2;

/** The controls the pinned bar can carry, in page order. */
type BarFace = 'range'|'momentum'|'year'|'none';
const BAR_FACES: BarFace[] = ['range', 'momentum', 'year'];

@Component({
  selector: 'app-ao',
  templateUrl: './ao.page.html',
  styleUrls: ['./ao.page.scss'],
})
export class AoPage implements AfterViewInit, OnDestroy {
  @ViewChild('pageHead') pageHead?: ElementRef<HTMLElement>;
  /** The page head, and its date range, have scrolled out of sight. */
  headGone = false;
  private headWatch?: IntersectionObserver;

  @ViewChild('content', {read: ElementRef}) content?: ElementRef<HTMLElement>;
  @ViewChild('yearGrid') yearGrid?: YearGridComponent;
  /**
   * What the pinned bar is steering right now: the date range while the
   * numbers and boards are in view, then each later section's own control.
   * 'none' once the page is past everything that has one.
   */
  barFace: BarFace = 'range';
  /** The last face shown, kept while the bar slides away on 'none'. */
  shownFace: Exclude<BarFace, 'none'> = 'range';
  private scrollEl?: HTMLElement;
  private scrollTick = 0;
  private readonly onScroll = () => {
    if (this.scrollTick) return;
    this.scrollTick = requestAnimationFrame(() => {
      this.scrollTick = 0;
      this.pickBarFace();
    });
  };

  name: string;
  displayName: string;
  limit = LIMIT;

  // page head: the big name, the trail back up, and what kind of page this is
  headline = '';
  crumbs: Crumb[] = [];
  scopeLabel = '';
  rangeLabel = 'All time';

  // which of the three Q lists the Q board is showing
  qTab: QTab = 'top';
  readonly qTabs: Array<{key: QTab; label: string}> = [
    {key: 'top', label: 'Top'},
    {key: 'bottom', label: 'Bottom'},
    {key: 'none', label: 'Never'},
  ];

  selectedRange: DateRange = {startDate: null, endDate: null};

  aoStats?: AoStats;
  paxStats?: AoPaxStats[];

  // unfiltered BDs for the year grid (attendance heatmap), like the PAX page
  yearGridBds?: Backblast[];

  // top pairs of PAX that post together, for the Dynamic Duos modal
  topDuos: Duo[] = [];

  // AOs ranked by total BDs — shown when this page spans multiple AOs
  popularAos: PopularAo[] = [];
  showMorePopularAos = false;
  /** Rank the AOs by posts (the default) or by how many beatdowns they held. */
  popularAosBy: 'posts'|'bds'|'avg' = 'posts';

  leaderboard: AoPaxStats[] = [];
  topQs: AoPaxStats[] = [];
  bottomQs: AoPaxStats[] = [];
  noQs: AoPaxStats[] = [];
  /** Posts a PAX needs to rank on Top/Bottom Qs (1 = everyone who has Q'd). */
  qListMinBds = ALL_TIME_MIN_BDS_FOR_Q_LISTS;

  showMoreLeaderboard = false;
  showMoreQs = false;
  bbType: BBType;

  // Toggle states for leaderboard views
  leaderboardViewByBdsPerWeek =
      false;                      // false = Total BDs, true = BDs per week
  topQsViewByPercentage = false;  // false = Total BDs (Qd), true = Percentage
  bottomQsViewByPercentage =
      false;                 // false = Total BDs (Qd), true = Percentage
  noQsViewByLastBd = false;  // false = Total BDs, true = Last BD

  recentBds?: Backblast[];

  // Trailing-90-day region/AO snapshot — independent of the date range picker
  qDepthRows: QDepthRow[] = [];
  dowRows: DayOfWeekRow[] = [];

  // Momentum: the last N weeks against the N before. Like the snapshot
  // charts, it looks back from today whatever range is picked.
  momentum?: Momentum;
  momentumWeeks = DEFAULT_MOMENTUM_WEEKS;
  readonly momentumWindows = MOMENTUM_WINDOWS;
  /** Rank the AOs' momentum by posts or by PAX per beatdown. */
  aoMomentumBy: 'posts'|'avg' = 'posts';
  moversTab: MoversTab = 'up';
  readonly moversTabs: Array<{key: MoversTab; label: string}> = [
    {key: 'up', label: 'Heating up'},
    {key: 'down', label: 'Cooling off'},
  ];
  heatingUp: Mover[] = [];
  coolingOff: Mover[] = [];
  showMoreMovers = false;
  readonly moverMinChange = MOVER_MIN_CHANGE;
  /** The unfiltered history the momentum is worked out from. */
  private momentumBds: Backblast[] = [];
  /** Every AO's history: a convergence elsewhere explains a day off here. */
  private everyAoBds: Backblast[] = [];

  // Precomputed properties instead of getters
  all = false;
  /** Posts a PAX needs before his weekly rate is ranked: 1 in a short range. */
  perWeekMinBds = PER_WEEK_MIN_BDS;

  bbShort = '';
  bbSingular = '';
  bbPlural = '';
  isRegion = false;
  multiAo = false;  // page spans multiple AOs (region or all)

  /**
   * A single AO has two views: Details (when and where it meets, for a man
   * deciding whether to post) and Stats (everything it has logged).
   */
  view: 'details'|'stats' = 'stats';
  /** This is one AO, so it may have details; false for regions and DDs. */
  readonly oneAo: boolean;
  /** The AO is on the workout list, so there are details to show. */
  hasDetails = false;
  /**
   * A guest in the installed app: he gets the details and nothing else.
   * The numbers mean little to a man who hasn't posted.
   */
  detailsOnly = false;
  guest = false;
  /**
   * We know who this is. False until we're sure, so what's only for a PAX
   * (Kotter, the way to the stats) appears once and never has to be pulled.
   */
  known = false;

  constructor(
      public readonly utilService: UtilService,
      private readonly route: ActivatedRoute,
      private readonly router: Router,
      private readonly backblastService: BackblastService,
      private readonly paxService: PaxService,
      private readonly authService: AuthService,
      private readonly toastController: ToastController,
      private readonly modalController: ModalController,
      private readonly zone: NgZone,
      private readonly audience: AudienceService,
      private readonly workoutService: WorkoutService,
  ) {
    // a link may carry the scraper's spelling ("camel's back"): resolve it
    // to the backblast AO name the stats are keyed on
    this.name = canonicalAoName(this.route.snapshot.params['name'] ?? '');
    this.displayName = this.utilService.normalizeName(this.name);
    this.bbType = window.location.href.includes('/dd/') ? BBType.DOUBLEDOWN :
                                                          BBType.BACKBLAST;
    this.updateBBProperties();
    this.all = this.name === 'all';
    this.isRegion = window.location.href.includes('/region/');
    this.multiAo = this.all || this.isRegion;
    this.oneAo = !this.multiAo && this.bbType === BBType.BACKBLAST;
    // open on the right one, so the other never flashes by
    this.view = this.oneAo && this.route.snapshot.data?.['view'] !== 'stats' ?
        'details' :
        'stats';
    this.buildHead();
  }

  /**
   * An AO that still meets opens on its details: when, where and what's
   * next. Its stats are a step past that, at /ao/<name>/stats. A man who
   * hasn't joined us yet gets the details there too: the numbers aren't
   * for him.
   */
  private async pickView() {
    const known = await this.audience.isKnown();
    this.guest = !known;
    this.known = known;
    this.detailsOnly = this.oneAo && !known && this.audience.installed;
    if (!this.oneAo) {
      this.view = 'stats';
      return;
    }
    try {
      const workouts = await this.workoutService.getAllData();
      this.hasDetails = workouts.some(
          workout => this.workoutService.aoKey(workout) === this.name);
    } catch (e) {
      this.hasDetails = false;
    }
    const asked = this.route.snapshot.data?.['view'];
    this.view = this.hasDetails && (asked !== 'stats' || this.detailsOnly) ?
        'details' :
        'stats';
  }

  /** The workout list doesn't have this AO (retired, say): stats only. */
  onDetailsFound(found: boolean) {
    if (found) return;
    this.hasDetails = false;
    this.view = 'stats';
  }

  /** Where back goes when the page was opened cold. */
  get backHref(): string {
    if (this.view === 'details') return this.known ? '/tomorrow' : '/find';
    return this.oneAo && this.hasDetails ? this.detailsRoute : '/aos';
  }

  /** Headline, breadcrumb trail and scope tag for the page head. */
  private buildHead() {
    const dd = this.bbType === BBType.DOUBLEDOWN;
    this.crumbs = [{label: 'Stats', link: '/aos'}];
    if (this.all) {
      this.headline = dd ? 'All double downs' : 'All of Boise';
      this.scopeLabel = dd ? 'Double downs' : 'Every AO';
      return;
    }
    this.headline = this.displayName;
    if (this.isRegion) {
      this.scopeLabel = 'Region';
      return;
    }
    const region = REGION_SETS.find(([, aos]) => aos.has(this.name));
    if (region && !REGION_AGNOSTIC_AOS.has(this.name)) {
      this.crumbs.push({
        label: this.utilService.normalizeName(region[0]),
        link: `/region/${region[0]}`,
      });
    }
    this.scopeLabel = dd ? 'Double downs' : 'AO';
  }

  /** The picked range in words, for the line under the headline. */
  private describeRange(range: DateRange): string {
    if (!range.startDate && !range.endDate) return 'All time';
    const start = range.startDate ? moment(range.startDate) : null;
    const end = range.endDate ? moment(range.endDate) : null;
    if (start && end) {
      const sameYear = start.year() === end.year();
      return `${start.format(sameYear ? 'MMM D' : 'MMM D, YYYY')} \u2013 ${
          end.format('MMM D, YYYY')}`;
    }
    return start ? `Since ${start.format('MMM D, YYYY')}` :
                   `Through ${end!.format('MMM D, YYYY')}`;
  }

  /** Leaderboard rows are real links; this only carries the BD/DD choice over. */
  rememberBbType() {
    localStorage.setItem('BBTYPE', this.bbType);
  }

  setQTab(tab: QTab) {
    this.qTab = tab;
    this.showMoreQs = false;
  }

  /** The list behind the picked Q board tab. */
  get qList(): AoPaxStats[] {
    return this.qTab === 'top' ? this.topQs :
        this.qTab === 'bottom' ? this.bottomQs : this.noQs;
  }

  trackByName(_: number, pax: {name: string}) {
    return pax.name;
  }

  setMoversTab(tab: MoversTab) {
    this.moversTab = tab;
    this.showMoreMovers = false;
  }

  /** The list behind the picked momentum tab. */
  get movers(): Mover[] {
    return this.moversTab === 'up' ? this.heatingUp : this.coolingOff;
  }

  setMomentumWeeks(weeks: number) {
    if (weeks === this.momentumWeeks) return;
    this.momentumWeeks = weeks;
    this.showMoreMovers = false;
    this.buildMomentum();
  }

  /**
   * Works out the momentum section: the weekly trend, each AO's change and
   * each PAX's change, the last N weeks against the N before.
   */
  private buildMomentum() {
    const weeks = this.momentumWeeks;
    const momentum = computeMomentum(this.momentumBds, {
      windowWeeks: weeks,
      everyAo: this.everyAoBds,
      aoName: ao => this.utilService.normalizeName(ao),
      // an AO every region shares would skew a comparison between AOs
      skipAo: ao => this.multiAo && REGION_AGNOSTIC_AOS.has(ao.toLowerCase()),
    });
    this.momentum = momentum;

    const word = (pax: PaxMomentum): Mover => ({
      ...pax,
      metric: `${pax.delta > 0 ? '+' : '\u2212'}${Math.abs(pax.delta)}`,
      subtext: pax.isNew ?
          `New in the last ${weeks} weeks \u00b7 ${pax.now} ${
              pax.now === 1 ? 'post' : 'posts'}` :
          `${pax.before} \u2192 ${pax.now} posts`,
    });
    this.heatingUp = momentum.pax.filter(pax => pax.delta >= MOVER_MIN_CHANGE)
                         .sort((a, b) => b.delta - a.delta || b.now - a.now)
                         .slice(0, MOVER_LIMIT)
                         .map(word);
    this.coolingOff =
        momentum.pax.filter(pax => pax.delta <= -MOVER_MIN_CHANGE)
            .sort((a, b) => a.delta - b.delta || b.before - a.before)
            .slice(0, MOVER_LIMIT)
            .map(word);
  }

  get detailsRoute(): string {
    return `/ao/${this.name}`;
  }

  get kotterRoute(): string {
    return this.isRegion ? `/region/${this.name}/kotter` : `/ao/${this.name}/kotter`;
  }

  private updateBBProperties() {
    this.bbShort = this.bbType === BBType.BACKBLAST ? 'BD' : 'DD';
    this.bbSingular =
        this.bbType === BBType.BACKBLAST ? 'beatdown' : 'double down';
    this.bbPlural =
        this.bbType === BBType.BACKBLAST ? 'beatdowns' : 'double downs';
  }

  ngAfterViewInit() {
    const head = this.pageHead?.nativeElement;
    if (!head || typeof IntersectionObserver === 'undefined') return;
    this.headWatch = new IntersectionObserver(([entry]) => {
      // a page left behind in the stack reports nothing in view: leave it be
      if (!entry.rootBounds || !head.offsetParent) return;
      this.zone.run(() => this.headGone = !entry.isIntersecting);
    });
    this.headWatch.observe(head);
    this.watchScroll();
  }

  /** Follows the scroll, outside Angular: it only speaks up on a change. */
  private async watchScroll() {
    const content = this.content?.nativeElement as any;
    if (!content) return;
    // the element may not have grown its methods yet this early
    await content.componentOnReady?.();
    if (!content.getScrollElement) return;
    this.scrollEl = await content.getScrollElement();
    this.zone.runOutsideAngular(
        () => this.scrollEl?.addEventListener(
            'scroll', this.onScroll, {passive: true}));
  }

  /**
   * The bar belongs to the last marked section whose top has reached it.
   * Sections are marked in the template with data-zone.
   */
  private pickBarFace() {
    const scroller = this.scrollEl;
    if (!scroller) return;
    // the bar's own bottom edge, give or take: where one section takes over
    const line = scroller.getBoundingClientRect().top + 76;
    let face: BarFace = 'range';
    // the scroller lives in ion-content's shadow; the sections are slotted
    // into the element itself
    const host = this.content?.nativeElement ?? scroller;
    host.querySelectorAll<HTMLElement>('[data-zone]').forEach(el => {
      if (!el.offsetParent) return;
      if (el.getBoundingClientRect().top <= line) {
        face = el.dataset['zone'] as BarFace;
      }
    });
    if (face === this.barFace) return;
    this.zone.run(() => {
      this.barFace = face;
      if (face !== 'none') this.shownFace = face;
    });
  }

  /** Where a face sits: in the bar, pushed out above, or waiting below. */
  faceState(face: Exclude<BarFace, 'none'>): string {
    const at = BAR_FACES.indexOf(face), on = BAR_FACES.indexOf(this.shownFace);
    return at === on ? 'on' : at < on ? 'above' : 'below';
  }

  get barFaceLabel(): string {
    return this.shownFace === 'range' ? 'Date range' :
        this.shownFace === 'momentum' ? 'Momentum weeks' : 'Attendance year';
  }

  ngOnDestroy() {
    this.headWatch?.disconnect();
    this.scrollEl?.removeEventListener('scroll', this.onScroll);
    if (this.scrollTick) cancelAnimationFrame(this.scrollTick);
  }

  async ionViewDidEnter() {
    await this.pickView();
    // Check if this is an email link sign-in
    await this.handleEmailLinkSignIn();
    this.calculateStats(this.selectedRange);
  }

  private async handleEmailLinkSignIn() {
    if (this.authService.isSignInWithEmailLink()) {
      try {
        await this.authService.signInWithEmailLink();
        const toast = await this.toastController.create({
          message: 'Successfully signed in!',
          duration: 3000,
          color: 'success',
          position: 'top',
        });
        await toast.present();
        // Clean up the URL by removing the query parameters
        this.router.navigate([], {
          relativeTo: this.route,
          queryParams: {},
          replaceUrl: true,
        });
      } catch (error: any) {
        const toast = await this.toastController.create({
          message: error.message || 'Failed to sign in. Please try again.',
          duration: 5000,
          color: 'danger',
          position: 'top',
        });
        await toast.present();
      }
    }
  }

  onDateRangeChange(range: DateRange) {
    this.selectedRange = range;
    this.rangeLabel = this.describeRange(range);
    this.calculateStats(range);
  }

  async calculateStats(range: DateRange) {
    // reset the data if the range changed
    const rangeChanged = range.startDate !== this.selectedRange.startDate ||
        range.endDate !== this.selectedRange.endDate;
    if (rangeChanged) {
      this.reset();
    }

    const allData = this.all ?
        await this.backblastService.getAllData(this.bbType) :
        await this.backblastService.getBackblastsForAo(this.name, this.bbType);
    this.everyAoBds = this.all ?
        allData :
        await this.backblastService.getAllData(this.bbType);

    // the year grid always shows the unfiltered history (it has its own
    // year navigation), just like the PAX page
    this.yearGridBds = allData;

    // sort the data by date ascending
    const data: Backblast[] = [];
    for (const backblast of allData) {
      // handle filtering by date range
      if (range.startDate || range.endDate) {
        const backblastDate = moment(backblast.date);

        if (range.startDate) {
          const startDate = moment(range.startDate);
          if (backblastDate.isBefore(startDate, 'day')) {
            continue;
          }
        }

        if (range.endDate) {
          const endDate = moment(range.endDate);
          if (backblastDate.isAfter(endDate, 'day')) {
            continue;
          }
        }
      }
      data.unshift(backblast);
    }

    // If there's no data after filtering, set empty stats and return
    if (data.length === 0) {
      this.aoStats = this.newAoStats();
      this.paxStats = [];
      this.leaderboard = [];
      this.topQs = [];
      this.bottomQs = [];
      this.noQs = [];
      this.recentBds = [];
      // Snapshot charts use the unfiltered allData (trailing 90 days), so
      // they may still render even when the picked range is empty.
      this.computeTrailingSnapshots(allData);
      return;
    }

    const statsMap = new Map<string, AoPaxStats>();
    const uniqueQs = new Set<string>();
    const uniquePax = new Set<string>();
    const uniqueFngs = new Set<string>();
    const duoMap = new Map<string, Duo>();
    const aoTotals = new Map<string, PopularAo&{posts: number}>();
    const aoStats = this.newAoStats();

    for (const backblast of data) {
      // update AO stats for this beatdown
      aoStats.totalBeatdowns++;
      aoStats.totalPosts += backblast.pax.length;

      // track the highest-attendance beatdown
      if (!aoStats.record || backblast.pax.length > aoStats.record.count) {
        aoStats.record = this.toBdRef(backblast);
      }

      // tally FNGs welcomed
      for (const fng of backblast.fngs ?? []) {
        uniqueFngs.add(fng.toLowerCase());
      }

      // per-AO totals for the Most Popular AOs card
      const aoName = this.utilService.normalizeName(backblast.ao);
      const aoEntry = aoTotals.get(aoName) ?? {
        name: aoName,
        route: backblast.ao.trim().toLowerCase(),
        bds: 0,
        posts: 0,
        avgAttendance: 0,
        share: 0,
      };
      aoEntry.bds++;
      aoEntry.posts += backblast.pax.length;
      aoTotals.set(aoName, aoEntry);

      // count every pair of PAX that posted together (dynamic duos)
      for (let i = 0; i < backblast.pax.length; i++) {
        for (let j = i + 1; j < backblast.pax.length; j++) {
          const [name1, name2] = [backblast.pax[i], backblast.pax[j]];
          const key = [name1.toLowerCase(), name2.toLowerCase()].sort().join('|');
          const duo = duoMap.get(key) ?? {name1, name2, count: 0};
          duo.count++;
          duoMap.set(key, duo);
        }
      }

      for (const name of backblast.pax) {
        // update this HIM's stats
        const stats = statsMap.get(name) ?? this.newPaxStats(name, backblast);
        stats.parent = await this.paxService.getParent(name);
        stats.lastBdDate = backblast.date;
        stats.bds++;

        // save their Q stats as well if applicable
        if (backblast.qs.includes(name)) {
          uniqueQs.add(name);
          stats.qs++;
          stats.lastQDate = backblast.date;

          if (!stats.firstQDate) {
            stats.firstQDate = backblast.date;
          }
        }
        stats.qRate = stats.qs / stats.bds;
        statsMap.set(name, stats);
        uniquePax.add(name);
      }
    }

    // update aggregate AO stats
    aoStats.totalUniqueQs = uniqueQs.size;
    aoStats.totalUniquePax = uniquePax.size;
    aoStats.averageAttendance = aoStats.totalPosts / aoStats.totalBeatdowns;
    aoStats.totalFngs = uniqueFngs.size;

    // data is date ascending at this point
    aoStats.firstBd = this.toBdRef(data[0]);
    aoStats.lastBd = this.toBdRef(data[data.length - 1]);

    // the PAX with the most Qs here
    for (const pax of statsMap.values()) {
      if (pax.qs > 0 && (!aoStats.topQ || pax.qs > aoStats.topQ.qs)) {
        aoStats.topQ = {name: pax.name, qs: pax.qs};
      }
    }

    // top pairs of PAX that post together
    this.topDuos = Array.from(duoMap.values())
                       .sort((a, b) => b.count - a.count)
                       .slice(0, 10);
    aoStats.topDuo = this.topDuos[0];

    // only rendered when this page spans more than one AO
    this.popularAos = Array.from(aoTotals.values())
                          .map(ao => ({
                                 ...ao,
                                 avgAttendance: ao.posts / ao.bds,
                                 share: 0,
                               }));
    this.rankPopularAos();

    // spin off some other stats
    this.aoStats = aoStats;
    const paxStatsArray = Array.from(statsMap.values());
    this.paxStats = location.href.includes('?parentless') ?
        paxStatsArray.filter(pax => !pax.parent) :
        paxStatsArray;
    // a range that runs past today has only had the days up to today
    const lastDay = moment.min(
        moment(range.endDate ?? undefined).startOf('day'),
        moment().startOf('day'));
    const rangeDays = range.startDate ?
        lastDay.diff(moment(range.startDate).startOf('day'), 'days') + 1 :
        Infinity;
    const shortRange = rangeDays <= SHORT_RANGE_DAYS;
    this.perWeekMinBds = shortRange ? 1 : PER_WEEK_MIN_BDS;
    this.calculatePaxBdsPerWeek(
        shortRange ? Math.max(1, Math.ceil(rangeDays / 7)) : undefined);
    this.qListMinBds = range.startDate || range.endDate ?
        1 :
        ALL_TIME_MIN_BDS_FOR_Q_LISTS;
    this.calculateQsCards();

    // after everything renders, then set recent BDs for the grid. It gets the
    // whole history and caps what it renders, so its day-of-week pills can
    // reach past the latest few.
    setTimeout(() => {
      this.recentBds = allData;
    }, 500);

    // Charts always show trailing-90-day snapshot, independent of the date
    // range picker (subtitle is fixed as "trailing 90 days").
    this.computeTrailingSnapshots(allData);
  }

  /**
   * Computes the Q-depth and day-of-week aggregates over the trailing 90 days
   * for whatever AOs are scoped to this page (region, single AO, or all).
   */
  private computeTrailingSnapshots(allData: Backblast[]): void {
    this.momentumBds = allData;
    this.buildMomentum();

    const cutoff = moment().subtract(TRAILING_DAYS, 'days').startOf('day');
    const recent =
        allData.filter(bb => moment(bb.date).isSameOrAfter(cutoff, 'day'));

    interface PerAo {
      bdsCount: number;
      /** First-seen `backblast.ao` lowercased — matches `/ao/:name` resolution. */
      routeSegment: string;
      // pax name → posts/Qs at this AO in window
      pax: Map<string, {posts: number; qs: number}>;
      // dayIndex 0..6 → {paxSum, bdsCount}
      dowSum: Array<{paxSum: number; bds: number}>;
    }

    const byAo = new Map<string, PerAo>();

    // Region-agnostic AOs (e.g. Black Ops) are excluded from per-AO charts
    // when the page scope is broader than a single AO — they would skew the
    // comparison. On a single-AO page we keep the AO's own data.
    const filterAgnostic = this.all || this.isRegion;

    for (const bb of recent) {
      if (filterAgnostic && REGION_AGNOSTIC_AOS.has(bb.ao.toLowerCase())) {
        continue;
      }
      const aoKey = this.utilService.normalizeName(bb.ao);
      let entry = byAo.get(aoKey);
      if (!entry) {
        entry = {
          bdsCount: 0,
          routeSegment: bb.ao.trim().toLowerCase(),
          pax: new Map(),
          dowSum: Array.from({length: 7}, () => ({paxSum: 0, bds: 0})),
        };
        byAo.set(aoKey, entry);
      }
      entry.bdsCount++;
      const qSet = new Set(bb.qs ?? []);
      for (const name of bb.pax ?? []) {
        const stat = entry.pax.get(name) ?? {posts: 0, qs: 0};
        stat.posts++;
        if (qSet.has(name)) stat.qs++;
        entry.pax.set(name, stat);
      }
      const dow = moment(bb.date).day();  // 0..6 (Sun..Sat)
      entry.dowSum[dow].paxSum += (bb.pax ?? []).length;
      entry.dowSum[dow].bds++;
    }

    const qDepth: QDepthRow[] = [];
    const dow: DayOfWeekRow[] = [];

    for (const [ao, entry] of byAo) {
      if (entry.bdsCount === 0) continue;
      const W = entry.bdsCount;

      // Pass 1: AO-relative "regular attender" threshold.
      const regularPostsCutoff = Math.max(1, Math.ceil(W * REGULAR_ATTEND_FRACTION));
      const regulars: Array<{posts: number; qs: number}> = [];
      for (const stat of entry.pax.values()) {
        if (stat.posts >= regularPostsCutoff) regulars.push(stat);
      }

      // Pass 2: "regular Q" cutoff = ceil(fairShare * fraction).
      // Fair share = workouts / number of regulars. Floor of 1 — even at
      // very low fair share, a regular Q must have led at least once.
      const regularsCount = regulars.length;
      const fairShare = regularsCount > 0 ? W / regularsCount : 0;
      const regularQsCutoff =
          Math.max(1, Math.ceil(fairShare * REGULAR_Q_FAIR_SHARE_FRACTION));
      const regularQsCount = regulars.filter(r => r.qs >= regularQsCutoff).length;

      const rate = regularsCount > 0 ? regularQsCount / regularsCount : 0;

      qDepth.push({
        ao,
        aoRoute: entry.routeSegment,
        workouts: W,
        regularAttenders: regularsCount,
        regularQs: regularQsCount,
        regularQCutoff: regularQsCutoff,
        rate,
      });
      dow.push({
        ao,
        aoRoute: entry.routeSegment,
        averages: entry.dowSum.map(
            d => (d.bds > 0 ? d.paxSum / d.bds : null)),
      });
    }

    this.qDepthRows = qDepth;
    this.dowRows = dow;
  }

  /**
   * Each man's posts per week, over the weeks between his first post and
   * his last. With `rangeWeeks`, over that many weeks for everyone instead:
   * in a short range every man ranks, and two posts in one week shouldn't
   * put a visitor above the man who was there all month.
   */
  calculatePaxBdsPerWeek(rangeWeeks?: number) {
    this.paxStats?.forEach(stats => {
      // calculate bds per week
      if (rangeWeeks) {
        stats.bdsPerWeek = stats.bds / rangeWeeks;
      } else if (stats.firstBdDate === stats.lastBdDate) {
        stats.bdsPerWeek = 1;
      } else {
        const startMoment = moment(stats.firstBdDate);
        const days = moment(stats.lastBdDate).diff(startMoment, 'days') + 1;

        // ceiling the days / 7 to get the number of weeks in the range
        // if we don't do this, the bds divided by the duration can make it look
        // like the PAX were able to attend more BDs that were offered
        // i.e. if you attend Tue/Thu that's 2 beatdowns in 3 days, we should
        // show 2 BDs per week and not extrapolate the daily BD rate to the
        // whole week making it (2/3)*7 -> 4.66
        stats.bdsPerWeek = stats.bds / Math.ceil(days / 7);
      }
    });
  }

  calculateQsCards() {
    const noQs: AoPaxStats[] = [];
    const hasQd: AoPaxStats[] = [];
    for (const pax of this.paxStats ?? []) {
      if (pax.qs > 0) {
        hasQd.push(pax);
      } else {
        // Precompute relative date for noQs items
        const paxWithDate: AoPaxStats = {
          ...pax,
          lastBdRelativeDate: pax.lastBdDate ?
              this.utilService.getRelativeDate(pax.lastBdDate) :
              undefined,
        };
        noQs.push(paxWithDate);
      }
    }

    // Sort noQs based on toggle state with fallback sorting
    if (this.noQsViewByLastBd) {
      // Sort by last BD date (most recent first), fallback to total BDs
      this.noQs = noQs.sort((a, b) => {
        if (!a.lastBdDate && !b.lastBdDate) {
          return b.bds - a.bds;  // Fallback to BDs
        }
        if (!a.lastBdDate) return 1;
        if (!b.lastBdDate) return -1;
        const dateDiff =
            moment(b.lastBdDate).valueOf() - moment(a.lastBdDate).valueOf();
        if (dateDiff === 0) {
          return b.bds - a.bds;  // Same date, fallback to BDs
        }
        return dateDiff;
      });
    } else {
      // Sort by total BDs (default), fallback to last BD date
      this.noQs = noQs.sort((a, b) => {
        if (b.bds === a.bds) {
          // Same BDs, fallback to most recent last BD
          if (!a.lastBdDate && !b.lastBdDate) return 0;
          if (!a.lastBdDate) return 1;
          if (!b.lastBdDate) return -1;
          return moment(b.lastBdDate).valueOf() -
              moment(a.lastBdDate).valueOf();
        }
        return b.bds - a.bds;
      });
    }

    // Over all time only PAX with enough posts rank on the Top/Bottom Q lists;
    // everyone who has Q'd still counts on the leaderboard below.
    const rankedQs = hasQd.filter(pax => pax.bds >= this.qListMinBds);

    // Sort Top Qs based on toggle state - always descending (highest first)
    if (this.topQsViewByPercentage) {
      // Sort by percentage descending, fallback to total Qs descending
      this.topQs = [...rankedQs].sort((a, b) => {
        if (b.qRate === a.qRate) {
          return b.qs - a.qs;  // Same percentage, fallback to total Qs
        }
        return b.qRate - a.qRate;
      });
    } else {
      // Sort by total Qs descending, fallback to percentage descending
      this.topQs = [...rankedQs].sort((a, b) => {
        if (b.qs === a.qs) {
          return b.qRate - a.qRate;  // Same Qs, fallback to percentage
        }
        return b.qs - a.qs;
      });
    }

    // Sort Bottom Qs based on toggle state - always ascending (lowest first)
    if (this.bottomQsViewByPercentage) {
      // Sort by percentage ascending, fallback to total Qs ascending
      this.bottomQs = [...rankedQs].sort((a, b) => {
        if (a.qRate === b.qRate) {
          return a.qs - b.qs;  // Same percentage, fallback to total Qs
        }
        return a.qRate - b.qRate;
      });
    } else {
      // Sort by total Qs ascending, fallback to percentage ascending
      this.bottomQs = [...rankedQs].sort((a, b) => {
        if (a.qs === b.qs) {
          return a.qRate - b.qRate;  // Same Qs, fallback to percentage
        }
        return a.qs - b.qs;
      });
    }

    // leaderboard is sorted by highest # of bds attended, with tie breaks on
    // the highest bds per week, or by bds per week if toggle is on
    if (this.leaderboardViewByBdsPerWeek) {
      const regulars = [...noQs, ...hasQd].filter(
          pax => pax.bds >= this.perWeekMinBds);
      this.leaderboard = regulars.sort((a, b) => {
        if (b.bdsPerWeek === a.bdsPerWeek) {
          return b.bds - a.bds;
        } else {
          return b.bdsPerWeek - a.bdsPerWeek;
        }
      });
    } else {
      this.leaderboard = [...noQs, ...hasQd].sort((a, b) => {
        if (b.bds === a.bds) {
          return b.bdsPerWeek - a.bdsPerWeek;
        } else {
          return b.bds - a.bds;
        }
      });
    }
  }

  private reset() {
    delete this.aoStats;
    delete this.paxStats;

    this.leaderboard = [];
    this.topQs = [];
    this.bottomQs = [];
    this.noQs = [];
    this.qDepthRows = [];
    this.dowRows = [];
    this.topDuos = [];
    this.popularAos = [];

    this.showMoreLeaderboard = false;
    this.showMoreQs = false;
    this.showMorePopularAos = false;

    // Reset toggle states
    this.leaderboardViewByBdsPerWeek = false;
    this.topQsViewByPercentage = false;
    this.bottomQsViewByPercentage = false;
    this.noQsViewByLastBd = false;
  }

  /** Most AOs meet about as often, so posts tell them apart better. */
  rankPopularAos(by = this.popularAosBy) {
    this.popularAosBy = by;
    const of = (ao: PopularAo) => by === 'avg' ? ao.avgAttendance : ao[by];
    const most = Math.max(1, ...this.popularAos.map(of));
    this.popularAos = this.popularAos
                          .map(ao => ({...ao, share: of(ao) / most}))
                          .sort((a, b) => of(b) - of(a) || b.posts - a.posts);
  }

  toggleLeaderboardView() {
    this.leaderboardViewByBdsPerWeek = !this.leaderboardViewByBdsPerWeek;
    this.calculateQsCards();
  }

  toggleTopQsView() {
    this.topQsViewByPercentage = !this.topQsViewByPercentage;
    this.calculateQsCards();
  }

  toggleBottomQsView() {
    this.bottomQsViewByPercentage = !this.bottomQsViewByPercentage;
    this.calculateQsCards();
  }

  toggleNoQsView() {
    this.noQsViewByLastBd = !this.noQsViewByLastBd;
    this.calculateQsCards();
  }

  async showTopDuos() {
    if (this.topDuos.length === 0) return;

    const modal = await this.modalController.create({
      component: DuosGridComponent,
      componentProps: {
        duos: this.topDuos,
        title: `${this.displayName} Dynamic Duos`,
        bbShort: this.bbShort,
      },
      cssClass: 'besties-modal',
      showBackdrop: true,
      backdropDismiss: true,
      presentingElement: await this.modalController.getTop(),
    });

    await modal.present();
  }

  private toBdRef(backblast: Backblast): BdRef {
    return {
      date: backblast.date,
      relativeDate: this.utilService.getRelativeDate(backblast.date),
      ao: this.utilService.normalizeName(backblast.ao),
      aoRoute: backblast.ao.trim().toLowerCase(),
      backblastId: backblast.id,
      count: backblast.pax.length,
    };
  }

  private newAoStats(): AoStats {
    return {
      totalUniqueQs: 0,
      totalBeatdowns: 0,
      totalPosts: 0,
      totalUniquePax: 0,
      averageAttendance: 0,
      totalFngs: 0,
    };
  }

  private newPaxStats(name: string, backblast: Backblast): AoPaxStats {
    return {
      name,
      bds: 0,
      qs: 0,
      qRate: 0,
      bdsPerWeek: 0,
      firstBdDate: backblast.date,
      lastBdDate: backblast.date,
    };
  }
}
