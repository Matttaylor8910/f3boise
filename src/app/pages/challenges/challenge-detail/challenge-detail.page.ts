import {Component, OnDestroy, OnInit} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import {AlertController, ModalController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {combineLatest, Subscription} from 'rxjs';
import {map, switchMap} from 'rxjs/operators';
import {Backblast, BBType, Challenge, ChallengeLeaderboardEntry, ChallengeLog, ChallengeParticipant,} from 'types';

import {AddParticipantModalComponent} from '../../../components/add-participant-modal/add-participant-modal.component';
import {CreateChallengeModalComponent} from '../../../components/create-challenge-modal/create-challenge-modal.component';
import {LogProgressModalComponent} from '../../../components/log-progress-modal/log-progress-modal.component';
import {LoginModalComponent, LoginMode} from '../../../components/login-modal/login-modal.component';
import {AuthService} from '../../../services/auth.service';
import {goToSignIn} from '../../../util/sign-in';
import {BackblastService} from '../../../services/backblast.service';
import {ChallengesService} from '../../../services/challenges.service';
import {CurrentPaxService} from '../../../services/current-pax.service';
import {PaxService} from '../../../services/pax.service';
import {Board, BoardInput, boardValue, buildBoard, challengeTimeline, ChallengeTimeline, columnGoal, formatScore, goalCompletionPercent, paxNameForUser, rankedByLabel, rankedByPhrase, totalGoal} from '../challenge-board';
import {personalPace, PersonalPace} from '../challenge-pace';

/** Where the page remembers which of its two views the PAX last picked. */
const VIEW_KEY = 'challengeView';

/**
 * Prefix of the per-challenge note that this PAX was on the board last time,
 * so the next visit can hold the place of his progress from the first frame.
 */
const MINE_KEY = 'challengeMine:';

/** How many check-ins the feed shows before "Show all". */
const CHECK_INS_PREVIEW = 25;

interface CheckInRow {
  id: string;
  userId: string;
  paxName?: string;
  summary: string;
  note?: string;
  dateLabel: string;
}

@Component({
  selector: 'app-challenge-detail',
  templateUrl: './challenge-detail.page.html',
  styleUrls: ['./challenge-detail.page.scss'],
})
export class ChallengeDetailPage implements OnInit, OnDestroy {
  challengeId: string = '';
  challenge?: Challenge;
  participants: ChallengeParticipant[] = [];
  leaderboard: ChallengeLeaderboardEntry[] = [];
  /** Each leaderboard row's rank; level PAX share one. */
  ranks: number[] = [];
  timeline?: ChallengeTimeline;
  /** Each row's share of the goals, 0-100; all 0 when there are none. */
  percents: number[] = [];
  hasGoals = false;
  /** PAX who have covered every goal. */
  finished = 0;
  /** The top row's score on the ranking metric. */
  leaderScore = '';
  /** The viewer's place on the board; 0 when he isn't on it. */
  myRank = 0;
  myPercent = 0;
  myScore = '';
  /** What the board was last worked out from, kept to chart the viewer's run. */
  private boardInput?: BoardInput;
  private board?: Board;
  /** The viewer's own run at the challenge; unset when he isn't on the board. */
  pace?: PersonalPace;
  /** He was on this board the last time the page was open on this device. */
  private wasMine = false;
  /** Which view he picked: his own progress, or the whole board. */
  view: 'me'|'all' = localStorage.getItem(VIEW_KEY) === 'all' ? 'all' : 'me';
  /** What PAX have logged against the challenge's custom metrics. */
  logs: ChallengeLog[] = [];
  /** One leaderboard column per tracked metric, built-in then custom. */
  columns: Array<{key: string; label: string; goal?: number; custom: boolean}> =
      [];
  /** Every check-in, newest first, worded for the feed. */
  private allCheckIns: CheckInRow[] = [];
  /** The ones on screen: filtered to the viewer's own, and trimmed. */
  checkIns: CheckInRow[] = [];
  /** Only the viewer's own check-ins. */
  checkInsMine = false;
  /** Past the first CHECK_INS_PREVIEW. */
  showAllCheckIns = false;
  /** How many the filter leaves, before trimming. */
  checkInsMatching = 0;
  /** Ids the viewer's check-ins may be filed under: email, uid, PAX name. */
  private myIds = new Set<string>();
  /** The id his row on the board is under, which his check-ins share. */
  private myBoardId = '';
  deletingCheckIn: string|null = null;
  isLoading = false;
  /**
   * The board has been worked out once from everything it needs (the
   * challenge, who joined, the check-ins, the backblasts). Until then the
   * page shows placeholders, never an empty board that may yet fill.
   */
  boardReady = false;
  /** Firebase has said who (if anyone) is signed in. */
  authKnown = false;
  /** We've heard whether a PAX was picked on this device. */
  private paxKnown = false;
  private participantsLoaded = false;
  private logsLoaded = false;
  isJoining = false;
  isWithdrawing = false;
  removingParticipant: string|null = null;
  isDeleting = false;
  challengeLoading = true;
  user: any = null;
  isParticipant = false;
  private subscriptions: Subscription[] = [];

  constructor(
      private readonly route: ActivatedRoute,
      private readonly router: Router,
      private readonly challengesService: ChallengesService,
      private readonly backblastService: BackblastService,
      private readonly paxService: PaxService,
      private readonly authService: AuthService,
      private readonly modalController: ModalController,
      private readonly toastController: ToastController,
      private readonly alertController: AlertController,
      private readonly currentPaxService: CurrentPaxService,
  ) {
    this.challengeId = this.route.snapshot.params['id'];
    this.wasMine = localStorage.getItem(MINE_KEY + this.challengeId) === '1';
  }

  /** Whether the signed-in user counted as a PAX when last heard from. */
  private wasIn = false;

  ngOnInit() {
    // Subscribe to auth state
    const authSub = this.authService.authState$.subscribe(user => {
      const isIn = this.authService.isIn(user);
      const becameVerified = !this.wasIn && isIn;
      this.wasIn = isIn;
      this.user = user;
      this.authKnown = true;
      this.checkParticipation();
      this.rememberMyIds();

      // Just signed in (or confirmed the email) with a join waiting: finish it
      if (becameVerified) {
        this.handlePendingJoin();
      }
    });
    this.subscriptions.push(authSub);

    // A PAX picked from the roster can spot-check his own too
    this.subscriptions.push(this.currentPaxService.pax$.subscribe(pax => {
      this.myPax = pax;
      this.paxKnown = true;
      this.rememberMyIds();
    }));

    // Load challenge
    const challengeSub =
        this.challengesService.getChallenge(this.challengeId).subscribe({
          next: (challenge) => {
            this.challenge = challenge;
            this.columns = challenge ?
                this.challengesService.metricColumns(challenge) :
                [];
            this.challengeLoading = false;
            this.buildTimeline();
            this.buildCheckIns();
            if (challenge) {
              this.loadLeaderboard();
            }
          },
          error: (error) => {
            console.error('Error loading challenge:', error);
            this.challengeLoading = false;
          },
        });
    this.subscriptions.push(challengeSub);

    // Load participants
    const participantsSub =
        this.challengesService.getParticipants(this.challengeId)
            .subscribe(participants => {
              this.participants = participants;
              this.participantsLoaded = true;
              this.checkParticipation();

              // Check access for private challenges after participants load
              if (this.challenge?.isPrivate) {
                const currentUserId = this.user?.email || this.user?.uid;
                const hasAccess = this.isOwner() ||
                    (currentUserId &&
                     participants.some(p => p.userId === currentUserId));
                if (!hasAccess) {
                  this.showToast(
                      'You do not have access to this private challenge',
                      'danger');
                  this.router.navigateByUrl('/challenges');
                  return;
                }
              }

              if (this.challenge) {
                this.loadLeaderboard();
              }
            });
    this.subscriptions.push(participantsSub);

    // Load self-reported progress
    const logsSub =
        this.challengesService.getLogs(this.challengeId).subscribe({
          next: logs => {
            this.logs = logs;
            this.logsLoaded = true;
            this.buildCheckIns();
            if (this.challenge) {
              this.loadLeaderboard();
            }
          },
          error: error => {
            console.error('Error loading challenge progress logs:', error);
            // the board can still stand on the backblasts alone
            this.logsLoaded = true;
            if (this.challenge) {
              this.loadLeaderboard();
            }
          },
        });
    this.subscriptions.push(logsSub);
  }

  ngOnDestroy() {
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  checkParticipation() {
    if (!this.user || !this.participants.length) {
      this.isParticipant = false;
      return;
    }
    const userId = this.user.email || this.user.uid;
    this.isParticipant = this.participants.some(p => p.userId === userId);
  }

  async loadLeaderboard() {
    if (!this.challenge) {
      this.leaderboard = [];
      this.ranks = [];
      this.board = undefined;
      this.summarize();
      return;
    }

    // Each of the three streams calls in as it lands; wait for the last, so
    // the board is never worked out (and shown empty) from half of them.
    if (!this.participantsLoaded || !this.logsLoaded) return;

    // If requireJoining is true, need at least one participant
    if (this.challenge.requireJoining !== false && !this.participants.length) {
      this.leaderboard = [];
      this.ranks = [];
      this.board = undefined;
      this.boardReady = true;
      this.summarize();
      return;
    }

    this.isLoading = true;

    try {
      const challenge = this.challenge;
      const backblasts = await this.backblastService.getAllData();
      const doubleDowns = challenge.metrics.doubleDowns ?
          await this.backblastService.getAllData(BBType.DOUBLEDOWN) :
          [];
      const allPax = await this.paxService.loadPaxData();

      const input: BoardInput = {
        challenge,
        columns: this.columns,
        participants: this.participants,
        logs: this.logs,
        customTotals:
            this.challengesService.customMetricTotals(challenge, this.logs),
        backblasts,
        doubleDowns,
        allPax,
      };
      const board = buildBoard(input);
      this.boardInput = input;
      this.board = board;
      this.leaderboard = board.entries;
      this.ranks = board.ranks;
      this.summarize();
    } catch (error) {
      console.error('Error loading leaderboard:', error);
      await this.showToast('Failed to load leaderboard', 'danger');
    } finally {
      this.isLoading = false;
      this.boardReady = true;
      this.rememberMine();
    }
  }

  /** The board isn't known yet: show its placeholder, not "nobody yet". */
  get boardPending(): boolean {
    return !this.boardReady ||
        (this.isLoading && this.leaderboard.length === 0);
  }

  /** Placeholder rows: one per PAX who joined when that's known, else a few. */
  get skeletonRows(): number[] {
    const known = this.joinRequired && this.participantsLoaded ?
        this.participants.length :
        6;
    return Array.from({length: Math.max(1, Math.min(known, 8))}, (_, i) => i);
  }

  /**
   * Placeholder tiles beside the timeline, as many as the board will bring:
   * on the board, goals met / out front, and the viewer's spot if he's in.
   */
  get skeletonKpis(): number[] {
    const mine = this.participants.some(
        p => this.myIds.has(p.userId.toLowerCase()) ||
            (!!p.paxName && this.myIds.has(p.paxName.toLowerCase())));
    return mine ? [0, 1, 2] : [0, 1];
  }

  /** False when everyone with a score is on the board automatically. */
  get joinRequired(): boolean {
    return this.challenge?.requireJoining !== false;
  }

  /** The viewer's row: signed in, or the PAX picked on this device. */
  isMe(entry: ChallengeLeaderboardEntry): boolean {
    return this.myIds.has(entry.userId.toLowerCase()) ||
        (!!entry.paxName && this.myIds.has(entry.paxName.toLowerCase()));
  }

  /** The numbers above the board: who's done, who leads, where you stand. */
  private summarize() {
    const hasGoals = this.getTotalGoal() > 0;
    this.hasGoals = hasGoals;
    this.percents = this.leaderboard.map(
        entry => Math.floor(this.getGoalCompletionPercent(entry)));
    this.finished = hasGoals ?
        this.leaderboard
            .filter(entry => this.getGoalCompletionPercent(entry) >= 100)
            .length :
        0;
    const leader = this.leaderboard[0];
    this.leaderScore = leader && this.challenge ?
        this.formatValue(leader, this.challenge.sortBy) :
        '';
    const mine = this.leaderboard.findIndex(entry => this.isMe(entry));
    this.myRank = mine >= 0 ? this.ranks[mine] : 0;
    this.myPercent = mine >= 0 ? this.percents[mine] : 0;
    this.myScore = mine >= 0 && this.challenge ?
        this.formatValue(this.leaderboard[mine], this.challenge.sortBy) :
        '';
    this.myBoardId =
        mine >= 0 ? this.leaderboard[mine].userId.toLowerCase() : '';
    this.pace = mine >= 0 && this.board && this.boardInput ?
        personalPace(this.boardInput, this.board, mine) :
        undefined;
    this.rememberMine();
    this.applyCheckInFilter();
  }

  /**
   * Note for the next visit whether he's on this board. Only a finished
   * board with the viewer known can say he isn't.
   */
  private rememberMine() {
    const key = MINE_KEY + this.challengeId;
    if (this.pace) {
      this.wasMine = true;
      localStorage.setItem(key, '1');
    } else if (this.boardReady && this.authKnown && !this.isLoading) {
      this.wasMine = false;
      localStorage.removeItem(key);
    }
  }

  /** His own progress is on screen, not the whole board. */
  get showMine(): boolean {
    return this.view === 'me' && (!!this.pace || this.minePending);
  }

  /**
   * His own progress is on its way: hold its place rather than flash the
   * board. True while the board loads for a PAX who is in the challenge, or
   * was last time, and for one who was last time until we know who's here.
   */
  get minePending(): boolean {
    if (this.view !== 'me' || this.pace) return false;
    if (this.timeline?.state === 'upcoming') return false;
    if (this.boardPending) {
      return this.wasMine || this.skeletonKpis.length > 2;
    }
    return this.wasMine && !this.authKnown;
  }

  /**
   * Too early to say whether the viewer is in the challenge, so too early
   * to pick which placeholder to show: his progress, or the board. It's a
   * moment, and nothing for that moment beats one placeholder swapped for
   * the other.
   */
  get undecided(): boolean {
    if (this.view !== 'me' || !this.boardPending || this.wasMine) return false;
    if (this.timeline?.state === 'upcoming') return false;
    const viewerKnown = this.authKnown && (!!this.user || this.paxKnown);
    return !viewerKnown || !this.participantsLoaded;
  }

  /** The board and its numbers are on screen (or their placeholders are). */
  get showBoard(): boolean {
    return !this.showMine && !this.undecided;
  }

  setView(view: 'me'|'all') {
    this.view = view;
    localStorage.setItem(VIEW_KEY, view);
    this.applyCheckInFilter();
  }

  /** The feed is down to the viewer's own: he asked, or it's his view. */
  get feedMine(): boolean {
    return this.checkInsMine || (this.view === 'me' && !!this.pace);
  }

  isCurrentUser(entry: ChallengeLeaderboardEntry): boolean {
    return !!this.user &&
        (entry.userId === this.user.email || entry.userId === this.user.uid);
  }

  /** Where today falls in the challenge's run. */
  private buildTimeline() {
    this.timeline =
        this.challenge ? challengeTimeline(this.challenge) : undefined;
  }



  /** A PAX's score on a metric, built-in or custom. */
  getValue(entry: ChallengeLeaderboardEntry, key: string): number {
    return boardValue(entry, key);
  }

  /** The goal set for a tracked metric, or 0 when it has none. */
  getGoal(key: string): number {
    return columnGoal(this.columns, key);
  }

  /** Short enough to sit inside the progress ring. */
  formatValue(entry: ChallengeLeaderboardEntry, key: string): string {
    const value = this.getValue(entry, key);
    if (this.isDoneMetric(key)) return value > 0 ? '\u2713' : '\u2013';
    return formatScore(value);
  }

  /** A one-time yes/no metric: shown as a tick, not a number. */
  isDoneMetric(key: string): boolean {
    return this.challenge?.customMetrics?.find(m => m.id === key)?.type ===
        'done';
  }

  trackByColumn(index: number, column: {key: string}): string {
    return column.key;
  }

  /** Share of all the goals a PAX has covered; see challenge-board. */
  getGoalCompletionPercent(entry: ChallengeLeaderboardEntry): number {
    return goalCompletionPercent(this.columns, entry);
  }

  /** Sum of all goal targets for metrics that are tracked and have goals. */
  getTotalGoal(): number {
    return totalGoal(this.columns);
  }

  trackByLeaderboardEntry(index: number, entry: ChallengeLeaderboardEntry):
      string {
    return entry.userId;
  }

  getPaxNameForUser(userId: string, allPax: any[]): string|undefined {
    return paxNameForUser(userId, allPax, this.participants);
  }

  /** Signed in, but the confirmation link was never clicked. */
  get unverified(): boolean {
    return !!this.user && !this.authService.isIn(this.user);
  }

  async joinChallenge() {
    if (!this.authService.isIn(this.user)) {
      // Save challenge ID to localStorage so we can auto-join after sign-in
      localStorage.setItem('pendingChallengeJoin', this.challengeId);
      await this.openLoginModal(this.user ? 'verify' : 'pick');
      return;
    }

    if (!this.challenge) {
      await this.showToast('Challenge not found', 'danger');
      return;
    }

    await this.performJoin();
  }

  private async performJoin() {
    if (!this.user || !this.challenge || this.isJoining) return;

    this.isJoining = true;

    try {
      const userId = this.user.email || this.user.uid;
      if (!userId) {
        throw new Error('User ID not available');
      }

      const pax = await this.paxService.getPaxByEmail(userId);
      const paxName = pax?.name;

      await this.challengesService.joinChallenge(
          this.challengeId, userId, paxName);
      await this.showToast('Successfully joined the challenge!', 'success');
      // Clear pending join from localStorage
      localStorage.removeItem('pendingChallengeJoin');
      // The participant list will update automatically via subscription
    } catch (error: any) {
      console.error('Error joining challenge:', error);
      await this.showToast(
          error.message || 'Failed to join challenge. Please try again.',
          'danger',
      );
    } finally {
      this.isJoining = false;
    }
  }

  async withdrawFromChallenge() {
    if (!this.user || !this.challenge) {
      return;
    }

    if (this.isWithdrawing) return;

    this.isWithdrawing = true;

    try {
      const userId = this.user.email || this.user.uid;
      if (!userId) {
        throw new Error('User ID not available');
      }

      await this.challengesService.withdrawFromChallenge(
          this.challengeId, userId);
      await this.showToast(
          'Successfully withdrew from the challenge', 'success');
      // The participant list will update automatically via subscription
    } catch (error: any) {
      console.error('Error withdrawing from challenge:', error);
      await this.showToast(
          error.message ||
              'Failed to withdraw from challenge. Please try again.',
          'danger',
      );
    } finally {
      this.isWithdrawing = false;
    }
  }

  async removeParticipant(userId: string) {
    if (!this.user || !this.challenge) {
      return;
    }

    const currentUserId = this.user.email || this.user.uid;
    const isRemovingSelf = userId === currentUserId;
    const isOwnerRemoving = this.isOwner();

    // Only allow if removing self or if owner is removing someone else
    if (!isRemovingSelf && !isOwnerRemoving) {
      return;
    }

    if (this.removingParticipant === userId) return;

    // Find participant name for confirmation message
    const participant = this.participants.find(p => p.userId === userId);
    const participantName = participant?.paxName || userId;

    // Show confirmation dialog
    const confirmed =
        await this.showRemoveConfirmation(isRemovingSelf, participantName);
    if (!confirmed) {
      return;
    }

    this.removingParticipant = userId;

    try {
      await this.challengesService.removeParticipant(this.challengeId, userId);
      const message = isRemovingSelf ?
          'Successfully withdrew from the challenge' :
          'Participant removed successfully';
      await this.showToast(message, 'success');
      // The participant list will update automatically via subscription
    } catch (error: any) {
      console.error('Error removing participant:', error);
      await this.showToast(
          error.message || 'Failed to remove participant. Please try again.',
          'danger',
      );
    } finally {
      this.removingParticipant = null;
    }
  }

  async deleteChallenge() {
    if (!this.user || !this.challenge || !this.isOwner()) {
      return;
    }

    if (this.isDeleting) return;

    // Show confirmation dialog
    const confirmed = await this.showDeleteConfirmation();
    if (!confirmed) {
      return;
    }

    this.isDeleting = true;

    try {
      await this.challengesService.deleteChallenge(this.challengeId);
      await this.showToast('Challenge deleted successfully', 'success');
      // Navigate back to challenges list
      this.router.navigateByUrl('/challenges');
    } catch (error: any) {
      console.error('Error deleting challenge:', error);
      await this.showToast(
          error.message || 'Failed to delete challenge. Please try again.',
          'danger',
      );
    } finally {
      this.isDeleting = false;
    }
  }

  private async showDeleteConfirmation(): Promise<boolean> {
    return new Promise(async resolve => {
      const alert = await this.alertController.create({
        header: 'Delete Challenge?',
        message: `Are you sure you want to delete "${
            this.challenge
                ?.name}"? This action cannot be undone. All participant data will be permanently removed.`,
        buttons: [
          {
            text: 'Cancel',
            role: 'cancel',
            handler: () => {
              resolve(false);
            },
          },
          {
            text: 'Delete',
            role: 'destructive',
            cssClass: 'alert-button-destructive',
            handler: () => {
              resolve(true);
            },
          },
        ],
      });

      await alert.present();
    });
  }

  private async showRemoveConfirmation(
      isRemovingSelf: boolean, participantName: string): Promise<boolean> {
    return new Promise(async resolve => {
      const header =
          isRemovingSelf ? 'Withdraw from Challenge?' : 'Remove Participant?';
      const message = isRemovingSelf ?
          'Are you sure you want to withdraw from this challenge? Your progress will be removed from the leaderboard.' :
          `Are you sure you want to remove ${
              participantName} from this challenge? Their progress will be removed from the leaderboard.`;

      const alert = await this.alertController.create({
        header,
        message,
        buttons: [
          {
            text: 'Cancel',
            role: 'cancel',
            handler: () => {
              resolve(false);
            },
          },
          {
            text: isRemovingSelf ? 'Withdraw' : 'Remove',
            role: 'destructive',
            cssClass: 'alert-button-destructive',
            handler: () => {
              resolve(true);
            },
          },
        ],
      });

      await alert.present();
    });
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

  getDateRange(): string {
    if (!this.challenge) return '';
    return `${this.formatDate(this.challenge.startDate)} - ${
        this.formatDate(this.challenge.endDate)}`;
  }

  getMetricsList(): string {
    return this.columns.map(col => col.label).join(', ');
  }

  getSortByLabel(): string {
    if (!this.challenge) return '';
    return rankedByLabel(this.challenge, this.columns);
  }

  /** The ranking metric, worded for the middle of a sentence. */
  get rankedBy(): string {
    return this.challenge ? rankedByPhrase(this.challenge, this.columns) : '';
  }

  /** How many headline tiles are showing, so an odd one can run full width. */
  get kpiCount(): number {
    if (this.boardPending) return 1 + this.skeletonKpis.length;
    return 2 + (this.leaderboard.length > 0 ? 1 : 0) + (this.myRank > 0 ? 1 : 0);
  }

  /** Word the newest check-ins for the feed under the leaderboard. */
  private buildCheckIns() {
    const metrics = this.challenge?.customMetrics ?? [];
    const millis = (log: ChallengeLog) =>
        log.createdAt?.toMillis ? log.createdAt.toMillis() : Date.now();
    this.allCheckIns =
        [...this.logs]
            .sort(
                (a, b) => b.date.localeCompare(a.date) || millis(b) - millis(a))
            .map(log => ({
                   id: log.id!,
                   userId: log.userId,
                   paxName: log.paxName,
                   summary:
                       metrics.filter(m => log.values?.[m.id] > 0)
                           .map(
                               m => m.type === 'total' ?
                                   `${log.values[m.id]} ${m.name}` :
                                   m.name)
                           .join(', '),
                   note: log.note,
                   dateLabel: this.checkInDateLabel(
                       log.date, log.createdAt?.toMillis?.()),
                 }))
            .filter(checkIn => !!checkIn.summary);
    this.applyCheckInFilter();
  }

  /**
   * The day a check-in counts for, plus the time it was logged. A check-in
   * logged for another day keeps to the date: its clock time belongs to
   * the day it was typed in, not the day it's for.
   */
  private checkInDateLabel(date: string, loggedAt?: number): string {
    const day = moment(date);
    const label = day.format('ddd, MMM D');
    // no timestamp yet (the write is still on its way): no time to show
    if (!loggedAt) return label;
    const logged = moment(loggedAt);
    return logged.isSame(day, 'day') ? `${label} · ${logged.format('h:mm A')}` :
                                       label;
  }

  get hasCheckIns(): boolean {
    return this.allCheckIns.length > 0;
  }

  /** The viewer is someone whose check-ins we could pick out. */
  get canFilterMine(): boolean {
    return this.myIds.size > 0;
  }

  /** How many the trimmed list leaves off. */
  get hiddenCheckIns(): number {
    return Math.max(0, this.checkInsMatching - this.checkIns.length);
  }

  setCheckInsMine(mine: boolean) {
    this.checkInsMine = mine;
    this.applyCheckInFilter();
  }

  toggleAllCheckIns() {
    this.showAllCheckIns = !this.showAllCheckIns;
    this.applyCheckInFilter();
  }

  private applyCheckInFilter() {
    const matching = this.feedMine ?
        this.allCheckIns.filter(checkIn => {
          const id = checkIn.userId.toLowerCase();
          return this.myIds.has(id) || id === this.myBoardId;
        }) :
        this.allCheckIns;
    this.checkInsMatching = matching.length;
    this.checkIns = this.showAllCheckIns ?
        matching :
        matching.slice(0, CHECK_INS_PREVIEW);
  }

  private myPax?: {name: string; email?: string};

  private rememberMyIds() {
    const ids = [
      this.user?.email,
      this.user?.uid,
      this.myPax?.email,
      this.myPax?.name,
    ];
    this.myIds = new Set(
        ids.filter((id): id is string => !!id).map(id => id.toLowerCase()));
    if (this.myIds.size === 0) this.checkInsMine = false;
    this.applyCheckInFilter();
    this.summarize();
  }

  /** The PAX who posted it, or the challenge creator, may change or remove it. */
  canManageCheckIn(checkIn: {userId: string}): boolean {
    if (!this.authService.isIn(this.user)) return false;
    const me = (this.user.email || this.user.uid || '').toLowerCase();
    return this.isOwner() || checkIn.userId.toLowerCase() === me;
  }

  /** Reopen a check-in to change its day, amounts or note. */
  async editCheckIn(checkIn: {id: string; userId: string}) {
    const log = this.logs.find(l => l.id === checkIn.id);
    if (!log || !this.challenge || !this.canManageCheckIn(checkIn)) return;
    const me = this.user?.email || this.user?.uid;
    if (!me) return;

    const modal = await this.modalController.create({
      component: LogProgressModalComponent,
      componentProps: {
        challenge: this.challenge,
        userId: log.userId,
        paxName: log.paxName,
        updatedBy: me,
        editing: log,
        logs: this.logs.filter(
            l => l.userId.toLowerCase() === log.userId.toLowerCase()),
        canReassign: this.isOwner(),
        allLogs: this.logs,
      },
      cssClass: 'log-progress-modal',
    });
    await modal.present();
    // The feed and leaderboard update on their own through the logs subscription
  }

  async deleteCheckIn(checkIn: {id: string; userId: string}) {
    if (!this.canManageCheckIn(checkIn) || this.deletingCheckIn) return;
    this.deletingCheckIn = checkIn.id;
    try {
      await this.challengesService.deleteCheckIn(checkIn.id);
      await this.showToast('Check-in removed', 'success');
    } catch (error: any) {
      console.error('Error removing check-in:', error);
      await this.showToast(
          error.message || 'Failed to remove check-in. Please try again.',
          'danger');
    } finally {
      this.deletingCheckIn = null;
    }
  }

  trackByCheckIn(index: number, checkIn: {id: string}): string {
    return checkIn.id;
  }

  hasCustomMetrics(): boolean {
    return (this.challenge?.customMetrics?.length ?? 0) > 0;
  }

  /** Whether the signed-in PAX can check in for himself right now. */
  canLogProgress(): boolean {
    if (!this.user || !this.challenge || !this.hasCustomMetrics()) return false;
    if (moment().format('YYYY-MM-DD') < this.challenge.startDate) return false;
    return this.isParticipant || this.challenge.requireJoining === false;
  }

  /**
   * Post a check-in: for the signed-in PAX, or, when the creator taps a
   * leaderboard row, for that PAX.
   */
  async openLogModal(entry?: ChallengeLeaderboardEntry) {
    if (!this.user || !this.challenge || !this.hasCustomMetrics()) return;
    const me = this.user.email || this.user.uid;
    if (!me) return;
    if (moment().format('YYYY-MM-DD') < this.challenge.startDate) {
      await this.showToast('This challenge hasn\'t started yet', 'warning');
      return;
    }

    let userId = me;
    let paxName: string|undefined;
    if (entry) {
      if (!this.isOwner() && entry.userId.toLowerCase() !== me.toLowerCase()) {
        return;
      }
      userId = entry.userId;
      paxName = entry.paxName;
    } else {
      paxName = this.participants.find(p => p.userId === me)?.paxName ??
          (await this.paxService.getPaxByEmail(me))?.name;
    }

    const modal = await this.modalController.create({
      component: LogProgressModalComponent,
      componentProps: {
        challenge: this.challenge,
        userId,
        paxName,
        updatedBy: me,
        logs: this.logs.filter(
            log => log.userId.toLowerCase() === userId.toLowerCase()),
        canReassign: this.isOwner(),
        allLogs: this.logs,
      },
      cssClass: 'log-progress-modal',
    });
    await modal.present();
    // The leaderboard updates on its own through the logs subscription
  }

  isOwner(): boolean {
    if (!this.user || !this.challenge) return false;
    return this.challenge.createdBy === this.user.email ||
        this.challenge.createdBy === this.user.uid;
  }

  async editChallenge() {
    if (!this.user || !this.isOwner() || !this.challenge) {
      return;
    }

    const modal = await this.modalController.create({
      component: CreateChallengeModalComponent,
      componentProps: {
        challengeToEdit: this.challenge,
        createdBy: this.user.email || this.user.uid,
      },
      cssClass: 'create-challenge-modal',
    });

    await modal.present();

    const {data} = await modal.onDidDismiss();
    if (data?.updated || data?.created) {
      // Challenge will automatically update via the subscription
    }
  }

  private async handlePendingJoin() {
    const pendingChallengeId = localStorage.getItem('pendingChallengeJoin');
    if (pendingChallengeId && pendingChallengeId === this.challengeId) {
      // Small delay to ensure everything is loaded
      setTimeout(() => {
        this.performJoin();
      }, 500);
    }
  }

  async openAddParticipantModal() {
    if (!this.challenge || !this.isOwner()) {
      return;
    }

    const existingParticipantIds = this.participants.map(p => p.userId);

    const modal = await this.modalController.create({
      component: AddParticipantModalComponent,
      componentProps: {
        challengeId: this.challengeId,
        existingParticipantIds,
      },
      cssClass: 'add-participant-modal',
    });

    await modal.present();

    const {data} = await modal.onDidDismiss();
    // Participants will automatically update via the subscription
  }

  goBack() {
    this.router.navigateByUrl('/challenges');
  }

  getProgressPercentage(entry: ChallengeLeaderboardEntry, metric: string):
      number {
    const goal = this.getGoal(metric);
    if (goal <= 0) return 0;
    return Math.min(
        100, Math.round((this.getValue(entry, metric) / goal) * 100));
  }

  hasMetGoal(entry: ChallengeLeaderboardEntry, metric: string): boolean {
    const goal = this.getGoal(metric);
    return goal > 0 && this.getValue(entry, metric) >= goal;
  }

  hasGoal(metric: string): boolean {
    return this.getGoal(metric) > 0;
  }

  getStrokeDashArray(radius: number = 20): number {
    return 2 * Math.PI * radius;
  }

  getStrokeDashOffset(
      entry: ChallengeLeaderboardEntry, metric: string,
      radius: number = 20): number {
    const circumference = 2 * Math.PI * radius;
    const progress = this.getProgressPercentage(entry, metric) / 100;
    return circumference * (1 - progress);
  }

  private async showToast(message: string, color: string) {
    const toast = await this.toastController.create({
      message,
      duration: 3000,
      color,
      position: 'top',
    });
    await toast.present();
  }
}
