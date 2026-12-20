import {Component, Input, OnChanges, OnDestroy} from '@angular/core';
import {ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {combineLatest, of, Subscription} from 'rxjs';
import {catchError, switchMap} from 'rxjs/operators';
import {AuthService} from 'src/app/services/auth.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {EventComment, EventGoing, EventTalkService} from 'src/app/services/event-talk.service';
import {FeatureFlagService} from 'src/app/services/feature-flag.service';
import {UtilService} from 'src/app/services/util.service';

/**
 * On an event's own sheet: say you're in, see who else is, and talk about
 * it. What the #events channel was for, attached to the event.
 *
 * Shows nothing unless the `messaging` feature is on for whoever is looking.
 */
@Component({
  selector: 'app-event-talk',
  templateUrl: './event-talk.component.html',
  styleUrls: ['./event-talk.component.scss'],
})
export class EventTalkComponent implements OnChanges, OnDestroy {
  @Input() eventId = '';

  on = false;
  going: EventGoing[] = [];
  comments: EventComment[] = [];
  draft = '';
  busy = false;

  private name = '';
  private sub?: Subscription;

  constructor(
      private readonly flags: FeatureFlagService,
      private readonly talk: EventTalkService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly authService: AuthService,
      private readonly utilService: UtilService,
      private readonly toastController: ToastController,
  ) {}

  ngOnChanges() {
    this.sub?.unsubscribe();
    this.on = false;
    if (!this.eventId) return;
    const talk$ = this.flags.has$('messaging').pipe(
        switchMap(on => on ? combineLatest([
          this.talk.going$(this.eventId),
          this.talk.comments$(this.eventId),
        ]) : of(undefined)),
        catchError(() => of(undefined)),
    );
    this.sub = combineLatest([talk$, this.currentPaxService.pax$])
                   .subscribe(([found, pax]) => {
                     this.on = !!found;
                     this.going = found?.[0] || [];
                     this.comments = found?.[1] || [];
                     this.name =
                         pax ? this.utilService.normalizeName(pax.name) : '';
                   });
  }

  ngOnDestroy() {
    this.sub?.unsubscribe();
  }

  get uid(): string {
    return this.authService.currentUser?.uid || '';
  }

  get canAct(): boolean {
    return !!this.name && !!this.uid;
  }

  get imIn(): boolean {
    return this.going.some(man => man.uid === this.uid);
  }

  get names(): string {
    return this.going.map(man => man.name).join(', ');
  }

  when(ts: number): string {
    const at = moment.unix(ts);
    return at.isSame(moment(), 'day') ? at.format('h:mm A') :
                                        at.format('MMM D, h:mm A');
  }

  async toggleGoing() {
    if (!this.canAct || this.busy) return;
    await this.run(
        () => this.talk.setGoing(this.eventId, this.uid, this.name, !this.imIn));
  }

  async send() {
    const text = this.draft.trim();
    if (!text || !this.canAct || this.busy) return;
    await this.run(async () => {
      await this.talk.comment(this.eventId, this.uid, this.name, text);
      this.draft = '';
    });
  }

  async remove(comment: EventComment) {
    if (comment.authorUid !== this.uid || this.busy) return;
    await this.run(() => this.talk.deleteComment(this.eventId, comment.id));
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
