import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import firebase from 'firebase/compat/app';
import {Observable, of} from 'rxjs';
import {map, switchMap, take} from 'rxjs/operators';

import {canonicalAoName} from '../../../constants';

/** Who wrote a message. From Slack he has a Slack id; from the app, a uid. */
export interface ChatAuthor {
  name: string;
  avatar?: string;
  slackId?: string;
}

export interface ChatReaction {
  name: string;
  emoji?: string;
  label: string;
  count: number;
}

export interface ChatReply {
  ts: number;
  author: ChatAuthor;
  text: string;
  reactions?: ChatReaction[];
  images?: number;
  source: 'slack'|'app';
  authorUid?: string;
}

/** A preblast or backblast, as BoiseBot posted it. */
export interface ChatBlast {
  title: string;
  date: string;
  time?: string;
  qs: string[];
  fields?: {label: string; value: string}[];
  pax?: string[];
  count?: number;
  body?: string;
}

export interface ChatMessage {
  id: string;
  /** Seconds since 1970, with Slack's fraction: also the sort order. */
  ts: number;
  kind: 'message'|'preblast'|'backblast';
  author: ChatAuthor;
  text: string;
  blast?: ChatBlast;
  reactions: ChatReaction[];
  hcCount: number;
  images: number;
  replies: ChatReply[];
  replyCount: number;
  source: 'slack'|'app';
  authorUid?: string;
}

export interface ChatChannel {
  id: string;
  /** Slack's name for it: ao-bleach. */
  name: string;
  title: string;
  kind: 'ao'|'region';
  /** The AO's name on its stats page, for an AO's channel. */
  ao?: string;
  members: number;
  messageCount: number;
  lastTs: number;
  lastAuthor: string;
  lastPreview: string;
}

/** How many of a channel's latest posts a screen loads. */
const PAGE = 80;

/**
 * The app's own conversation: a channel per AO and region, in Firestore
 * under chatChannels. It starts as a copy of the last month of Slack
 * (scripts/slack-chat-backfill.js); what a man writes here stays here and
 * is not posted to Slack. Only for men with the `messaging` feature flag,
 * which firestore.rules enforces.
 */
@Injectable({providedIn: 'root'})
export class ChatService {
  constructor(private readonly firestore: AngularFirestore) {}

  channels$(): Observable<ChatChannel[]> {
    return this.firestore.collection<Omit<ChatChannel, 'id'>>('chatChannels')
        .valueChanges({idField: 'id'}) as Observable<ChatChannel[]>;
  }

  channel$(id: string): Observable<ChatChannel|undefined> {
    return this.firestore.doc<Omit<ChatChannel, 'id'>>(`chatChannels/${id}`)
        .valueChanges({idField: 'id'}) as Observable<ChatChannel|undefined>;
  }

  /** The channel that belongs to an AO, by any of the AO's spellings. */
  channelForAo$(ao: string): Observable<ChatChannel|undefined> {
    const wanted = canonicalAoName(ao);
    return this.channels$().pipe(map(
        channels => channels.find(
            channel => channel.kind === 'ao' &&
                canonicalAoName(channel.ao || '') === wanted)));
  }

  /** A channel's latest posts, oldest first. */
  messages$(channelId: string): Observable<ChatMessage[]> {
    return this.firestore
        .collection<Omit<ChatMessage, 'id'>>(
            `chatChannels/${channelId}/messages`,
            ref => ref.orderBy('ts', 'desc').limit(PAGE))
        .valueChanges({idField: 'id'})
        .pipe(map(rows => (rows as ChatMessage[]).slice().reverse()));
  }

  /**
   * The conversation under one workout's preblast, or one backblast: found
   * by the AO and the day. Undefined when there isn't one on record.
   */
  blast$(ao: string, kind: 'preblast'|'backblast', date: string):
      Observable<{channelId: string, message: ChatMessage}|undefined> {
    const wanted = canonicalAoName(ao);
    return this.channels$().pipe(
        take(1),
        map(channels => channels.find(
                channel => channel.kind === 'ao' &&
                    canonicalAoName(channel.ao || '') === wanted)),
        switchMap(channel => {
          if (!channel) return of(undefined);
          return this.firestore
              .collection<Omit<ChatMessage, 'id'>>(
                  `chatChannels/${channel.id}/messages`,
                  ref => ref.where('blastKey', '==', `${kind}|${date}`).limit(1))
              .valueChanges({idField: 'id'})
              .pipe(map(rows => rows.length ? {
                channelId: channel.id,
                message: rows[0] as ChatMessage,
              } : undefined));
        }),
    );
  }

  /** Post to a channel. In the app only: nothing goes to Slack. */
  async send(channelId: string, author: ChatAuthor, uid: string, text: string):
      Promise<void> {
    const ts = Date.now() / 1000;
    const clean = text.trim();
    const channel = this.firestore.doc(`chatChannels/${channelId}`);
    await channel.collection('messages').add({
      ts,
      kind: 'message',
      author,
      authorUid: uid,
      text: clean,
      reactions: [],
      hcCount: 0,
      images: 0,
      replies: [],
      replyCount: 0,
      source: 'app',
    });
    await channel.update({
      lastTs: ts,
      lastAuthor: author.name,
      lastPreview: clean.replace(/\s+/g, ' ').slice(0, 140),
    });
  }

  /** Reply under a post. In the app only. */
  async reply(
      channelId: string, messageId: string, author: ChatAuthor, uid: string,
      text: string): Promise<void> {
    const reply: ChatReply = {
      ts: Date.now() / 1000,
      author,
      authorUid: uid,
      text: text.trim(),
      source: 'app',
    };
    await this.firestore.doc(`chatChannels/${channelId}/messages/${messageId}`)
        .update({
          replies: firebase.firestore.FieldValue.arrayUnion(reply),
          replyCount: firebase.firestore.FieldValue.increment(1),
        });
  }
}
