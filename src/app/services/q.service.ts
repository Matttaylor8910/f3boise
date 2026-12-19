import {Injectable} from '@angular/core';
import {QLineUp} from 'types';

import {BASE_URL} from '../../../constants';

import {HttpService} from './http.service';
import {UtilService} from './util.service';

@Injectable({providedIn: 'root'})
export class QService {
  constructor(
      private readonly http: HttpService,
      private readonly utilService: UtilService,
  ) {}

  /**
   * Get the Q lineup for a provided date range and an optional ao param
   * @param start date in the format YYYY-MM-DD
   * @param end date in the format YYYY-MM-DD
   * @param ao any ao param
   */
  getQLineUp(start: string, end: string, ao?: string): Promise<QLineUp[]> {
    // set up the URL with optional ao param
    let url = `${BASE_URL}/q_line_up/list?start=${start}&end=${end}`;
    if (ao) url += `&ao=${ao}`;

    return this.http.get(url).then((data: QLineUp[]) => {
      return data.map(lineup => {
        lineup.key = lineup.ao;
        lineup.ao = this.utilService.normalizeName(lineup.ao);
        return lineup;
      });
    });
  }

  /**
   * Put a PAX on the line up as the Q for an AO's beatdown that day. Fails
   * (the promise rejects) when the slot already has a Q.
   * @param aoKey the AO as the backend spells it: a line up entry's `key`
   * @param date in the format YYYY-MM-DD
   * @param slackId the PAX's id on the roster
   */
  async signUp(aoKey: string, date: string, slackId: string): Promise<void> {
    await this.write(
        {ao_name: aoKey, date, q_slack_id: slackId, closed: false, clear: false});
  }

  /** Take whoever has the Q for that beatdown back off the line up. */
  async release(aoKey: string, date: string): Promise<void> {
    await this.write(
        {ao_name: aoKey, date, q_slack_id: null, closed: false, clear: true});
  }

  private async write(body: QSignUpRequest): Promise<void> {
    const response: {success?: boolean, message?: string} =
        await this.http.post(`${BASE_URL}/q_line_up/from-external`, body);
    if (response?.success === false) {
      throw new Error(response.message || 'The line up refused that.');
    }
  }
}

interface QSignUpRequest {
  ao_name: string;
  date: string;
  q_slack_id: string|null;
  closed: boolean;
  clear: boolean;
}
