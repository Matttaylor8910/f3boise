import {Component, Input, OnChanges, OnDestroy, SimpleChanges} from '@angular/core';
import {ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {combineLatest, of, Subscription} from 'rxjs';
import {catchError, switchMap} from 'rxjs/operators';
import {AuthService} from 'src/app/services/auth.service';
import {ChatMessage, ChatReaction, ChatService} from 'src/app/services/chat.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {FeatureFlagService} from 'src/app/services/feature-flag.service';
import {UtilService} from 'src/app/services/util.service';
import {WorkoutComment, WorkoutTalkService} from 'src/app/services/workout-talk.service';

interface Line {
  /** Set for a comment written in the app, which its author can delete. */
  id?: string;
  ts: number;
  name: string;
  text: string;
  mine: boolean;
  images?: number;
  reactions?: ChatReaction[];
}

/**
 * Comments on one workout, on that workout's page: what was said under its
 * preblast in Slack, and what the men say here, in one run by time.
 *
 * Shows nothing unless the `messaging` feature is on for whoever is looking.
 */
@Component({
  selector: 'app-workout-talk',
  templateUrl: './workout-talk.component.html',
  styleUrls: ['./workout-talk.component.scss'],
})
export class WorkoutTalkComponent implements OnChanges, OnDestroy {
  /** The AO's backblast name. */
  @Input() ao = '';
  /** YYYY-MM-DD */
  @Input() date = '';
  /** The workout's preblast as Slack had it, when there is one on record. */
  @Input() thread?: ChatMessage;
  /** The AO's channel, where that preblast and its thread live. */
  @Input() channelId = '';

  on = false;
  lines: Line[] = [];
  draft = '';
  busy = false;

  private key = '';
  private name = '';
  private comments: WorkoutComment[] = [];
  private sub?: Subscription;

  constructor(
      private readonly flags: FeatureFlagService,
      private readonly talk: WorkoutTalkService,
      private readonly chat: ChatService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly authService: AuthService,
      private readonly utilService: UtilService,
      private readonly toastController: ToastController,
  ) {}

  ngOnChanges(changes: SimpleChanges) {
    if (!changes['ao'] && !changes['date']) {
      // only the thread moved on
      this.lay();
      return;
    }
    this.sub?.unsubscribe();
    this.on = false;
    this.comments = [];
    this.lines = [];
    if (!this.ao || !this.date) return;
    this.key = this.talk.key(this.ao, this.date);
    const comments$ = this.flags.has$('messaging').pipe(
        switchMap(on => on ? this.talk.comments$(this.key) : of(undefined)),
        // no comments is no reason to trouble the page they sit on
        catchError(() => of(undefined)),
    );
    this.sub = combineLatest([comments$, this.currentPaxService.pax$])
                   .subscribe(([comments, pax]) => {
                     this.on = !!comments;
                     this.comments = comments || [];
                     this.name =
                         pax ? this.utilService.normalizeName(pax.name) : '';
                     this.lay();
                   });
  }

  ngOnDestroy() {
    this.sub?.unsubscribe();
  }

  get uid(): string {
    return this.authService.currentUser?.uid || '';
  }

  get canSend(): boolean {
    return !!this.name && !!this.uid;
  }

  when(ts: number): string {
    const at = moment.unix(ts);
    return at.isSame(moment(), 'day') ? at.format('h:mm A') :
                                        at.format('MMM D, h:mm A');
  }

  trackLine(_: number, line: Line) {
    return line.id || `${line.ts}|${line.name}`;
  }

  async send() {
    const text = this.draft.trim();
    if (!text || !this.canSend || this.busy) return;
    await this.run(async () => {
      // with a preblast on record the talk is its thread, so what is said
      // here shows in the channel too and outlives the workout
      if (this.thread && this.channelId) {
        await this.chat.reply(
            this.channelId, this.thread.id, {name: this.name}, this.uid, text);
      } else {
        await this.talk.comment(this.key, this.uid, this.name, text);
      }
      this.draft = '';
    });
  }

  async remove(line: Line) {
    if (!line.id || !line.mine || this.busy) return;
    await this.run(() => this.talk.remove(this.key, line.id!));
  }

  private lay() {
    const uid = this.uid;
    const said: Line[] = (this.thread?.replies || []).map(reply => ({
      ts: reply.ts,
      name: reply.author.name,
      text: reply.text,
      mine: false,
      images: reply.images,
      reactions: reply.reactions,
    }));
    const here: Line[] = this.comments.map(comment => ({
      id: comment.id,
      ts: comment.ts,
      name: comment.name,
      text: comment.text,
      mine: comment.authorUid === uid,
    }));
    this.lines = [...said, ...here].sort((a, b) => a.ts - b.ts);
  }

  private async run(work: () => Promise<void>) {
    this.busy = true;
    try {
      await work();
    } catch (e) {
      const toast = await this.toastController.create({
        message: 'That didn\'t save. Try again.',
        duration: 3000,
        color: 'danger',
        position: 'top',
      });
      await toast.present();
    } finally {
      this.busy = false;
    }
  }
}
