import {Injectable} from '@angular/core';
import * as moment from 'moment';
import {BehaviorSubject, combineLatest, from, Observable, of} from 'rxjs';
import {map, shareReplay, switchMap} from 'rxjs/operators';
import {Backblast, Pax} from 'types';

import {REGION, regionOfAo} from '../../../constants';

import {AuthService, MemberClaim} from './auth.service';
import {BackblastService} from './backblast.service';
import {PaxService} from './pax.service';
import {UtilService} from './util.service';

/** An AO the current PAX posts at regularly. */
export interface MyAo {
  /** Raw AO name as it appears in backblasts (lowercase, e.g. "bleach"). */
  name: string;
  /** Display name, e.g. "Bleach". */
  normalizedName: string;
  /** Posts at this AO inside the lookback window. */
  posts: number;
}

/** Where the current PAX came from. */
export type PaxSource =
    /** Matched by the signed-in, email-confirmed Firebase user: real auth. */
    'auth'|
    /** The user told us who they are, with no proof: personalization only. */
    'chosen';

export interface CurrentPax {
  pax: Pax;
  source: PaxSource;
}

/** localStorage key holding the self-identified PAX name. */
const CHOSEN_PAX_KEY = 'chosenPaxName';

/** How far back to look when deciding which AOs are "yours". */
export const MY_AOS_DAYS = 90;
/** Posts in that window that make an AO one of yours: about once a month. */
export const MY_AOS_MIN_POSTS = 3;
/** Always pin at least this many, however thin the posting. */
export const MY_AOS_MIN = 3;
/** And never more than this, so the sidebar list stays short. */
export const MY_AOS_LIMIT = 6;

/**
 * Resolves who is using the app to their PAX record and derives the AOs they
 * post at most. Shared by the sidebar, the tab bar and the personal dashboard
 * so the lookup only happens once.
 *
 * A signed-in Firebase user is matched by email. Failing that, a PAX the user
 * picked for themselves (kept in localStorage) is used, which is how the
 * installed app personalizes itself without the email-link dance. Only ever
 * use {@link current$}'s `source` for display: anything that writes data must
 * keep checking real auth (AuthService / UserPermissionsService).
 */
@Injectable({providedIn: 'root'})
export class CurrentPaxService {
  /** The current PAX and how we know, or undefined when nobody is known. */
  readonly current$: Observable<CurrentPax|undefined>;
  /** The current PAX, or undefined when signed out and nobody was chosen. */
  readonly pax$: Observable<Pax|undefined>;

  private readonly chosenName$ =
      new BehaviorSubject<string|null>(readChosenName());

  constructor(
      private readonly authService: AuthService,
      private readonly paxService: PaxService,
      private readonly backblastService: BackblastService,
      private readonly utilService: UtilService,
  ) {
    const authPax$ = this.authService.authState$.pipe(
        switchMap(user => {
          // Emails are public, so until his is confirmed a user is only as
          // trusted as a PAX he picked from the roster
          const email: string|undefined =
              user?.emailVerified ? user.email : undefined;
          if (email) return from(this.paxService.getPaxByEmail(email));
          // Invited by phone and not on the roster: his account says who
          const member = user ? this.authService.member : undefined;
          return member ? from(this.memberPax(member)) : of(undefined);
        }),
    );
    this.current$ =
        combineLatest([authPax$, this.chosenName$])
            .pipe(
                switchMap(([authPax, chosenName]) => this.resolve(
                              authPax, chosenName)),
                shareReplay({bufferSize: 1, refCount: true}),
            );
    this.pax$ = this.current$.pipe(map(current => current?.pax));
  }

  /** Remember that the user says they are this PAX. */
  choose(pax: Pax): void {
    try {
      localStorage.setItem(CHOSEN_PAX_KEY, pax.name);
    } catch (e) {
      // private mode or storage disabled: the choice just won't persist
    }
    this.chosenName$.next(pax.name);
  }

  /** Forget the self-identified PAX. */
  clearChoice(): void {
    try {
      localStorage.removeItem(CHOSEN_PAX_KEY);
    } catch (e) {
      // nothing to clear
    }
    this.chosenName$.next(null);
  }

  /**
   * The PAX record for a man invited by phone who isn't on the roster. He
   * has no stats yet, so this is little more than his name, until the
   * roster catches up with him.
   */
  async memberPax(member: MemberClaim): Promise<Pax> {
    let onRoster: Pax|undefined;
    try {
      onRoster = await this.paxService.getPax(member.pax);
    } catch (e) {
      // roster unreachable: his name is enough to go on
    }
    return onRoster ?? {id: '', name: member.pax, parent: null};
  }

  /**
   * The region a PAX calls home: where the AO he posts at most is. Resolves
   * undefined for a man with no posts, or whose AOs all travel.
   */
  async getRegion(paxName: string): Promise<REGION|undefined> {
    const aos = await this.getMyAos(paxName);
    for (const ao of aos) {
      const region = regionOfAo(ao.name);
      if (region) return region;
    }
    return undefined;
  }

  private async resolve(authPax: Pax|undefined, chosenName: string|null):
      Promise<CurrentPax|undefined> {
    if (authPax) return {pax: authPax, source: 'auth'};
    if (!chosenName) return undefined;
    const pax = await this.paxService.getPax(chosenName);
    return pax ? {pax, source: 'chosen'} : undefined;
  }

  /**
   * The AOs this PAX is a regular at: everywhere they've posted about monthly
   * or more over the last MY_AOS_DAYS days, most-posted first. A PAX who
   * splits a morning between two AOs gets both. Falls back to their all-time
   * favorites when they haven't posted recently, so a returning PAX still
   * gets a useful list.
   */
  async getMyAos(paxName: string): Promise<MyAo[]> {
    const bds = await this.backblastService.getBackblastsForPax(paxName);
    const recent = this.countAos(
        bds, bd => moment().diff(moment(bd.date), 'days') <= MY_AOS_DAYS);
    if (recent.length === 0) {
      return this.countAos(bds, () => true).slice(0, MY_AOS_MIN);
    }
    const regulars = recent.filter(ao => ao.posts >= MY_AOS_MIN_POSTS).length;
    const count = Math.min(Math.max(regulars, MY_AOS_MIN), MY_AOS_LIMIT);
    return recent.slice(0, count);
  }

  private countAos(bds: Backblast[], include: (bd: Backblast) => boolean):
      MyAo[] {
    const counts = new Map<string, MyAo>();
    for (const bd of bds) {
      if (!include(bd)) continue;
      const name = bd.ao.toLowerCase();
      const entry = counts.get(name) ?? {
        name,
        normalizedName: this.utilService.normalizeName(bd.ao),
        posts: 0,
      };
      entry.posts++;
      counts.set(name, entry);
    }
    return Array.from(counts.values()).sort((a, b) => b.posts - a.posts);
  }
}

function readChosenName(): string|null {
  try {
    return localStorage.getItem(CHOSEN_PAX_KEY);
  } catch (e) {
    return null;
  }
}
