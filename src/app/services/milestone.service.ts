import {Injectable} from '@angular/core';
import {Backblast} from 'types';

/** Century milestones: 100, 200, 300, ... */
export const MILESTONE_STEP = 100;

/** A PAX and the century they crossed, or are about to. */
export interface PaxMilestone {
  /** Name as the backblast or HC list has it. */
  name: string;
  milestone: number;
}

/** Who crossed a century of beatdowns where, and who is one post away. */
@Injectable({providedIn: 'root'})
export class MilestoneService {
  /**
   * The PAX whose post at this backblast was a century one. `allBds` is the
   * full list, newest first, as the backblast service returns it.
   */
  hitAt(backblastId: string, allBds: Backblast[]): PaxMilestone[] {
    const counts = new Map<string, number>();
    // walk oldest → newest so the running totals are right
    for (let i = allBds.length - 1; i >= 0; i--) {
      const bb = allBds[i];
      const here = bb.id === backblastId;
      const hit: PaxMilestone[] = [];
      for (const name of bb.pax) {
        const lower = name.toLowerCase();
        const count = (counts.get(lower) ?? 0) + 1;
        counts.set(lower, count);
        if (here && count % MILESTONE_STEP === 0) {
          hit.push({name, milestone: count});
        }
      }
      if (here) return hit;
    }
    return [];
  }

  /**
   * The backblast where this PAX's post count reached the milestone, if the
   * list reaches back that far.
   */
  findHit(name: string, milestone: number, allBds: Backblast[]):
      Backblast|undefined {
    const lower = name.toLowerCase();
    let count = 0;
    for (let i = allBds.length - 1; i >= 0; i--) {
      const bb = allBds[i];
      if (!bb.pax.some(pax => pax.toLowerCase() === lower)) continue;
      if (++count === milestone) return bb;
    }
    return undefined;
  }

  /**
   * PAX exactly one post short of a century, by lowercase name, with the
   * milestone their next beatdown will be.
   */
  oneAway(allBds: Backblast[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const bb of allBds) {
      for (const name of bb.pax) {
        const lower = name.toLowerCase();
        counts.set(lower, (counts.get(lower) ?? 0) + 1);
      }
    }
    const due = new Map<string, number>();
    for (const [name, count] of counts) {
      if ((count + 1) % MILESTONE_STEP === 0) due.set(name, count + 1);
    }
    return due;
  }
}
