import {Injectable} from '@angular/core';
import {AngularFireFunctions} from '@angular/fire/compat/functions';
import {firstValueFrom} from 'rxjs';

import {PreblastHcService} from './preblast-hc.service';

/** What a PAX can do about a beatdown that's coming up. */
export type PlanAction = 'hc'|'unhc'|'takeQ'|'dropQ'|'closeAo';

export interface PlanResult {
  /** How the F3 Nation side went: saved, skipped or failed. */
  nation: string;
  nationNote: string;
}

/** How long the list of preblasts that take HCs is reused. */
const MAX_AGE_MS = 60 * 1000;

interface CachedOpen {
  fetchedAt: number;
  open: Promise<Set<string>>;
}

/**
 * Committing to a beatdown from the app: an HC, or the Q. The server writes
 * it to Slack (the Q sheet, the preblast's HC list) and then to the
 * beatdown's F3 Nation event, under the signed-in PAX's name.
 */
@Injectable({providedIn: 'root'})
export class BeatdownPlanService {
  private readonly cache = new Map<string, CachedOpen>();

  constructor(
      private readonly functions: AngularFireFunctions,
      private readonly preblastHcService: PreblastHcService,
  ) {}

  /**
   * Whether an HC can be made from the app: the beatdown's preblast is up.
   * False when that can't be found out.
   * @param route the AO's backblast name, e.g. "war horse"
   * @param date YYYY-MM-DD
   */
  async takesHcs(route: string, date: string): Promise<boolean> {
    const open = await this.openOn(date);
    return open.has(`${date}|${route.toLowerCase().replace(/[^a-z0-9]/g, '')}`);
  }

  /**
   * Make the commitment, or take it back. Rejects with the server's own
   * words when Slack wouldn't have it.
   * @param start the beatdown's start as "HH:mm:ss", when known
   */
  async act(route: string, date: string, action: PlanAction, start = ''):
      Promise<PlanResult> {
    const result = await firstValueFrom(
        this.functions.httpsCallable<
            {ao: string, date: string, action: PlanAction, start: string},
            PlanResult>('beatdownPlan')({ao: route, date, action, start}));
    // the HC list in memory is from before this
    if (action === 'hc' || action === 'unhc') {
      this.preblastHcService.forget(date);
    }
    return result;
  }

  private openOn(date: string): Promise<Set<string>> {
    const cached = this.cache.get(date);
    if (cached && Date.now() - cached.fetchedAt < MAX_AGE_MS) {
      return cached.open;
    }
    const open =
        firstValueFrom(
            this.functions.httpsCallable<{dates: string[]}, {open: string[]}>(
                'beatdownPreblasts')({dates: [date]}))
            .then(answer => new Set(answer.open))
            .catch(() => {
              this.cache.delete(date);  // let the next lookup try again
              return new Set<string>();
            });
    this.cache.set(date, {fetchedAt: Date.now(), open});
    return open;
  }
}
