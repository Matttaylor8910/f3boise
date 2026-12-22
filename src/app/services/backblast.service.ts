import {Injectable} from '@angular/core';
import {AngularFireFunctions} from '@angular/fire/compat/functions';
import {Router} from '@angular/router';
import {firstValueFrom} from 'rxjs';
import {Backblast, BBType} from 'types';

import {BASE_URL, CANYON_AOS, CITY_OF_TREES_AOS, HIGH_DESERT_AOS, REGION, SETTLERS_AOS} from '../../../constants';

import {HttpService} from './http.service';
import {UtilService} from './util.service';

/** What the server sends back after an admin edits a backblast's PAX. */
export interface PaxEditResult {
  qs: string[];
  pax: string[];
  /** YYYY-MM-DD, the day it is on once saved. */
  date?: string;
  /** What happened in F3 Nation: saved, created, unchanged, skipped, failed. */
  nation: string;
  nationNote: string;
  /** Names F3 Nation has no account for, left off its attendance. */
  unmatched: string[];
}

@Injectable({providedIn: 'root'})
export class BackblastService {
  allBackblasts?: Backblast[];
  allDoubleDowns?: Backblast[];

  constructor(
      private readonly http: HttpService,
      private readonly utilService: UtilService,
      private readonly router: Router,
      private readonly functions: AngularFireFunctions,
  ) {
    this.loadAllData(BBType.BACKBLAST);
    this.loadAllData(BBType.DOUBLEDOWN);
  }

  async loadAllData(type: BBType): Promise<Backblast[]> {
    const url = `${BASE_URL}/${this.getRoute(type)}/all`;
    const backblasts = await this.http.getOrSaved(
        url, type === BBType.BACKBLAST ? 'backblasts' : 'doubleDowns') as
        Backblast[];
    backblasts.forEach(backblast => {
      backblast.ao = this.utilService.normalizeName(backblast.ao);
    });

    if (type === BBType.BACKBLAST) {
      this.allBackblasts = backblasts;
    } else {
      this.allDoubleDowns = backblasts;
    }

    return backblasts;
  }

  async getAllData(type = BBType.BACKBLAST): Promise<Backblast[]> {
    if (type === BBType.BACKBLAST && this.allBackblasts) {
      return this.allBackblasts;
    } else if (type === BBType.DOUBLEDOWN && this.allDoubleDowns) {
      return this.allDoubleDowns;
    }
    return this.loadAllData(type);
  }

  async getBackblastsForAo(name: string, type = BBType.BACKBLAST):
      Promise<Backblast[]> {
    const data = await this.getAllData(type);
    return data.filter(backblast => {
      const backblastAo = backblast.ao.toLowerCase();

      switch (name) {
        case REGION.CITY_OF_TREES:
          return CITY_OF_TREES_AOS.has(backblastAo);
        case REGION.HIGH_DESERT:
          return HIGH_DESERT_AOS.has(backblastAo);
        case REGION.SETTLERS:
          return SETTLERS_AOS.has(backblastAo);
        case REGION.CANYON:
          return CANYON_AOS.has(backblastAo);
        default:
          return backblastAo === name.toLowerCase();
      }
    });
  }

  async getBackblastsForPax(name: string, type = BBType.BACKBLAST):
      Promise<Backblast[]> {
    const data = await this.getAllData(type);
    return data.filter(backblast => {
      return backblast.pax.some(pax => {
        return pax.toLowerCase() === name.toLowerCase();
      });
    });
  }

  /**
   * Admins only: replace a backblast's Qs and PAX. Saves to the stats server
   * and F3 Nation, and rejects with the server's own words when it can't.
   */
  async editPax(id: string, qs: string[], pax: string[], date?: string):
      Promise<PaxEditResult> {
    const result = await firstValueFrom(
        this.functions.httpsCallable<
            {id: string, qs: string[], pax: string[], date?: string},
            PaxEditResult>('editBackblastPax')({id, qs, pax, date}));
    // the lists already in memory would otherwise show the old roll call
    const cached = this.allBackblasts?.find(bb => bb.id === id);
    if (cached) {
      cached.qs = result.qs;
      cached.pax = result.pax;
      if (result.date) cached.date = result.date;
    }
    return result;
  }

  async getBackblast(id: string): Promise<Backblast> {
    const url = `${BASE_URL}/back_blasts/single/${id}`;
    const backblast = await this.http.get(url) as Backblast;
    return backblast;
  }

  async goToRandomBackblast() {
    // get and shuffle all backblasts
    const all = await this.getAllData();
    this.utilService.shuffleArray(all);

    // then find the first that has a moleskine and route there
    let randomId = '';
    for (const backblast of all) {
      const single = await this.getBackblast(backblast.id);
      if (single.moleskine && !single.ao.includes('Ruck')) {
        randomId = single.id;
        break;
      }
    }
    this.router.navigateByUrl(`/backblasts/${randomId}`);
  }

  private getRoute(type: BBType) {
    switch (type) {
      case BBType.DOUBLEDOWN:
        return 'double_downs';
      default:
        return 'back_blasts';
    }
  }
}
