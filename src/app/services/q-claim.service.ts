import {Injectable} from '@angular/core';
import {Router} from '@angular/router';
import {AlertController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {firstValueFrom} from 'rxjs';

import {openSlack} from '../util/slack';

import {CurrentPaxService} from './current-pax.service';
import {QService} from './q.service';

/** One beatdown on the line up. */
export interface QSlot {
  /** The AO as the backend spells it: a line up entry's `key`. */
  key: string;
  /** The AO's display name, e.g. "Camel's Back". */
  ao: string;
  /** Backblast AO name (lowercase): the AO page route and Slack key. */
  route: string;
  /** YYYY-MM-DD */
  date: string;
}

/**
 * Taking a Q, and giving one back, from anywhere in the app that shows an
 * open slot. It asks first, writes to the line up Slack's Q sheet reads
 * from, and says how it went.
 *
 * Only a PAX who is really signed in gets to: one who merely picked his name
 * from the roster is sent to sign in, since this writes under his name.
 */
@Injectable({providedIn: 'root'})
export class QClaimService {
  constructor(
      private readonly currentPax: CurrentPaxService,
      private readonly qService: QService,
      private readonly alertController: AlertController,
      private readonly toastController: ToastController,
      private readonly router: Router,
  ) {}

  /**
   * Sign the viewer up as the Q.
   * @returns Whether the line up changed
   */
  async take(slot: QSlot): Promise<boolean> {
    const current = await firstValueFrom(this.currentPax.current$);
    if (current?.source !== 'auth') {
      await this.router.navigate(
          ['/sign-in'], {queryParams: {next: this.router.url}});
      return false;
    }
    const slackId = current.pax.id;
    if (!slackId) {
      // The line up knows a Q by his Slack account, for now
      await this.offerSlack(slot);
      return false;
    }

    const when = moment(slot.date).format('dddd, MMMM D');
    const go = await this.confirm(
        'Take the Q?', `${slot.ao} on ${when}. You'll be on the Q sheet.`,
        'Take it');
    if (!go) return false;

    try {
      await this.qService.signUp(slot.key, slot.date, slackId);
    } catch (error) {
      await this.toast(this.reason(error, 'Couldn\'t sign you up.'), 'danger');
      // most likely someone beat him to it: the caller should re-read
      return true;
    }
    await this.toast(
        `You have the Q at ${slot.ao} on ${moment(slot.date).format('ddd, MMM D')}.`,
        'success');
    return true;
  }

  /**
   * Take the viewer's own Q back off the line up.
   * @returns Whether the line up changed
   */
  async release(slot: QSlot): Promise<boolean> {
    const current = await firstValueFrom(this.currentPax.current$);
    if (current?.source !== 'auth') return false;

    const when = moment(slot.date).format('dddd, MMMM D');
    const go = await this.confirm(
        'Give this Q back?',
        `${slot.ao} on ${when} will be open for someone else to take.`,
        'Give it back');
    if (!go) return false;

    try {
      await this.qService.release(slot.key, slot.date);
    } catch (error) {
      await this.toast(this.reason(error, 'Couldn\'t change the line up.'), 'danger');
      return false;
    }
    await this.toast(`${slot.ao} on ${moment(slot.date).format('ddd, MMM D')} is open again.`, 'success');
    return true;
  }

  private async confirm(header: string, message: string, yes: string):
      Promise<boolean> {
    const alert = await this.alertController.create({
      header,
      message,
      buttons: [
        {text: 'Cancel', role: 'cancel'},
        {text: yes, role: 'confirm'},
      ],
    });
    await alert.present();
    const {role} = await alert.onDidDismiss();
    return role === 'confirm';
  }

  private async offerSlack(slot: QSlot): Promise<void> {
    const alert = await this.alertController.create({
      header: 'Sign up in Slack for now',
      message:
          'The Q sheet goes by Slack accounts, and your PAX record doesn\'t ' +
          'have one on file.',
      buttons: [
        {text: 'Cancel', role: 'cancel'},
        {text: 'Open Slack', handler: () => openSlack(slot.route)},
      ],
    });
    await alert.present();
  }

  /** The server's own words when it gave any, e.g. "Spot already taken". */
  private reason(error: unknown, fallback: string): string {
    const e = error as {error?: {message?: string}, status?: number, message?: string};
    if (e?.error?.message) return e.error.message;
    if (e?.status === 0) return 'No connection. Check your network and try again.';
    return e instanceof Error && e.message ? e.message : fallback;
  }

  private async toast(message: string, color: string): Promise<void> {
    const toast = await this.toastController.create(
        {message, color, duration: 3500, position: 'top'});
    await toast.present();
  }
}
