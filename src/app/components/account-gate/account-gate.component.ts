import {ChangeDetectorRef, Component} from '@angular/core';
import {Router} from '@angular/router';
import {AccountGateService, WELCOME_MS} from 'src/app/services/account-gate.service';
import {AudienceService} from 'src/app/services/audience.service';
import {UtilService} from 'src/app/services/util.service';
import {formatPhone} from 'src/app/util/phone';

/**
 * The full-screen page shown while a phone sign-in settles: finding his
 * profile, "welcome back" with his name and region, or, for a number nobody
 * has invited, what he can do in the meantime. Lives at the root of the
 * app, over everything.
 */
@Component({
  selector: 'app-account-gate',
  templateUrl: './account-gate.component.html',
  styleUrls: ['./account-gate.component.scss'],
})
export class AccountGateComponent {
  readonly state$ = this.gate.state$;
  readonly formatPhone = formatPhone;
  readonly welcomeMs = WELCOME_MS;

  /** The Slack email typed on the "you're not in yet" page. */
  email = '';
  busy = false;
  error = '';

  constructor(
      private readonly gate: AccountGateService,
      private readonly router: Router,
      private readonly changes: ChangeDetectorRef,
      readonly utilService: UtilService,
      private readonly audience: AudienceService,
  ) {}

  close(): void {
    this.gate.close();
  }

  get emailReady(): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.email.trim());
  }

  onEmail(event: Event): void {
    this.email = (event.target as HTMLInputElement).value;
    this.error = '';
  }

  /** He's in Slack: email him the link that ties this number to it. */
  async sendLink(): Promise<void> {
    if (this.busy || !this.emailReady) return;
    this.busy = true;
    this.error = '';
    try {
      await this.gate.sendLink(this.email);
    } catch (e) {
      const known = e as {code?: string, message?: string};
      this.error = known?.message && known.code !== 'functions/internal' &&
              known.message !== 'internal' ?
          known.message :
          'Couldn\'t send the link. Check your connection and try again.';
    } finally {
      this.busy = false;
      // nothing else tells Angular this finished: the page sits over the
      // app, outside whatever the click was checking
      this.changes.detectChanges();
    }
  }

  /** Wrong address: back to the form, with the number still proven. */
  otherEmail(phone: string): void {
    this.error = '';
    this.gate.state$.next({kind: 'unlinked', phone});
  }

  /** The number shown on a device that never saw it is his. */
  async confirm(phone: string): Promise<void> {
    this.busy = true;
    try {
      await this.gate.confirmLink(phone);
    } finally {
      this.busy = false;
      // nothing else tells Angular this finished: the page sits over the
      // app, outside whatever the click was checking
      this.changes.detectChanges();
    }
  }

  /** It isn't his number. */
  async decline(): Promise<void> {
    this.busy = true;
    try {
      await this.gate.declineLink();
    } finally {
      this.busy = false;
      // nothing else tells Angular this finished: the page sits over the
      // app, outside whatever the click was checking
      this.changes.detectChanges();
    }
  }

  /** Linked and in: on to the app. */
  async enter(): Promise<void> {
    this.gate.close();
    const after = this.gate.takeAfterLink();
    if (after) {
      await this.router.navigateByUrl(after, {replaceUrl: true});
      return;
    }
    const url = this.router.url;
    if (url.startsWith('/sign-in') || url.startsWith('/welcome')) {
      await this.router.navigateByUrl('/stats', {replaceUrl: true});
    }
  }

  /** Back to the front door for another go with a number. */
  async signIn(): Promise<void> {
    await this.gate.leaveUnlinked();
    const url = this.router.url;
    if (!url.startsWith('/sign-in') && !url.startsWith('/welcome')) {
      await this.router.navigateByUrl('/sign-in');
    }
  }

  /**
   * New, or not in yet: the workouts are open to any man, so on to the
   * finder. He has been past the welcome screen now.
   */
  async browse(): Promise<void> {
    this.audience.markWelcomed();
    await this.gate.leaveUnlinked();
    await this.router.navigateByUrl('/find', {replaceUrl: true});
  }
}
