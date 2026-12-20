import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {Observable} from 'rxjs';

/** A man who has said he's in for an event. The document id is his uid. */
export interface EventGoing {
  uid: string;
  name: string;
  at: number;
}

export interface EventComment {
  id: string;
  ts: number;
  name: string;
  authorUid: string;
  text: string;
}

/**
 * What the PAX say about an event, on the event itself: who is in, and
 * comments. Kept under the event (events/<id>/going, events/<id>/comments).
 * Only for men with the `messaging` feature flag, which firestore.rules
 * enforces.
 */
@Injectable({providedIn: 'root'})
export class EventTalkService {
  constructor(private readonly firestore: AngularFirestore) {}

  going$(eventId: string): Observable<EventGoing[]> {
    return this.firestore
        .collection<Omit<EventGoing, 'uid'>>(
            `events/${eventId}/going`, ref => ref.orderBy('at'))
        .valueChanges({idField: 'uid'}) as Observable<EventGoing[]>;
  }

  comments$(eventId: string): Observable<EventComment[]> {
    return this.firestore
        .collection<Omit<EventComment, 'id'>>(
            `events/${eventId}/comments`, ref => ref.orderBy('ts'))
        .valueChanges({idField: 'id'}) as Observable<EventComment[]>;
  }

  setGoing(eventId: string, uid: string, name: string, going: boolean):
      Promise<void> {
    const doc = this.firestore.doc(`events/${eventId}/going/${uid}`);
    return going ? doc.set({name, at: Date.now() / 1000}) : doc.delete();
  }

  async comment(eventId: string, uid: string, name: string, text: string):
      Promise<void> {
    await this.firestore.collection(`events/${eventId}/comments`).add({
      ts: Date.now() / 1000,
      name,
      authorUid: uid,
      text: text.trim(),
    });
  }

  deleteComment(eventId: string, commentId: string): Promise<void> {
    return this.firestore.doc(`events/${eventId}/comments/${commentId}`)
        .delete();
  }
}
