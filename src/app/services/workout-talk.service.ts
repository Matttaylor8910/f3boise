import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {Observable} from 'rxjs';

export interface WorkoutComment {
  id: string;
  ts: number;
  name: string;
  authorUid: string;
  text: string;
}

/**
 * What the PAX say about one workout, on the workout's own page: kept under
 * workouts/<date>_<ao>/comments. Only for men with the `messaging` feature
 * flag, which firestore.rules enforces. Nothing here is posted to Slack.
 */
@Injectable({providedIn: 'root'})
export class WorkoutTalkService {
  constructor(private readonly firestore: AngularFirestore) {}

  /**
   * @param ao the AO's backblast name, e.g. "old glory"
   * @param date YYYY-MM-DD
   */
  key(ao: string, date: string): string {
    return `${date}_${ao.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  }

  comments$(key: string): Observable<WorkoutComment[]> {
    return this.firestore
        .collection<Omit<WorkoutComment, 'id'>>(
            `workouts/${key}/comments`, ref => ref.orderBy('ts'))
        .valueChanges({idField: 'id'}) as Observable<WorkoutComment[]>;
  }

  async comment(key: string, uid: string, name: string, text: string):
      Promise<void> {
    await this.firestore.collection(`workouts/${key}/comments`).add({
      ts: Date.now() / 1000,
      name,
      authorUid: uid,
      text: text.trim(),
    });
  }

  remove(key: string, commentId: string): Promise<void> {
    return this.firestore.doc(`workouts/${key}/comments/${commentId}`).delete();
  }
}
