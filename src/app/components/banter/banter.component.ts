import {Component, Input, OnChanges, OnDestroy} from '@angular/core';
import {ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {combineLatest, of, Subscription} from 'rxjs';
import {catchError, switchMap} from 'rxjs/operators';
import {AuthService} from 'src/app/services/auth.service';
import {ChatAuthor, ChatMessage, ChatService} from 'src/app/services/chat.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {FeatureFlagService} from 'src/app/services/feature-flag.service';
import {UtilService} from 'src/app/services/util.service';

/**
 * The talk around one workout: under its preblast before, under its
 * backblast after. It sits on the workout's own page, where a man HCs or
 * reads the write-up, in place of a thread in a channel.
 *
 * Shows nothing unless the `messaging` feature is on for whoever is looking
 * and there is a preblast or backblast on record for that AO and day.
 */
@Component({
  selector: 'app-banter',
  templateUrl: './banter.component.html',
  styleUrls: ['./banter.component.scss'],
})
export class BanterComponent implements OnChanges, OnDestroy {
  /** The AO, by any of its spellings. */
  @Input() ao = '';
  /** YYYY-MM-DD */
  @Input() date = '';
  @Input() kind: 'preblast'|'backblast' = 'backblast';

  message?: ChatMessage;
  draft = '';
  sending = false;

  channelId = '';
  private me?: ChatAuthor;
  private sub?: Subscription;

  constructor(
      private readonly flags: FeatureFlagService,
      private readonly chatService: ChatService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly authService: AuthService,
      private readonly utilService: UtilService,
      private readonly toastController: ToastController,
  ) {}

  ngOnChanges() {
    this.sub?.unsubscribe();
    this.message = undefined;
    if (!this.ao || !this.date) return;
    const thread$ = this.flags.has$('messaging').pipe(
        switchMap(on => on ? this.chatService.blast$(this.ao, this.kind, this.date) :
                             of(undefined)),
        // no thread is no reason to trouble the page it sits on
        catchError(() => of(undefined)),
    );
    this.sub = combineLatest([thread$, this.currentPaxService.pax$])
                   .subscribe(([found, pax]) => {
                     this.message = found?.message;
                     this.channelId = found?.channelId || '';
                     this.me = pax ? {
                       name: this.utilService.normalizeName(pax.name),
                       avatar: pax.img_url || '',
                     } : undefined;
                   });
  }

  ngOnDestroy() {
    this.sub?.unsubscribe();
  }

  get canSend(): boolean {
    return !!this.me && !!this.authService.currentUser;
  }

  when(ts: number): string {
    const at = moment.unix(ts);
    return at.isSame(moment(), 'day') ? at.format('h:mm A') :
                                        at.format('MMM D, h:mm A');
  }

  async send() {
    const text = this.draft.trim();
    const uid = this.authService.currentUser?.uid;
    if (!text || !this.me || !uid || !this.message || this.sending) return;
    this.sending = true;
    try {
      await this.chatService.reply(
          this.channelId, this.message.id, this.me, uid, text);
      this.draft = '';
    } catch (e) {
      const toast = await this.toastController.create({
        message: 'That didn\'t send. Try again.',
        duration: 3000,
        color: 'danger',
        position: 'top',
      });
      await toast.present();
    } finally {
      this.sending = false;
    }
  }
}
