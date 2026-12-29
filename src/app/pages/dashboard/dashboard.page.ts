import {Component, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {Router} from '@angular/router';
import {IonInfiniteScroll, ModalController} from '@ionic/angular';
import * as moment from 'moment';
import {firstValueFrom, Subscription} from 'rxjs';
import {MilestoneModalComponent} from 'src/app/components/milestone-modal/milestone-modal.component';
import {MILESTONE_STEP, MilestoneService} from 'src/app/services/milestone.service';
import {ACTIVE_DAYS, MilestoneWatchService, PACE_DAYS, WATCH_WINDOW} from 'src/app/services/milestone-watch.service';
import {AuthService} from 'src/app/services/auth.service';
import {goToSignIn} from 'src/app/util/sign-in';
import {BackblastService} from 'src/app/services/backblast.service';
import {ChallengeStanding, ChallengeStandingsService} from 'src/app/services/challenge-standings.service';
import {ChallengesService} from 'src/app/services/challenges.service';
import {CurrentPaxService, MyAo} from 'src/app/services/current-pax.service';
import {EventsService, soonLabel, timeLabel} from 'src/app/services/events.service';
import {PaxService} from 'src/app/services/pax.service';
import {PreblastHcService} from 'src/app/services/preblast-hc.service';
import {QService} from 'src/app/services/q.service';
import {QClaimService} from 'src/app/services/q-claim.service';
import {UpcomingBd, UpcomingBdService, UpcomingDay} from 'src/app/services/upcoming-bd.service';
import {UtilService} from 'src/app/services/util.service';
import {Backblast, BBType, Challenge, ChallengeMetric, Pax, PaxOrigin} from 'types';

const PAGE_SIZE = 30;

/** Window for "accelerating families" (new PAX brought out). */
const FAMILY_DAYS = 90;
/** How far ahead to look for open Q slots at the viewer's AOs. */
const OPEN_SLOT_DAYS = 7;
/** How many open slots / recent backblasts to show on the personal cards. */
const PERSONAL_LIST_SIZE = 5;

/** How long to wait on the first load before offering a retry. */
const LOAD_TIMEOUT_MS = 20000;

type FirebaseUser = any;

/** The signed-in PAX's own numbers for the top of the page. */
interface MyWeek {
  name: string;
  postsThisYear: number;
  qsThisYear: number;
  streakWeeks: number;
  lastSeen: string;
  lastAo: string;
  lastAoRoute: string;
}

interface OpenSlot {
  ao: string;
  route: string;
  /** The AO as the line up's backend spells it, for taking the Q. */
  key: string;
  date: string;
  dateLabel: string;
  weekday: string;
  dayNum: string;
  month: string;
}

interface MyBackblast {
  id: string;
  ao: string;
  aoRoute: string;
  dateLabel: string;
  qs: string[];
  paxCount: number;
  /** The Qs, then whoever else posted, for the row's faces. */
  everyone: string[];
  title: string|null;
}

/** An upcoming region event, trimmed to what the home tile shows. */
interface NextEvent {
  id: string;
  title: string;
  month: string;
  dayNum: string;
  weekday: string;
  time: string;
  location: string;
  soon: string;
}

/** How many events the home tile lists. */
const NEXT_EVENTS = 4;

interface PulseStat {
  value: string;
  label: string;
  sub: string;
  /** Where tapping the tile goes, if anywhere. */
  route?: string;
}

interface MilestoneWatchItem {
  name: string;
  bds: number;
  next: number;
  needed: number;
  pct: number;
  paceLabel: string;
  /** Display name of the AO they've HC'd for tomorrow, when one BD away. */
  tomorrowAo?: string;
  /**
   * One BD away and on the Q at an upcoming beatdown: the century will land
   * while they lead. Beats the HC note.
   */
  qing?: {ao: string; when: 'today'|'tomorrow'};
  /**
   * They just crossed a century: the milestone, where, and when. Kept on the
   * list through the end of the following day so the moment isn't missed.
   */
  hit?: {milestone: number; ao: string; when: 'today'|'yesterday'};
}

interface FamilyGrower {
  name: string;
  recent: number;
  total: number;
}

type TimelineEventType = 'milestone'|'vq'|'fng'|'backblast';

interface TimelineEvent {
  type: TimelineEventType;
  date: string;
  showDate: boolean;
  dateLabel: string;
  icon: string;
  paxName?: string;    // the celebrated pax (milestone/vq/fng)
  qNames?: string[];   // backblast Qs
  milestone?: number;  // milestone crossed
  ao: string;
  aoRoute: string;
  backblastId: string;
  paxCount?: number;
  title?: string|null;
}

/** Beatdowns that start at the same time, shown as one band. */
interface UpcomingSlot {
  /** "5:15", or "TBD" when the calendar has no time. */
  hour: string;
  meridiem: string;
  bds: UpcomingBd[];
}

/** A day of upcoming beatdowns, grouped by start time. */
interface UpcomingGroup {
  day: 'today'|'tomorrow';
  label: string;
  count: number;
  /** How many still have no Q. */
  open: number;
  slots: UpcomingSlot[];
}

/** One day of the activity feed. */
interface ActivityDay {
  date: string;
  label: string;
  weekday: string;
  dayNum: string;
  month: string;
  /** Called out across the top of the day. */
  milestones: TimelineEvent[];
  /** Everything else that happened. */
  events: TimelineEvent[];
}

@Component({
  selector: 'app-dashboard',
  templateUrl: './dashboard.page.html',
  styleUrls: ['./dashboard.page.scss'],
})
export class DashboardPage implements OnInit, OnDestroy {
  @ViewChild(IonInfiniteScroll) infiniteScroll?: IonInfiniteScroll;

  loaded = false;
  /** The data didn't come back; offer another go instead of loading forever. */
  failed = false;

  pulse: PulseStat[] = [];
  /** The rest of today's beatdowns, then tomorrow's. */
  upcoming: UpcomingDay[] = [];
  /** `upcoming`, banded by start time for the page. */
  upcomingGroups: UpcomingGroup[] = [];
  milestoneWatch: MilestoneWatchItem[] = [];
  familyGrowers: FamilyGrower[] = [];

  private timeline: TimelineEvent[] = [];
  visibleEvents: TimelineEvent[] = [];
  /** `visibleEvents`, a band per day. */
  activityDays: ActivityDay[] = [];

  // the personal half of the page, only when a signed-in user maps to a PAX
  user: FirebaseUser|null = null;
  pax?: Pax;
  personalLoaded = false;
  myWeek?: MyWeek;
  myAos: MyAo[] = [];
  /** `upcoming`, filtered to the AOs where they post. */
  upcomingMine: UpcomingDay[] = [];
  upcomingMineGroups: UpcomingGroup[] = [];
  /** Routes of the beatdowns at their AOs, to mark them in the full list. */
  private mineRoutes = new Set<string>();
  openSlots: OpenSlot[] = [];

  /** More open Q slots than beatdowns coming up at the viewer's AOs. */
  get slotsLead(): boolean {
    const upNext =
        this.upcomingMineGroups.reduce((sum, g) => sum + g.count, 0);
    return this.openSlots.length > upNext;
  }
  standings: ChallengeStanding[] = [];
  recentMine: MyBackblast[] = [];

  /**
   * The second pair sits under the first and keeps its columns: challenges
   * under Up next, backblasts under the open slots. With no Up next card
   * there's nothing to line up with, so the backblasts, whose rows carry
   * faces, take the wide one.
   */
  get backblastsLead(): boolean {
    return this.upcomingMineGroups.length === 0 || this.slotsLead;
  }

  /** The next few things on the region's calendar. */
  nextEvents: NextEvent[] = [];

  // the header: "Thursday, December 3" over "Morning, Backslash."
  todayLabel = '';
  greeting = '';
  /** Ticks each minute while the page is showing; see refreshClock. */
  private clock?: ReturnType<typeof setInterval>;
  readonly year = new Date().getFullYear();

  private authSubscription?: Subscription;
  private paxSubscription?: Subscription;
  private eventsSubscription?: Subscription;

  constructor(
      public readonly utilService: UtilService,
      private readonly router: Router,
      private readonly backblastService: BackblastService,
      private readonly paxService: PaxService,
      private readonly upcomingBdService: UpcomingBdService,
      private readonly authService: AuthService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly qService: QService,
      private readonly qClaim: QClaimService,
      private readonly challengesService: ChallengesService,
      private readonly challengeStandingsService: ChallengeStandingsService,
      private readonly preblastHcService: PreblastHcService,
      private readonly milestoneService: MilestoneService,
      private readonly milestoneWatchService: MilestoneWatchService,
      private readonly modalController: ModalController,
      private readonly eventsService: EventsService,
  ) {}

  ngOnInit() {
    this.setGreeting();
    this.eventsSubscription =
        this.eventsService.getUpcoming(NEXT_EVENTS).subscribe({
          next: events => {
            this.nextEvents = events.map(e => {
              const start = moment(e.start);
              return {
                id: e.id || '',
                title: e.title,
                month: start.format('MMM'),
                dayNum: start.format('D'),
                weekday: start.format('ddd'),
                time: timeLabel(e),
                location: e.location || '',
                soon: soonLabel(e),
              };
            });
          },
          // the rest of the page doesn't depend on the calendar
          error: () => this.nextEvents = [],
        });
    this.authSubscription = this.authService.authState$.subscribe(user => {
      this.user = user;
    });
    this.paxSubscription =
        this.currentPaxService.pax$.subscribe((pax: Pax|undefined) => {
          this.pax = pax;
          this.loadPersonal();
        });
  }

  ngOnDestroy() {
    this.authSubscription?.unsubscribe();
    this.paxSubscription?.unsubscribe();
    this.eventsSubscription?.unsubscribe();
    clearInterval(this.clock);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  /** The page stays alive between visits, so refresh this on each one. */
  private setGreeting() {
    const now = moment();
    this.todayLabel = now.format('dddd, MMMM D');
    const hour = now.hour();
    this.greeting =
        hour < 12 ? 'Morning' : hour < 17 ? 'Afternoon' : 'Evening';
  }

  async ionViewDidEnter() {
    this.setGreeting();
    clearInterval(this.clock);
    this.clock = setInterval(() => this.refreshClock(false), 60_000);
    await this.load();
  }

  async load() {
    this.failed = false;
    // The http service never settles a failed request, so a timer stands in
    // for the error. A slow load that lands later still shows.
    let timer: ReturnType<typeof setTimeout>|undefined;
    const timeout = new Promise<never>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), LOAD_TIMEOUT_MS);
    });
    try {
      await Promise.race([this.loadRegion(), timeout]);
    } catch (e) {
      // keep what's already on screen if an earlier visit loaded fine
      this.failed = !this.loaded;
    } finally {
      clearTimeout(timer);
    }
  }

  private async loadRegion() {
    const [allBds] = await Promise.all([
      this.loadAllBds(),
      this.loadUpcoming(),
    ]);

    this.calculatePulse(allBds);
    this.calculateMilestoneWatch(allBds);
    await this.calculateFamilyGrowers(allBds);
    this.buildTimeline(allBds);

    this.visibleEvents = this.timeline.slice(0, PAGE_SIZE);
    this.activityDays = this.toActivityDays(this.visibleEvents);
    this.loaded = true;

    // the upcoming list is ready now, so the personal filter of it can run
    this.filterUpcomingMine();

    // hits the network, so let the page render first
    await this.loadUpcomingHcs();

    // A home-screen PWA comes back from the background without re-entering
    // the page, so re-read the HCs when it does.
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  ionViewWillLeave() {
    clearInterval(this.clock);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  private readonly onVisibilityChange = () => {
    if (document.visibilityState === 'visible') this.refreshClock();
  };

  /**
   * Keeps the date and greeting honest on a page left open or a PWA brought
   * back from the background. A new day reloads everything, since "today"
   * and "tomorrow" have moved; otherwise just the HCs are re-read.
   */
  private refreshClock(hcs = true) {
    const before = this.todayLabel;
    this.setGreeting();
    if (this.todayLabel !== before) {
      this.load();
    } else if (hcs) {
      this.loadUpcomingHcs();
    }
  }

  /** Take an open Q at one of the viewer's AOs, on one tap. */
  async takeQ(slot: OpenSlot) {
    const outcome = await this.qClaim.takeFor(slot, () => {
      // off the list at once; the line up takes a second or two
      this.openSlots = this.openSlots.filter(open => open !== slot);
    });
    // someone beat him to it: show the list as it really stands
    if (outcome === 'refused') await this.loadOpenSlots();
  }

  /**
   * A PAX took a Q or changed his HC on an upcoming beatdown. The cards
   * show it already; the open-Q counts and the open slots catch up here,
   * without rebuilding the cards under his thumb.
   */
  onCommit() {
    for (const group of [...this.upcomingGroups, ...this.upcomingMineGroups]) {
      group.open = group.slots.reduce(
          (sum, slot) => sum + slot.bds.filter(bd => !bd.q).length, 0);
    }
    this.loadOpenSlots();
  }

  /** The phone sign-in page, and back here afterwards. */
  async signIn() {
    await goToSignIn(this.router);
  }

  /**
   * A tap on the milestone watch: the celebration sheet for a century just
   * crossed, or the on-deck sheet saying how close he is and where it should
   * land. His profile is the fallback when there's nothing to put on one.
   */
  async openWatch(item: MilestoneWatchItem) {
    const profile = `/pax/${item.name.toLowerCase()}`;
    let props: Record<string, unknown>|undefined;
    try {
      if (item.hit) {
        const bb = this.milestoneService.findHit(
            item.name, item.hit.milestone,
            await this.backblastService.getAllData());
        if (bb) {
          props = {
            paxName: item.name,
            milestone: item.hit.milestone,
            date: bb.date,
            backblastId: bb.id,
          };
        }
      } else {
        const outlook = await this.milestoneWatchService.outlook(item.name);
        if (outlook) props = {paxName: item.name, outlook};
      }
    } catch (e) {
    }
    if (!props) {
      this.router.navigateByUrl(profile);
      return;
    }
    const modal = await this.modalController.create({
      component: MilestoneModalComponent,
      cssClass: 'milestone-modal',
      componentProps: props,
    });
    await modal.present();
  }

  /** The celebration sheet for a PAX crossing a century of beatdowns. */
  async openMilestone(event: TimelineEvent) {
    const modal = await this.modalController.create({
      component: MilestoneModalComponent,
      cssClass: 'milestone-modal',
      componentProps: {
        paxName: event.paxName,
        milestone: event.milestone,
        date: event.date,
        backblastId: event.backblastId,
      },
    });
    await modal.present();
  }

  goToAo(route: string) {
    this.router.navigateByUrl(`/ao/${route}`);
  }

  /**
   * Everything that is about the viewer rather than the region: their
   * numbers, their AOs, open Q slots there, where they stand in the current
   * challenges, and what's new at their AOs.
   */
  private async loadPersonal() {
    const pax = this.pax;
    if (!pax) {
      this.personalLoaded = false;
      this.myWeek = undefined;
      this.myAos = [];
      this.upcomingMine = [];
      this.upcomingMineGroups = [];
      this.mineRoutes = new Set();
      this.openSlots = [];
      this.standings = [];
      this.recentMine = [];
      return;
    }

    const [allBds, myBds, myAos] = await Promise.all([
      this.loadAllBds(),
      this.backblastService.getBackblastsForPax(pax.name),
      this.currentPaxService.getMyAos(pax.name),
    ]);

    // the pax may have changed (sign out) while we were loading
    if (this.pax !== pax) return;

    this.myAos = myAos;
    this.myWeek = this.calculateMyWeek(pax.name, myBds);
    this.recentMine = this.findRecentAtMyAos(allBds);
    this.filterUpcomingMine();

    // these two hit the network, so let the page render first
    this.personalLoaded = true;
    await Promise.all([
      this.loadOpenSlots(),
      this.loadStandings(pax.name, allBds),
    ]);
  }

  private calculateMyWeek(name: string, myBds: Backblast[]): MyWeek {
    const thisYear = moment().year();
    const lower = name.toLowerCase();
    let postsThisYear = 0;
    let qsThisYear = 0;
    const weeks = new Set<string>();

    for (const bd of myBds) {
      const date = moment(bd.date);
      weeks.add(date.format('GGGG-WW'));
      if (date.year() !== thisYear) continue;
      postsThisYear++;
      if ((bd.qs ?? []).some(q => q.toLowerCase() === lower)) qsThisYear++;
    }

    // consecutive weeks with at least one post, counting back from this week
    // (or last week, so a streak doesn't vanish on Monday morning)
    let cursor = moment();
    if (!weeks.has(cursor.format('GGGG-WW'))) cursor = cursor.subtract(1, 'week');
    let streakWeeks = 0;
    while (weeks.has(cursor.format('GGGG-WW')) && streakWeeks < 1000) {
      streakWeeks++;
      cursor = cursor.subtract(1, 'week');
    }

    const latest = myBds[0];  // date descending
    return {
      name,
      postsThisYear,
      qsThisYear,
      streakWeeks,
      lastSeen: latest ? this.utilService.getRelativeDate(latest.date) : 'Never',
      lastAo: latest ? this.utilService.normalizeName(latest.ao) : '',
      lastAoRoute: latest ? latest.ao.trim().toLowerCase() : '',
    };
  }

  private filterUpcomingMine() {
    if (this.myAos.length === 0) {
      this.upcomingMine = [];
      this.upcomingMineGroups = [];
      this.mineRoutes = new Set();
      return;
    }
    const mine = new Set(this.myAos.map(ao => ao.name));
    // the day objects are new, but the beatdowns are shared with `upcoming`,
    // so HCs filled in later show up here too
    this.upcomingMine =
        this.upcoming
            .map(day => ({
                   ...day,
                   bds: day.bds.filter(
                       bd => mine.has(
                           this.utilService.normalizeName(bd.ao).toLowerCase())),
                 }))
            .filter(day => day.bds.length > 0);
    this.upcomingMineGroups = this.toGroups(this.upcomingMine);
    this.mineRoutes = new Set(this.upcomingMine.reduce(
        (all, day) => all.concat(day.bds.map(bd => bd.route)), [] as string[]));
  }

  isMine(bd: UpcomingBd): boolean {
    return this.mineRoutes.has(bd.route);
  }

  /**
   * Bands each day's beatdowns by start time. The beatdown objects are the
   * same ones, so HCs filled in later still show.
   */
  private toGroups(days: UpcomingDay[]): UpcomingGroup[] {
    return days.map(day => {
      const slots: UpcomingSlot[] = [];
      let lastTime: string|undefined;
      for (const bd of day.bds) {  // already in start-time order
        if (bd.time !== lastTime) {
          const [hour, meridiem] = (bd.time || '').split(' ');
          slots.push({hour: hour || 'TBD', meridiem: meridiem || '', bds: []});
          lastTime = bd.time;
        }
        slots[slots.length - 1].bds.push(bd);
      }
      return {
        // getUpcoming only ever returns these two
        day: day.day === 'today' ? 'today' : 'tomorrow',
        label: day.label,
        count: day.bds.length,
        open: day.bds.filter(bd => !bd.q).length,
        slots,
      };
    });
  }

  private toActivityDays(events: TimelineEvent[]): ActivityDay[] {
    const days: ActivityDay[] = [];
    for (const event of events) {  // newest first, a day's events together
      let day = days[days.length - 1];
      if (!day || day.date !== event.date) {
        const date = moment(event.date);
        day = {
          date: event.date,
          label: this.utilService.getRelativeDate(event.date),
          weekday: date.format('ddd'),
          dayNum: date.format('D'),
          month: date.format('MMM'),
          milestones: [],
          events: [],
        };
        days.push(day);
      }
      (event.type === 'milestone' ? day.milestones : day.events).push(event);
    }
    return days;
  }

  trackByDate(index: number, day: {date: string}) {
    return day.date;
  }

  trackByEvent(index: number, event: TimelineEvent) {
    return `${event.type}:${event.backblastId}:${event.paxName ?? ''}`;
  }

  private findRecentAtMyAos(allBds: Backblast[]): MyBackblast[] {
    const mine = new Set(this.myAos.map(ao => ao.name));
    const recent: MyBackblast[] = [];
    for (const bd of allBds) {  // date descending
      if (!mine.has(bd.ao.toLowerCase())) continue;
      const qs = bd.qs ?? [];
      recent.push({
        id: bd.id,
        ao: this.utilService.normalizeName(bd.ao),
        aoRoute: bd.ao.trim().toLowerCase(),
        dateLabel: this.utilService.getRelativeDate(bd.date),
        qs,
        paxCount: bd.pax.length,
        everyone: [...qs, ...bd.pax],
        title: bd.title,
      });
      if (recent.length >= PERSONAL_LIST_SIZE) break;
    }
    return recent;
  }

  private async loadOpenSlots() {
    const mine = new Set(this.myAos.map(ao => ao.name));
    if (mine.size === 0) {
      this.openSlots = [];
      return;
    }
    const start = moment().format('YYYY-MM-DD');
    const end = moment().add(OPEN_SLOT_DAYS, 'days').format('YYYY-MM-DD');
    const lineup = await this.qService.getQLineUp(start, end);

    this.openSlots =
        lineup
            .filter(slot => !slot.closed && (slot.qs?.length ?? 0) === 0)
            .filter(slot => mine.has(slot.ao.toLowerCase()))
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(0, PERSONAL_LIST_SIZE)
            .map(slot => ({
                   ao: slot.ao,
                   route: slot.ao.toLowerCase(),
                   key: slot.key ?? slot.ao,
                   date: slot.date,
                   dateLabel: moment(slot.date).format('ddd, MMM D'),
                   weekday: moment(slot.date).format('ddd'),
                   dayNum: moment(slot.date).format('D'),
                   month: moment(slot.date).format('MMM'),
                 }));
  }

  /** Where this PAX stands in every challenge that is running right now. */
  private async loadStandings(name: string, allBds: Backblast[]) {
    this.standings =
        await this.challengeStandingsService.getStandings(name, allBds);
  }

  goToPax(name: string) {
    this.router.navigateByUrl(`/pax/${name.toLowerCase()}`);
  }

  goToBackblast(event: TimelineEvent) {
    this.router.navigateByUrl(`/backblasts/${event.backblastId}`);
  }

  loadMore(event: any) {
    this.visibleEvents =
        this.timeline.slice(0, this.visibleEvents.length + PAGE_SIZE);
    this.activityDays = this.toActivityDays(this.visibleEvents);
    event.target.complete();
    if (this.visibleEvents.length >= this.timeline.length) {
      event.target.disabled = true;
    }
  }

  /**
   * Today's beatdowns that haven't ended yet, then tomorrow's: a PAX on the
   * way to a beatdown keeps seeing its HC list until it's over.
   */
  private async loadUpcoming() {
    this.upcoming = await this.upcomingBdService.getUpcoming();
    this.upcomingGroups = this.toGroups(this.upcoming);
  }

  /** Every upcoming beatdown, today's and tomorrow's. */
  private get upcomingBds(): UpcomingBd[] {
    return this.upcoming.reduce(
        (all, day) => all.concat(day.bds), [] as UpcomingBd[]);
  }

  /**
   * Every backblast, newest first. Sorted here rather than trusting the
   * service's shared array, since any page that reorders that array in place
   * would silently break every calculation below.
   */
  private async loadAllBds(): Promise<Backblast[]> {
    const all = await this.backblastService.getAllData();
    return [...all].sort((a, b) => b.date.localeCompare(a.date));
  }

  private calculatePulse(allBds: Backblast[]) {
    const now = moment();
    let weekBds = 0;
    let weekPosts = 0;
    const weekPax = new Set<string>();

    for (const bb of allBds) {
      const days = now.diff(moment(bb.date), 'days');
      if (days > 7) break;  // allBds is date descending

      weekBds++;
      weekPosts += bb.pax.length;
      bb.pax.forEach(name => weekPax.add(name.toLowerCase()));
    }

    // An FNG is someone whose first post ever was in the window, the same
    // way the monthly summary counts them; the backblasts' own FNG field is
    // too patchy to trust.
    const firstPost = new Map<string, string>();
    for (const bb of allBds) {
      // allBds is date descending, so keep overwriting to end at the earliest
      for (const name of bb.pax) firstPost.set(name.toLowerCase(), bb.date);
    }
    let monthFngs = 0;
    for (const first of firstPost.values()) {
      if (now.diff(moment(first), 'days') <= 30) monthFngs++;
    }

    this.pulse = [
      {value: `${weekBds}`, label: 'Beatdowns', sub: 'last 7 days'},
      {value: `${weekPosts}`, label: 'Posts', sub: 'last 7 days'},
      {value: `${weekPax.size}`, label: 'Unique PAX', sub: 'last 7 days'},
      {
        value: `${monthFngs}`,
        label: 'FNGs',
        sub: 'last 30 days',
        route: '/summary',
      },
    ];
  }

  private calculateMilestoneWatch(allBds: Backblast[]) {
    const now = moment();
    const counts = new Map<string, number>();
    const displayNames = new Map<string, string>();
    const lastPostDays = new Map<string, number>();
    const paceCounts = new Map<string, number>();
    // each PAX's posts from today and yesterday, latest first
    const recentPosts = new Map<string, Array<{days: number; ao: string}>>();

    for (const bb of allBds) {
      const days = now.diff(moment(bb.date), 'days');
      for (const name of bb.pax) {
        const lower = name.toLowerCase();
        counts.set(lower, (counts.get(lower) ?? 0) + 1);
        if (!displayNames.has(lower)) displayNames.set(lower, name);
        // allBds is date descending, so the first sighting is the latest
        if (!lastPostDays.has(lower)) lastPostDays.set(lower, days);
        if (days <= PACE_DAYS) {
          paceCounts.set(lower, (paceCounts.get(lower) ?? 0) + 1);
        }
        if (days <= 1) {
          recentPosts.set(
              lower, [...(recentPosts.get(lower) ?? []), {days, ao: bb.ao}]);
        }
      }
    }

    const watch: MilestoneWatchItem[] = [];
    for (const [lower, bds] of counts) {
      const next = (Math.floor(bds / MILESTONE_STEP) + 1) * MILESTONE_STEP;
      const needed = next - bds;
      const pace = paceCounts.get(lower) ?? 0;
      const lastDays = lastPostDays.get(lower) ?? Infinity;

      // Did their century post land today or yesterday? That post is the
      // (bds - milestone + 1)th most recent one, so it's recent only if they
      // have that many posts in the last two days (a same-day double-down
      // after the milestone still counts).
      const milestone = Math.floor(bds / MILESTONE_STEP) * MILESTONE_STEP;
      const recent = recentPosts.get(lower) ?? [];
      const centuryPost = recent[bds - milestone];
      if (milestone > 0 && centuryPost) {
        watch.push({
          name: displayNames.get(lower)!,
          bds,
          next: milestone,
          needed: 0,
          pct: 100,
          paceLabel: '',
          hit: {
            milestone,
            ao: this.utilService.normalizeName(centuryPost.ao),
            when: centuryPost.days === 0 ? 'today' : 'yesterday',
          },
        });
        continue;
      }

      if (needed > WATCH_WINDOW || lastDays > ACTIVE_DAYS || pace === 0) {
        continue;
      }

      const perWeek = pace / (PACE_DAYS / 7);
      const weeks = needed / perWeek;
      const paceLabel = weeks <= 1.5 ?
          'could get there this week' :
          `~${Math.round(weeks)} weeks away at current pace`;

      watch.push({
        name: displayNames.get(lower)!,
        bds,
        next,
        needed,
        pct: (bds % MILESTONE_STEP) / MILESTONE_STEP * 100,
        paceLabel,
        qing: needed === 1 ? this.findUpcomingQ(lower) : undefined,
      });
    }

    this.milestoneWatch =
        watch.sort((a, b) => a.needed - b.needed || b.bds - a.bds).slice(0, 8);
  }

  /**
   * The upcoming beatdown this PAX is Qing (or co-Qing), if any. Today's
   * beatdowns come first, so the soonest one wins.
   */
  private findUpcomingQ(lower: string):
      {ao: string; when: 'today'|'tomorrow'}|undefined {
    for (const bd of this.upcomingBds) {
      // the Q or a co-Q; a plain HC gets the HC note instead
      if (this.milestoneWatchService.qNames(bd).includes(lower)) {
        return {ao: bd.ao, when: bd.day === 'today' ? 'today' : 'tomorrow'};
      }
    }
    return undefined;
  }

  /**
   * Preblast HCs: listed under each upcoming beatdown, and a PAX one BD away
   * who has HC'd for tomorrow gets a note saying where the milestone should
   * land.
   */
  private async loadUpcomingHcs() {
    // upcomingMine shares these objects, so it picks the HCs up too
    await this.upcomingBdService.fillHcs(this.upcomingBds);

    const tomorrow = moment().add(1, 'day').format('YYYY-MM-DD');
    const hcs = await this.preblastHcService.getHcs(tomorrow);
    if (hcs.size === 0) return;

    for (const item of this.milestoneWatch) {
      if (item.needed !== 1) continue;
      const lower = item.name.toLowerCase();
      for (const [ao, pax] of hcs) {
        if (pax.has(lower)) {
          item.tomorrowAo = this.utilService.normalizeName(ao);
          break;
        }
      }
    }
  }

  private async calculateFamilyGrowers(allBds: Backblast[]) {
    // when did each pax first post?
    const firstBdDate = new Map<string, string>();
    for (const bb of allBds) {
      // allBds is date descending, so keep overwriting to end at the earliest
      for (const name of bb.pax) {
        firstBdDate.set(name.toLowerCase(), bb.date);
      }
    }

    // make sure the pax tree is loaded, then group children by parent
    if (this.paxService.parentMap.size === 0) {
      await this.paxService.loadPaxTree();
    }

    const now = moment();
    const families = new Map<string, FamilyGrower>();
    for (const [child, first] of firstBdDate) {
      const parent = this.paxService.parentMap.get(child);
      if (parent?.type !== PaxOrigin.PAX || !parent.name) continue;

      const lower = parent.name.toLowerCase();
      const family = families.get(lower) ??
          {name: parent.name, recent: 0, total: 0};
      family.total++;
      if (now.diff(moment(first), 'days') <= FAMILY_DAYS) family.recent++;
      families.set(lower, family);
    }

    this.familyGrowers = Array.from(families.values())
                             .filter(family => family.recent > 0)
                             .sort((a, b) => b.recent - a.recent || b.total - a.total)
                             .slice(0, 8);
  }

  /**
   * Builds the full activity feed: every backblast, plus derived events for
   * FNGs welcomed, VQs taken, and century milestones crossed.
   */
  private buildTimeline(allBds: Backblast[]) {
    const counts = new Map<string, number>();
    const hasQd = new Set<string>();
    const events: TimelineEvent[] = [];

    // walk oldest → newest so running totals are correct
    for (let i = allBds.length - 1; i >= 0; i--) {
      const bb = allBds[i];
      const base = {
        date: bb.date,
        showDate: false,
        dateLabel: '',
        ao: this.utilService.normalizeName(bb.ao),
        aoRoute: bb.ao.trim().toLowerCase(),
        backblastId: bb.id,
      };

      events.push({
        ...base,
        type: 'backblast',
        icon: 'barbell-outline',
        qNames: bb.qs ?? [],
        paxCount: bb.pax.length,
        title: bb.title,
      });

      for (const fng of bb.fngs ?? []) {
        events.push({...base, type: 'fng', icon: 'person-add-outline', paxName: fng});
      }

      for (const q of bb.qs ?? []) {
        const lower = q.toLowerCase();
        if (!hasQd.has(lower)) {
          hasQd.add(lower);
          events.push({...base, type: 'vq', icon: 'star-outline', paxName: q});
        }
      }

      for (const name of bb.pax) {
        const lower = name.toLowerCase();
        const count = (counts.get(lower) ?? 0) + 1;
        counts.set(lower, count);
        if (count > 0 && count % MILESTONE_STEP === 0) {
          events.push({
            ...base,
            type: 'milestone',
            icon: 'trophy-outline',
            paxName: name,
            milestone: count,
          });
        }
      }
    }

    // newest first, with a date header on the first event of each day
    events.reverse();
    let lastDate = '';
    for (const event of events) {
      if (event.date !== lastDate) {
        event.showDate = true;
        event.dateLabel = this.utilService.getRelativeDate(event.date);
        lastDate = event.date;
      }
    }

    this.timeline = events;
  }
}
