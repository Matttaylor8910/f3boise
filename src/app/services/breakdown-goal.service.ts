import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import firebase from 'firebase/compat/app';
import {firstValueFrom} from 'rxjs';

import {AuthService} from './auth.service';

export const BREAKDOWN_GOALS_COLLECTION = 'breakdownGoals';
/** The most a goal can say. firestore.rules holds it to the same. */
export const GOAL_MAX = 80;

/**
 * What kind of goal it is. The ones picked from the suggestions can be
 * checked against the year's numbers; `own` is his words and nothing more.
 */
export type GoalKind = 'posts'|'qs'|'fng'|'own';

/** What a man said he'd do with the year ahead. */
export interface BreakdownGoal {
  /** The year it is for: the one after the Breakdown he set it in. */
  forYear: number;
  /** His F3 name, lowercased, as the stats know him. */
  paxName: string;
  /** The goal, in the words he saw or typed. */
  text: string;
  kind: GoalKind;
  /** The number to reach, for the kinds that have one. */
  target?: number;
}

/** localStorage: a goal set while he wasn't signed in, kept until he is. */
const PENDING_KEY = 'breakdownGoalPending';

/**
 * The goal a man sets at the end of his Beatdown Breakdown, kept at
 * `breakdownGoals/{forYear}_{his uid}` for next year's Breakdown to bring
 * back up: one a year, and setting it again replaces it.
 *
 * A man can reach the end of his story without being signed in (his link
 * let him in and his session is still catching up). His goal waits on the
 * device and is saved the next time he is in.
 */
@Injectable({providedIn: 'root'})
export class BreakdownGoalService {
  constructor(
      private readonly firestore: AngularFirestore,
      private readonly auth: AuthService,
  ) {
    this.auth.verifiedUser$.subscribe(user => {
      if (user) void this.flush();
    });
  }

  /**
   * The goal he has set for a year, if any: the saved one, or the one still
   * waiting on this device.
   */
  async load(forYear: number, paxName: string): Promise<BreakdownGoal|undefined> {
    const waiting = readPending();
    if (waiting?.forYear === forYear && waiting.paxName === paxName) {
      return waiting;
    }
    const uid = this.uid();
    if (!uid) return undefined;
    try {
      const snap = await firstValueFrom(
          this.firestore.doc(`${BREAKDOWN_GOALS_COLLECTION}/${forYear}_${uid}`)
              .get());
      const data = snap.data() as BreakdownGoal | undefined;
      return snap.exists && data?.paxName === paxName ? data : undefined;
    } catch (e) {
      return undefined;
    }
  }

  /**
   * Keep his goal. Never fails as far as he is concerned: what can't be
   * saved now waits on the device.
   */
  async save(goal: BreakdownGoal): Promise<void> {
    goal = {...goal, text: goal.text.trim().slice(0, GOAL_MAX)};
    if (!this.uid()) {
      writePending(goal);
      return;
    }
    try {
      await this.write(goal);
      clearPending();
    } catch (e) {
      writePending(goal);
    }
  }

  private uid(): string|undefined {
    return this.auth.isIn() ? this.auth.currentUser?.uid : undefined;
  }

  private async flush(): Promise<void> {
    const waiting = readPending();
    if (!waiting || !this.uid()) return;
    try {
      await this.write(waiting);
      clearPending();
    } catch (e) {
      // still waiting: the next sign-in tries again
    }
  }

  private async write(goal: BreakdownGoal): Promise<void> {
    const uid = this.uid();
    if (!uid) throw new Error('Not signed in.');
    await this.firestore
        .doc(`${BREAKDOWN_GOALS_COLLECTION}/${goal.forYear}_${uid}`)
        .set({
          uid,
          forYear: goal.forYear,
          paxName: goal.paxName,
          text: goal.text,
          kind: goal.kind,
          ...(goal.target ? {target: goal.target} : {}),
          setAt: firebase.firestore.FieldValue.serverTimestamp(),
        });
  }
}

function readPending(): BreakdownGoal|undefined {
  try {
    const goal = JSON.parse(localStorage.getItem(PENDING_KEY) ?? '');
    return typeof goal?.text === 'string' && typeof goal?.forYear === 'number' ?
        goal :
        undefined;
  } catch (e) {
    return undefined;
  }
}

function writePending(goal: BreakdownGoal): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(goal));
  } catch (e) {
    // no storage: nothing to keep it in
  }
}

function clearPending(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch (e) {
    // nothing to clear
  }
}
