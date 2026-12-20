import {Component, OnDestroy, OnInit} from '@angular/core';
import {combineLatest, from, of, Subscription} from 'rxjs';
import {switchMap} from 'rxjs/operators';
import {ChatChannel, ChatService} from 'src/app/services/chat.service';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {shortWhen} from 'src/app/util/chat-time';

import {canonicalAoName} from '../../../../constants';

interface Row {
  channel: ChatChannel;
  when: string;
  unread: boolean;
}

interface Section {
  title: string;
  rows: Row[];
}

const SEEN_KEY = 'f3.chat.seen';

/** When this man last had each channel open, by channel id. */
export function readSeen(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}');
  } catch (e) {
    return {};
  }
}

export function markSeen(channelId: string, ts: number) {
  try {
    const seen = readSeen();
    seen[channelId] = Math.max(seen[channelId] || 0, ts);
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch (e) {
    // private mode: nothing is remembered, every channel reads as new
  }
}

/**
 * Chat: every AO's and region's channel, the man's own AOs first. After the
 * F3 app design's Chat screen. Behind the `messaging` feature flag.
 */
@Component({
  selector: 'app-chat',
  templateUrl: './chat.page.html',
  styleUrls: ['./chat.page.scss'],
})
export class ChatPage implements OnInit, OnDestroy {
  sections: Section[] = [];
  loaded = false;
  failed = false;
  query = '';

  private channels: ChatChannel[] = [];
  private myAos = new Set<string>();
  private sub?: Subscription;

  constructor(
      private readonly chatService: ChatService,
      private readonly currentPaxService: CurrentPaxService,
  ) {}

  ngOnInit() {
    const myAos$ = this.currentPaxService.pax$.pipe(
        switchMap(pax => pax ? from(this.currentPaxService.getMyAos(pax.name)) :
                               of([])));
    this.sub = combineLatest([this.chatService.channels$(), myAos$]).subscribe({
      next: ([channels, aos]) => {
        this.channels = channels;
        this.myAos = new Set(aos.map(ao => canonicalAoName(ao.name)));
        this.loaded = true;
        this.build();
      },
      error: () => {
        this.loaded = true;
        this.failed = true;
      },
    });
  }

  ionViewWillEnter() {
    // a channel he just read is no longer new
    if (this.loaded) this.build();
  }

  ngOnDestroy() {
    this.sub?.unsubscribe();
  }

  onSearch(value: string|null|undefined) {
    this.query = (value || '').trim().toLowerCase();
    this.build();
  }

  trackSection(_: number, section: Section) {
    return section.title;
  }

  trackRow(_: number, row: Row) {
    return row.channel.id;
  }

  private build() {
    const seen = readSeen();
    const match = (channel: ChatChannel) => !this.query ||
        channel.title.toLowerCase().includes(this.query) ||
        channel.name.includes(this.query);
    const row = (channel: ChatChannel): Row => ({
      channel,
      when: shortWhen(channel.lastTs),
      unread: channel.lastTs > (seen[channel.id] || 0),
    });
    const latestFirst = (a: Row, b: Row) => b.channel.lastTs - a.channel.lastTs;
    const shown = this.channels.filter(match);
    const isMine = (channel: ChatChannel) => channel.kind === 'ao' &&
        this.myAos.has(canonicalAoName(channel.ao || ''));
    const mine = shown.filter(isMine).map(row).sort(latestFirst);
    const regions = shown.filter(channel => channel.kind === 'region')
                        .map(row)
                        .sort(latestFirst);
    const others =
        shown.filter(channel => channel.kind === 'ao' && !isMine(channel))
            .map(row)
            .sort(latestFirst);
    this.sections = [
      {title: 'Your AOs', rows: mine},
      {title: 'Regions', rows: regions},
      {title: mine.length ? 'Other AOs' : 'AOs', rows: others},
    ].filter(section => section.rows.length > 0);
  }
}
