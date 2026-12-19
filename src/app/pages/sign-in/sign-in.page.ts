import {Component, OnDestroy, OnInit} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import {ModalController} from '@ionic/angular';
import {firstValueFrom, Subscription} from 'rxjs';
import {LoginModalComponent} from 'src/app/components/login-modal/login-modal.component';
import {PhoneVerifyComponent} from 'src/app/components/phone-verify/phone-verify.component';
import {AccountGateService} from 'src/app/services/account-gate.service';
import {AuthService} from 'src/app/services/auth.service';

/** Where a PAX lands once he is in, unless he was on his way somewhere. */
const HOME = '/stats';
const CODE_LENGTH = 6;

/**
 * The front door of the app: a mobile number, then the code texted to it.
 * The number-and-code mechanics (and the reCAPTCHA fallbacks) are the phone
 * verifier's; this is that flow as a full-screen page of its own.
 *
 * `?next=/some/page` says where to go afterwards, for a PAX who was sent
 * here on his way to doing something that needs him signed in.
 */
@Component({
  selector: 'app-sign-in',
  templateUrl: './sign-in.page.html',
  styleUrls: ['./sign-in.page.scss'],
})
export class SignInPage extends PhoneVerifyComponent implements OnInit,
                                                               OnDestroy {
  /** The code field has the keyboard, so its next box shows a caret. */
  codeFocused = false;
  /** The code checked out; finding his PAX record. */
  finishing = false;

  private readonly verifiedSubscription: Subscription;

  constructor(
      private readonly authService: AuthService,
      private readonly gate: AccountGateService,
      private readonly router: Router,
      private readonly route: ActivatedRoute,
      private readonly modalController: ModalController,
  ) {
    super(authService);
    this.verifiedSubscription =
        this.verified.subscribe(() => void this.onSignedIn());
  }

  override ngOnInit(): void {
    super.ngOnInit();
    void this.skipIfSignedIn();
  }

  override ngOnDestroy(): void {
    super.ngOnDestroy();
    this.verifiedSubscription.unsubscribe();
  }

  /** The code so far, one entry per box. */
  get boxes(): string[] {
    return Array.from({length: CODE_LENGTH}, (_, i) => this.code[i] ?? '');
  }

  /** "0:38" */
  get waitLabel(): string {
    return `0:${this.wait < 10 ? '0' : ''}${this.wait}`;
  }

  /**
   * Where to go once signed in. Only ever a path inside the app: the value
   * comes off the URL, so anything that could leave the site is ignored.
   */
  get next(): string {
    const next = this.route.snapshot.queryParamMap.get('next') ?? '';
    const local = next.startsWith('/') && !next.startsWith('//') &&
        !next.startsWith('/sign-in');
    return local ? next : HOME;
  }

  /**
   * For a PAX with no number on his account yet: find himself on the roster
   * and sign in with his email, the way the rest of the site does.
   */
  async otherWays(): Promise<void> {
    const modal = await this.modalController.create({
      component: LoginModalComponent,
      componentProps: {mode: 'pick'},
      cssClass: 'login-modal',
    });
    await modal.present();
    const {data} = await modal.onDidDismiss();
    if (data?.verified || this.authService.isVerified) await this.leave();
  }

  /** Someone already signed in has no business on this page. */
  private async skipIfSignedIn(): Promise<void> {
    const user = await firstValueFrom(this.authService.authState$);
    if (user?.emailVerified) await this.leave();
  }

  private async onSignedIn(): Promise<void> {
    this.finishing = true;
    try {
      const linked = await this.gate.afterPhoneSignIn(this.next);
      if (linked) {
        await this.leave();
      } else {
        // The gate is explaining why (a number nobody has attached to a
        // PAX): leave the page ready for another try underneath it.
        this.edit();
      }
    } finally {
      this.finishing = false;
    }
  }

  private async leave(): Promise<void> {
    if (!this.router.url.startsWith('/sign-in')) return;
    await this.router.navigateByUrl(this.next, {replaceUrl: true});
  }
}
