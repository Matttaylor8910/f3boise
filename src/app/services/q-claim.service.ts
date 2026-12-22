import {Injectable} from '@angular/core';
import {Router} from '@angular/router';
import {ActionSheetController, AlertController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {firstValueFrom} from 'rxjs';

import {openSlack} from '../util/slack';

import {BeatdownPlanService} from './beatdown-plan.service';
import {CurrentPaxService} from './current-pax.service';

/** One beatdown on the line up. */
export interface QSlot {
  /** The AO as the backend spells it: a line up entry's `key`. */
  key?: string;
  /** The AO's display name, e.g. "Camel's Back". */
  ao: string;
  /** Backblast AO name (lowercase): the AO page route and Slack key. */
  route: string;
  /** YYYY-MM-DD */
  date: string;
  /** The beatdown's start as "HH:mm:ss", when known. */
  start?: string;
}

/** How an attempt to take a Q ended. */
export type TakeOutcome =
    /** He has it. */
    'taken'|
    /** The line up refused: most likely someone beat him to it. */
    'refused'|
    /** He backed out, or has to sign in or use Slack first. */
    'none';

/**
 * Taking a Q, and giving one back, from anywhere in the app that shows an
 * open slot. It writes to the line up Slack's Q sheet reads from and to
 * the beatdown's F3 Nation event, and says how it went. Taking one and
 * giving one back are each a single tap, undone by the other.
 *
 * Only a PAX who is really signed in gets to: one who merely picked his name
 * from the roster is sent to sign in, since this writes under his name.
 */
@Injectable({providedIn: 'root'})
export class QClaimService {
  constructor(
      private readonly currentPax: CurrentPaxService,
      private readonly plan: BeatdownPlanService,
      private readonly alertController: AlertController,
      private readonly actionSheetController: ActionSheetController,
      private readonly toastController: ToastController,
      private readonly router: Router,
  ) {}

  /**
   * Sign the viewer up as the Q.
   * @returns Whether the line up changed
   */
  async take(slot: QSlot): Promise<boolean> {
    return (await this.takeFor(slot)) !== 'none';
  }

  /**
   * Sign the viewer up as the Q on one tap, and say how it ended.
   *
   * There is no "are you sure": a Q taken by mistake is one tap from given
   * back, and one given back by mistake is one tap from taken again. `onTaking` runs as soon as he is known to be able to, before the
   * line up has answered, so the page can show the Q as his straight away;
   * on 'refused' the page should put it back as it was.
   * @param onTaking called with his PAX name once the write is under way
   */
  async takeFor(slot: QSlot, onTaking?: (name: string) => void):
      Promise<TakeOutcome> {
    const current = await firstValueFrom(this.currentPax.current$);
    if (current?.source !== 'auth') {
      await this.router.navigate(
          ['/sign-in'], {queryParams: {next: this.router.url}});
      return 'none';
    }
    if (!current.pax.id) {
      // The line up knows a Q by his Slack account, for now
      await this.offerSlack(slot);
      return 'none';
    }
    onTaking?.(current.pax.name);

    try {
      await this.plan.act(slot.route, slot.date, 'takeQ', slot.start);
    } catch (error) {
      await this.toast(this.reason(error, 'Couldn\'t sign you up.'), 'danger');
      // most likely someone beat him to it: the caller should re-read
      return 'refused';
    }
    await this.toast(
        `You have the Q at ${slot.ao} on ${moment(slot.date).format('ddd, MMM D')}.`,
        'success');
    return 'taken';
  }

  /**
   * Take the viewer's own Q back off the line up. The button only opens a
   * short menu for that Q; nothing changes until he picks from it.
   * `onReleasing` runs once he has, before the line up has answered, so the
   * page can show the slot as open straight away; when this resolves false
   * the page should put his Q back.
   *
   * A page that can show a closed day passes `onClosing`, and the menu then
   * also offers to close the AO that day: his name comes off and the line up
   * marks the day closed. `onClosing` runs like `onReleasing`. If closing
   * fails his name may already be off, so the page should re-read the line
   * up rather than put his Q back.
   * @returns Whether the line up changed
   */
  async release(
      slot: QSlot, onReleasing?: () => void,
      onClosing?: () => void): Promise<boolean> {
    const current = await firstValueFrom(this.currentPax.current$);
    if (current?.source !== 'auth') return false;

    const when = moment(slot.date).format('ddd, MMM D');
    const sheet = await this.actionSheetController.create({
      header: `Your Q at ${slot.ao}`,
      subHeader: when,
      buttons: [
        {text: 'Clear my name', role: 'destructive', icon: 'close-circle-outline'},
        ...(onClosing ?
                [{text: `Close ${slot.ao} that day`, role: 'close', icon: 'ban-outline'}] :
                []),
        {
          text: `Open ${slot.ao}`,
          icon: 'location-outline',
          handler: () => {
            this.router.navigate(['/ao', slot.route]);
          },
        },
        {text: 'Keep it', role: 'cancel', icon: 'checkmark'},
      ],
    });
    await sheet.present();
    const {role} = await sheet.onDidDismiss();
    if (role === 'close' && onClosing) {
      onClosing();
      try {
        await this.plan.act(slot.route, slot.date, 'closeAo', slot.start);
      } catch (error) {
        await this.toast(this.reason(error, 'Couldn\'t close it.'), 'danger');
        return false;
      }
      await this.toast(`${slot.ao} is closed on ${when}.`, 'success');
      return true;
    }
    if (role !== 'destructive') return false;
    onReleasing?.();

    try {
      await this.plan.act(slot.route, slot.date, 'dropQ', slot.start);
    } catch (error) {
      await this.toast(this.reason(error, 'Couldn\'t change the line up.'), 'danger');
      return false;
    }
    await this.toast(`${slot.ao} on ${moment(slot.date).format('ddd, MMM D')} is open again.`, 'success');
    return true;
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
  reason(error: unknown, fallback: string): string {
    const e = error as {error?: {message?: string}, status?: number, message?: string};
    if (e?.error?.message) return e.error.message;
    if (e?.status === 0) return 'No connection. Check your network and try again.';
    // a function that fell over says only "internal"
    const said = e instanceof Error ? e.message : '';
    return said && said.toLowerCase() !== 'internal' ? said : fallback;
  }

  async toast(message: string, color: string): Promise<void> {
    const toast = await this.toastController.create(
        {message, color, duration: 3500, position: 'top'});
    await toast.present();
  }
}
