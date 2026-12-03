import {HttpClient} from '@angular/common/http';
import {Injectable} from '@angular/core';
import {BehaviorSubject} from 'rxjs';
import {take} from 'rxjs/operators';

@Injectable({providedIn: 'root'})
export class HttpService {
  /**
   * True once a request has failed, until one succeeds again. The shell
   * shows a notice from this, so a dead server isn't an endless spinner.
   */
  readonly down$ = new BehaviorSubject<boolean>(false);

  constructor(
      private readonly http: HttpClient,
  ) {}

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
