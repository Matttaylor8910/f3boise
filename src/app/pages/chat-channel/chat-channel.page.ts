import {Component, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {ActivatedRoute} from '@angular/router';
import {IonContent, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {AuthService} from 'src/app/services/auth.service';
import {ChatAuthor, ChatChannel, ChatMessage, ChatService} from 'src/app/services/chat.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {UtilService} from 'src/app/services/util.service';
import {dayLabel} from 'src/app/util/chat-time';

import {markSeen} from '../chat/chat.page';

interface Item {
  message: ChatMessage;
  /** Set on the first message of a day. */
  day?: string;
  time: string;
  /** "Mon, Dec 7 · 5:15 AM" for a preblast or backblast. */
  blastWhen?: string;
}

interface Pin {
  item: Item;
  label: string;
}

/** Backblasts longer than this open folded. */
const LONG_BODY = 320;

/**
 * One channel: the next workout's preblast pinned on top, then the
 * conversation, with preblasts, backblasts and the threads under them.
 * After the F3 app design's "AO channel + preblast" screen. Behind the
 * `messaging` feature flag.
 */
@Component({
  selector: 'app-chat-channel',
  templateUrl: './chat-channel.page.html',
  styleUrls: ['./chat-channel.page.scss'],
})
export class ChatChannelPage implements OnInit, OnDestroy {
  @ViewChild(IonContent) content?: IonContent;

  readonly channelId: string;
  channel?: ChatChannel;
  items: Item[] = [];
  /**
   * What's timely, kept on top as one-line pins: the preblast for the next
   * workout until it has happened, and the backblast for a day after.
   */
  pins: Pin[] = [];
  loaded = false;
  failed = false;

  /** Threads that are open, and backblasts unfolded, by message id. */
  readonly open = new Set<string>();
  readonly unfolded = new Set<string>();
  /** What he is typing under each open thread. */
  readonly drafts: Record<string, string> = {};
  draft = '';
  sending = false;

  private me?: ChatAuthor;
  private subs: Subscription[] = [];
  private count = 0;

  constructor(
      route: ActivatedRoute,
      private readonly chatService: ChatService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly authService: AuthService,
      private readonly utilService: UtilService,
      private readonly toastController: ToastController,
  ) {
    this.channelId = route.snapshot.params['id'];
  }

  ngOnInit() {
    this.subs.push(
        this.chatService.channel$(this.channelId).subscribe({
          next: channel => this.channel = channel,
          error: () => this.failed = true,
        }),
        this.chatService.messages$(this.channelId).subscribe({
          next: messages => this.show(messages),
          error: () => {
            this.loaded = true;
            this.failed = true;
          },
        }),
        this.currentPaxService.pax$.subscribe(pax => {
          this.me = pax ? {
            name: this.utilService.normalizeName(pax.name),
            avatar: pax.img_url || '',
          } : undefined;
        }),
    );
  }

  ngOnDestroy() {
    this.subs.forEach(sub => sub.unsubscribe());
  }

  get canSend(): boolean {
    return !!this.me && !!this.authService.currentUser;
  }

  isLong(message: ChatMessage): boolean {
    return (message.blast?.body || '').length > LONG_BODY;
  }

  toggleThread(message: ChatMessage) {
    this.open.has(message.id) ? this.open.delete(message.id) :
                                this.open.add(message.id);
  }

  toggleFold(message: ChatMessage) {
    this.unfolded.has(message.id) ? this.unfolded.delete(message.id) :
                                    this.unfolded.add(message.id);
  }

  trackItem(_: number, item: Item) {
    return item.message.id;
  }

  timeOf(ts: number): string {
    return moment.unix(ts).format('h:mm A');
  }

  async send() {
    const text = this.draft.trim();
    const uid = this.authService.currentUser?.uid;
    if (!text || !this.me || !uid || this.sending) return;
    this.sending = true;
    try {
      await this.chatService.send(this.channelId, this.me, uid, text);
      this.draft = '';
    } catch (e) {
      await this.sorry();
    } finally {
      this.sending = false;
    }
  }

  async sendReply(message: ChatMessage) {
    const text = (this.drafts[message.id] || '').trim();
    const uid = this.authService.currentUser?.uid;
    if (!text || !this.me || !uid || this.sending) return;
    this.sending = true;
    try {
      await this.chatService.reply(
          this.channelId, message.id, this.me, uid, text);
      this.drafts[message.id] = '';
    } catch (e) {
      await this.sorry();
    } finally {
      this.sending = false;
    }
  }

  private show(messages: ChatMessage[]) {
    let lastDay = '';
    this.items = messages.map(message => {
      const day = dayLabel(message.ts);
      const item: Item = {
        message,
        time: this.timeOf(message.ts),
        ...(day !== lastDay ? {day} : {}),
        ...(message.blast ? {blastWhen: this.blastWhen(message)} : {}),
      };
      lastDay = day;
      return item;
    });
    this.pins = this.pinsFor(this.items);
    this.loaded = true;
    const last = messages[messages.length - 1];
    if (last) markSeen(this.channelId, last.ts);
    // land on the latest, and follow new posts down
    if (messages.length !== this.count) {
      this.count = messages.length;
      setTimeout(() => this.content?.scrollToBottom(0), 60);
    }
  }

  private pinsFor(items: Item[]): Pin[] {
    const today = moment().format('YYYY-MM-DD');
    const yesterday = moment().subtract(1, 'day').format('YYYY-MM-DD');
    const dateOf = (item: Item) => item.message.blast?.date || '';
    const backblasts = items.filter(item => item.message.kind === 'backblast');
    const written = new Set(backblasts.map(dateOf));
    const pins: Pin[] = [];
    // the latest write-up, while it's still what the men are talking about
    const recent = backblasts.filter(item => dateOf(item) >= yesterday)
                       .sort((a, b) => dateOf(b).localeCompare(dateOf(a)))[0];
    if (recent) {
      pins.push({
        item: recent,
        label: dateOf(recent) === today ? 'Today\'s backblast' :
                                          'Yesterday\'s backblast',
      });
    }
    // the next workout, until its backblast says it has happened
    const next = items
                     .filter(item => item.message.kind === 'preblast' &&
                                 dateOf(item) >= today && !written.has(dateOf(item)))
                     .sort((a, b) => dateOf(a).localeCompare(dateOf(b)))[0];
    if (next) pins.push({item: next, label: `Next up · ${next.blastWhen}`});
    return pins;
  }

  /** From a pin to its post in the flow, with the talk under it open. */
  jumpTo(item: Item) {
    this.open.add(item.message.id);
    setTimeout(() => {
      document.getElementById(`m-${item.message.id}`)
          ?.scrollIntoView({behavior: 'smooth', block: 'start'});
    });
  }

  private blastWhen(message: ChatMessage): string {
    const blast = message.blast!;
    const date = moment(blast.date, 'YYYY-MM-DD');
    if (!date.isValid()) return '';
    const time = moment(blast.time || '', 'HH:mm');
    return date.format('ddd, MMM D') +
        (blast.time && time.isValid() ? ` · ${time.format('h:mm A')}` : '');
  }

  private async sorry() {
    const toast = await this.toastController.create({
      message: 'That didn\'t send. Try again.',
      duration: 3000,
      color: 'danger',
      position: 'top',
    });
    await toast.present();
  }
}
