import {HttpClient} from '@angular/common/http';
import {Injectable} from '@angular/core';
import {BehaviorSubject} from 'rxjs';
import {take} from 'rxjs/operators';

import {ApiSnapshotService, SnapshotDataset} from './api-snapshot.service';

@Injectable({providedIn: 'root'})
export class HttpService {
  /**
   * True once a request has failed, until one succeeds again. The shell
   * shows a notice from this, so a dead server isn't an endless spinner.
   */
  readonly down$ = new BehaviorSubject<boolean>(false);

  /**
   * When the saved copy on screen was taken, while the server is down and
   * pages are showing that copy instead.
   */
  readonly savedCopyFrom$ = new BehaviorSubject<Date|null>(null);

  constructor(
      private readonly http: HttpClient,
      private readonly snapshots: ApiSnapshotService,
  ) {}

  /**
   * Read from the stats server, and from the daily saved copy of that
   * dataset when the server can't be reached.
   */
  async getOrSaved(url: string, dataset: SnapshotDataset): Promise<any> {
    try {
      const data = await this.get(url);
      if (this.savedCopyFrom$.value) this.savedCopyFrom$.next(null);
      return data;
    } catch (error) {
      const saved = await this.snapshots.load(dataset).catch(() => null);
      if (!saved) throw error;
      const shown = this.savedCopyFrom$.value;
      if (!shown || saved.syncedAt < shown) {
        this.savedCopyFrom$.next(saved.syncedAt);
      }
      return saved.data;
    }
  }

  /**
   * Hit the given data and return the response
   * @param url
   * @returns
   */
  get(url: string): Promise<any> {
    return new Promise((resolve, reject) => {
      this.http.get(url).pipe(take(1)).subscribe({
        next: data => {
          if (this.down$.value) this.down$.next(false);
          resolve(data);
        },
        error: error => {
          this.down$.next(true);
          reject(error);
        },
      });
    });
  }

  /**
   * Hit the given data and return the response
   * @param url
   * @returns
   */
  post(url: string, data: any): Promise<any> {
    return new Promise((resolve, reject) => {
      this.http.post(url, data).pipe(take(1)).subscribe({
        next: response => resolve(response),
        error: error => reject(error),
      });
    });
  }
}
