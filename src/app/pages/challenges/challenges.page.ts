import {Component, OnDestroy, OnInit} from '@angular/core';
import {Router} from '@angular/router';
import {ModalController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {combineLatest, Subscription} from 'rxjs';
import {BBType, Challenge, ChallengeLog, ChallengeParticipant, Pax} from 'types';

import {CreateChallengeModalComponent} from '../../components/create-challenge-modal/create-challenge-modal.component';
import {LogProgressModalComponent} from '../../components/log-progress-modal/log-progress-modal.component';
import {LoginModalComponent, LoginMode} from '../../components/login-modal/login-modal.component';
import {goToSignIn} from 'src/app/util/sign-in';

import {AuthService} from '../../services/auth.service';
import {BackblastService} from '../../services/backblast.service';
import {ChallengesService} from '../../services/challenges.service';
import {CurrentPaxService} from '../../services/current-pax.service';
import {PaxService} from '../../services/pax.service';

import {BoardColumn, boardValue, buildBoard, challengeTimeline, ChallengeTimeline, formatScore, goalCompletionPercent, rankedByLabel, rankedByPhrase, totalGoal} from './challenge-board';

/** How many PAX a challenge's panel shows before "full leaderboard". */
const BOARD_PREVIEW = 5;
/** How many past challenges are listed before "show all". */
const PAST_PREVIEW = 6;

/** One line of a challenge's leaderboard preview. */
interface BoardRow {
  userId: string;
  rank: number;
  paxName?: string;
  /** What he's ranked on: "75%" when there are goals, else the score. */
  score: string;
  /** How full his bar is, 0-100. */
  percent: number;
  done: boolean;
  me: boolean;
}

/** A current challenge, with everything its panel shows. */
interface ChallengeCard {
  challenge: Challenge;
  timeline: ChallengeTimeline;
  columns: BoardColumn[];
  rankedBy: string;
  hasGoals: boolean;
  dateRange: string;
  /** Still waiting on participants, check-ins or backblasts. */
  loading: boolean;
  /** PAX on the board. */
  count: number;
  /** The top of the board, plus the viewer's own row when he's further down. */
  rows: BoardRow[];
  /** The viewer's row is shown below a gap rather than in order. */
  mineBelow: boolean;
  participants: ChallengeParticipant[];
  logs: ChallengeLog[];
  /** The viewer is in it: he joined, or he's on its board. */
  mine: boolean;
}

/** Where a challenge to join is kept while the PAX signs in. */
const PENDING_JOIN_KEY = 'pendingChallengeJoin';

@Component({
  selector: 'app-challenges',
  templateUrl: './challenges.page.html',
  styleUrls: ['./challenges.page.scss'],
})
export class ChallengesPage implements OnInit, OnDestroy {
  /** Running or yet to start: the viewer's own first, then live ones. */
  current: ChallengeCard[] = [];
  /** The challenge being joined right now, by id. */
  joining: string|null = null;
  /** Over, newest first. */
  past: Challenge[] = [];
  allChallenges: Challenge[] = [];  // Store all challenges
  participantCounts: Map<string, number> = new Map();
  isLoading = false;
  user: any = null;
  showAllPast = false;
  liveCount = 0;
  upcomingCount = 0;
  readonly pastPreview = PAST_PREVIEW;
  /** Ids the viewer may be on a board under: email, uid, PAX name. */
  private myIds = new Set<string>();
  private myPax?: Pax;
  private allPax?: Promise<Pax[]>;
  private authSubscription?: Subscription;
  private paxSubscription?: Subscription;
  private challengesSubscription?: Subscription;
  private participantSubscriptions: Subscription[] = [];
  private boardSubscriptions: Subscription[] = [];

  constructor(
      private readonly challengesService: ChallengesService,
      private readonly authService: AuthService,
      private readonly modalController: ModalController,
      private readonly router: Router,
      private readonly backblastService: BackblastService,
      private readonly paxService: PaxService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly toastController: ToastController,
  ) {}

  ngOnInit() {
    // Subscribe to auth state
    this.authSubscription = this.authService.authState$.subscribe(user => {
      this.user = user;
      this.rememberMyIds();
    });

    // A PAX picked from the roster sees his own row picked out too
    this.paxSubscription = this.currentPaxService.pax$.subscribe(pax => {
      this.myPax = pax;
      this.rememberMyIds();
    });

    // Load challenges
    this.loadChallenges();
  }

  ngOnDestroy() {
    this.authSubscription?.unsubscribe();
    this.paxSubscription?.unsubscribe();
    this.challengesSubscription?.unsubscribe();
    this.participantSubscriptions.forEach(sub => sub.unsubscribe());
    this.boardSubscriptions.forEach(sub => sub.unsubscribe());
  }

  loadChallenges() {
    this.isLoading = true;
    this.challengesSubscription =
        this.challengesService.getChallenges().subscribe({
          next: (challenges) => {
            // Filter out private challenges that the user doesn't own
            const filteredChallenges = challenges.filter(challenge => {
              if (!challenge.isPrivate) {
                return true;  // Show all public challenges
              }
              // For private challenges, only show if user is the owner
              return this.isOwner(challenge);
            });
            this.allChallenges = filteredChallenges;
            this.updateChallengesDisplay();
            this.isLoading = false;
          },
          error: (error) => {
            console.error('Error loading challenges:', error);
            this.isLoading = false;
          },
        });
  }

  loadParticipantCounts(challenges: Challenge[]) {
    // Unsubscribe from previous participant subscriptions
    this.participantSubscriptions.forEach(sub => sub.unsubscribe());
    this.participantSubscriptions = [];

    // Subscribe to participant counts for each challenge
    challenges.forEach(challenge => {
      if (challenge.id) {
        const sub = this.challengesService.getParticipants(challenge.id)
                        .subscribe(participants => {
                          this.participantCounts.set(
                              challenge.id!, participants.length);
                        });
        this.participantSubscriptions.push(sub);
      }
    });
  }

  getParticipantCount(challengeId?: string): number {
    if (!challengeId) return 0;
    return this.participantCounts.get(challengeId) || 0;
  }

  /** Signed in, but the confirmation link was never clicked. */
  get unverified(): boolean {
    return !!this.user && !this.authService.isIn(this.user);
  }

  async createChallenge() {
    if (!this.user) {
      await this.openLoginModal();
      return;
    }
    if (!this.authService.isIn(this.user)) {
      await this.openLoginModal('verify');
      return;
    }

    const modal = await this.modalController.create({
      component: CreateChallengeModalComponent,
      componentProps: {
        createdBy: this.user.email || this.user.uid,
      },
      cssClass: 'create-challenge-modal',
    });

    await modal.present();

    const {data} = await modal.onDidDismiss();
    if (data?.created) {
      // Challenges will automatically update via the subscription
    }
  }

  async openLoginModal(mode: LoginMode = 'pick') {
    // signing in is the phone page's job; the modal only confirms an email
    if (mode !== 'verify') {
      await goToSignIn(this.router);
      return;
    }
    const modal = await this.modalController.create({
      component: LoginModalComponent,
      componentProps: {mode},
      cssClass: 'login-modal',
    });
    await modal.present();
  }

  formatDate(dateString: string): string {
    return moment(dateString).format('MMM D, YYYY');
  }

  /** "Nov 16 – Dec 31, 2026": the year once when both ends share it. */
  getDateRange(challenge: Challenge): string {
    const start = moment(challenge.startDate);
    const end = moment(challenge.endDate);
    const from = start.isSame(end, 'year') ? start.format('MMM D') :
                                             start.format('MMM D, YYYY');
    return `${from} – ${end.format('MMM D, YYYY')}`;
  }

  /** The month a past challenge wrapped up, for the row's date block. */
  endMonth(challenge: Challenge): string {
    return moment(challenge.endDate).format('MMM');
  }

  endYear(challenge: Challenge): string {
    return moment(challenge.endDate).format('YYYY');
  }

  getMetricsList(challenge: Challenge): string {
    return this.challengesService.metricColumns(challenge)
        .map(col => col.label)
        .join(', ');
  }

  getSortByLabel(challenge: Challenge): string {
    return rankedByLabel(
        challenge, this.challengesService.metricColumns(challenge));
  }

  isOwner(challenge: Challenge): boolean {
    if (!this.user) return false;
    return challenge.createdBy === this.user.email ||
        challenge.createdBy === this.user.uid;
  }

  async editChallenge(challenge: Challenge) {
    if (!this.user || !this.isOwner(challenge)) {
      return;
    }

    const modal = await this.modalController.create({
      component: CreateChallengeModalComponent,
      componentProps: {
        challengeToEdit: challenge,
        createdBy: this.user.email || this.user.uid,
      },
      cssClass: 'create-challenge-modal',
    });

    await modal.present();

    const {data} = await modal.onDidDismiss();
    if (data?.updated || data?.created) {
      // Challenges will automatically update via the subscription
    }
  }

  goToChallenge(challenge: Challenge) {
    if (challenge.id) {
      this.router.navigateByUrl(`/challenges/${challenge.id}`);
    }
  }

  togglePast() {
    this.showAllPast = !this.showAllPast;
  }

  trackByCard(index: number, card: ChallengeCard): string {
    return card.challenge.id ?? String(index);
  }

  trackByChallenge(index: number, challenge: Challenge): string {
    return challenge.id ?? String(index);
  }

  trackByRow(index: number, row: BoardRow): string {
    return row.userId;
  }

  trackByColumn(index: number, column: BoardColumn): string {
    return column.key;
  }

  /** A goal worth showing next to a metric: not the built-in 1 of a yes/no. */
  showGoal(card: ChallengeCard, column: BoardColumn): boolean {
    const yesNo =
        card.challenge.customMetrics?.find(m => m.id === column.key)?.type ===
        'done';
    return !!column.goal && column.goal > 0 && !yesNo;
  }

  /** Whether the signed-in PAX can check in for himself right now. */
  canLogProgress(card: ChallengeCard): boolean {
    const challenge = card.challenge;
    if (!this.user || !(challenge.customMetrics?.length)) return false;
    if (moment().format('YYYY-MM-DD') < challenge.startDate) return false;
    const me = this.user.email || this.user.uid;
    return challenge.requireJoining === false ||
        card.participants.some(p => p.userId === me);
  }

  /**
   * A challenge he could join from here: it takes joining, and he hasn't.
   * Held back until its board is known, so the button doesn't flash on a
   * challenge he's already in.
   */
  canJoin(card: ChallengeCard): boolean {
    return card.challenge.requireJoining !== false && !card.loading &&
        !card.mine;
  }

  /** Join straight from the list; signing in first if he has to. */
  async joinChallenge(card: ChallengeCard) {
    const id = card.challenge.id;
    if (!id || this.joining) return;
    if (!this.authService.isIn(this.user)) {
      // remembered so the join goes through once he's signed in
      localStorage.setItem(PENDING_JOIN_KEY, id);
      await this.openLoginModal(this.user ? 'verify' : 'pick');
      return;
    }

    this.joining = id;
    try {
      const userId = this.user.email || this.user.uid;
      if (!userId) throw new Error('User ID not available');
      const pax = await this.paxService.getPaxByEmail(userId);
      await this.challengesService.joinChallenge(id, userId, pax?.name);
      localStorage.removeItem(PENDING_JOIN_KEY);
      await this.showToast(`You're in ${card.challenge.name}.`, 'success');
      // The card moves up on its own through the participants subscription
    } catch (error: any) {
      console.error('Error joining challenge:', error);
      await this.showToast(
          error.message || 'Failed to join challenge. Please try again.',
          'danger');
    } finally {
      this.joining = null;
    }
  }

  /** He tapped Join signed out and has now signed in: finish the job. */
  private finishPendingJoin() {
    const id = localStorage.getItem(PENDING_JOIN_KEY);
    if (!id || !this.authService.isIn(this.user)) return;
    const card = this.current.find(each => each.challenge.id === id);
    if (!card || card.loading) return;
    localStorage.removeItem(PENDING_JOIN_KEY);
    if (this.canJoin(card)) this.joinChallenge(card);
  }

  private async showToast(message: string, color: string) {
    const toast =
        await this.toastController.create({message, duration: 3000, color});
    await toast.present();
  }

  /** Post a check-in for the signed-in PAX, straight from the list. */
  async openLogModal(card: ChallengeCard) {
    if (!this.user || !this.canLogProgress(card)) return;
    const me = this.user.email || this.user.uid;
    if (!me) return;

    const paxName = card.participants.find(p => p.userId === me)?.paxName ??
        (await this.paxService.getPaxByEmail(me))?.name;

    const modal = await this.modalController.create({
      component: LogProgressModalComponent,
      componentProps: {
        challenge: card.challenge,
        userId: me,
        paxName,
        updatedBy: me,
        logs: card.logs.filter(
            log => log.userId.toLowerCase() === me.toLowerCase()),
        canReassign: this.isOwner(card.challenge),
        allLogs: card.logs,
      },
      cssClass: 'log-progress-modal',
    });
    await modal.present();
    // The board updates on its own through the logs subscription
  }

  private updateChallengesDisplay() {
    const today = moment().startOf('day');
    const isPast = (challenge: Challenge) =>
        moment(challenge.endDate).startOf('day').isBefore(today);

    // Newest first: by start date, then end date (both YYYY-MM-DD strings)
    this.past = this.allChallenges.filter(isPast).sort(
        (a, b) => (b.startDate || '').localeCompare(a.startDate || '') ||
            (b.endDate || '').localeCompare(a.endDate || ''));

    // Keep what's already on screen while the boards are worked out again
    const before = new Map(this.current.map(card => [card.challenge.id, card]));
    const cards = this.allChallenges.filter(c => !isPast(c)).map(challenge => {
      const columns = this.challengesService.metricColumns(challenge);
      const old = before.get(challenge.id);
      const card: ChallengeCard = {
        challenge,
        timeline: challengeTimeline(challenge),
        columns,
        rankedBy: rankedByPhrase(challenge, columns),
        hasGoals: totalGoal(columns) > 0,
        dateRange: this.getDateRange(challenge),
        loading: !old,
        count: old?.count ?? 0,
        rows: old?.rows ?? [],
        mineBelow: old?.mineBelow ?? false,
        participants: old?.participants ?? [],
        logs: old?.logs ?? [],
        mine: old?.mine ?? false,
      };
      return card;
    });
    this.current = cards;
    this.sortCurrent();
    this.liveCount = cards.filter(c => c.timeline.state === 'active').length;
    this.upcomingCount = cards.length - this.liveCount;

    this.loadParticipantCounts(this.past);
    this.watchBoards();
  }

  /**
   * The viewer's own challenges come first, then the ones he could join;
   * within each, what's running comes before what hasn't started. The sort
   * is stable, so the rest of the order holds.
   */
  private sortCurrent() {
    const order = (card: ChallengeCard) =>
        (card.mine ? 0 : 2) + (card.timeline.state === 'active' ? 0 : 1);
    this.current = [...this.current].sort((a, b) => order(a) - order(b));
  }

  /** Follow each current challenge's PAX and check-ins, and rank them. */
  private watchBoards() {
    this.boardSubscriptions.forEach(sub => sub.unsubscribe());
    this.boardSubscriptions =
        this.current.filter(card => card.challenge.id).map(card => {
          const id = card.challenge.id!;
          return combineLatest([
            this.challengesService.getParticipants(id),
            this.challengesService.getLogs(id),
          ]).subscribe({
            next: ([participants, logs]) => {
              card.participants = participants;
              card.logs = logs;
              this.buildCard(card);
            },
            error: error => {
              console.error('Error loading challenge board:', error);
              card.loading = false;
            },
          });
        });
  }

  private async buildCard(card: ChallengeCard) {
    const {challenge, columns, participants, logs} = card;
    try {
      this.allPax = this.allPax ?? this.paxService.loadPaxData();
      const [backblasts, doubleDowns, allPax] = await Promise.all([
        this.backblastService.getAllData(),
        challenge.metrics?.doubleDowns ?
            this.backblastService.getAllData(BBType.DOUBLEDOWN) :
            Promise.resolve([]),
        this.allPax,
      ]);
      // Newer participants or check-ins arrived while we waited
      if (card.participants !== participants || card.logs !== logs) return;

      const board = buildBoard({
        challenge,
        columns,
        participants,
        logs,
        customTotals: this.challengesService.customMetricTotals(challenge, logs),
        backblasts,
        doubleDowns,
        allPax,
      });

      const top = board.entries[0];
      const topScore = top ? boardValue(top, challenge.sortBy) : 0;
      const rows = board.entries.map((entry, i): BoardRow => {
        const value = boardValue(entry, challenge.sortBy);
        const goalPct = Math.floor(goalCompletionPercent(columns, entry));
        return {
          userId: entry.userId,
          rank: board.ranks[i],
          paxName: entry.paxName,
          score: card.hasGoals ? `${goalPct}%` : formatScore(value),
          // without goals, the leader's bar is full and the rest follow
          percent: card.hasGoals ?
              goalPct :
              topScore > 0 ? Math.round((value / topScore) * 100) : 0,
          done: card.hasGoals && goalPct >= 100,
          me: this.isMe(entry),
        };
      });

      const mine = rows.findIndex(row => row.me);
      card.count = rows.length;
      card.mineBelow = mine >= BOARD_PREVIEW;
      card.rows = card.mineBelow ?
          [...rows.slice(0, BOARD_PREVIEW - 1), rows[mine]] :
          rows.slice(0, BOARD_PREVIEW);
      const wasMine = card.mine;
      card.mine = mine >= 0 || participants.some(p => this.isMe(p));
      if (card.mine !== wasMine) this.sortCurrent();
    } catch (error) {
      console.error('Error building challenge board:', error);
    } finally {
      card.loading = false;
      this.finishPendingJoin();
    }
  }

  private isMe(entry: {userId: string; paxName?: string}): boolean {
    return this.myIds.has(entry.userId.toLowerCase()) ||
        (!!entry.paxName && this.myIds.has(entry.paxName.toLowerCase()));
  }

  private rememberMyIds() {
    const ids = [
      this.user?.email,
      this.user?.uid,
      this.myPax?.email,
      this.myPax?.name,
    ];
    this.myIds = new Set(
        ids.filter((id): id is string => !!id).map(id => id.toLowerCase()));
    // Private challenges and "your row" both depend on who's looking
    if (this.allChallenges.length) this.current.forEach(c => this.buildCard(c));
  }
}
