import {Component, Input} from '@angular/core';
import {NavigationExtras, Router} from '@angular/router';
import {ModalController, PopoverController, ToastController} from '@ionic/angular';
import {AuthService} from 'src/app/services/auth.service';
import {goToSignIn} from 'src/app/util/sign-in';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {UserProfilesService} from 'src/app/services/user-profiles.service';
import {formatPhone} from 'src/app/util/phone';
import {Pax} from 'types';

import {LoginModalComponent, LoginMode} from '../login-modal/login-modal.component';

type FirebaseUser = any;

@Component({
  selector: 'app-user-menu-popover',
  templateUrl: './user-menu-popover.component.html',
  styleUrls: ['./user-menu-popover.component.scss'],
})
export class UserMenuPopoverComponent {
  @Input() pax?: Pax;
  @Input() user?: FirebaseUser|null;
  /** The PAX was picked from the roster, not proven by a sign-in. */
  @Input() chosenOnly = false;
  /** Shown at the top of the menu, so it's clear whose it is. */
  @Input() displayName = '';
  @Input() photoURL: string|null = null;

  constructor(
      private readonly authService: AuthService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly modalController: ModalController,
      private readonly popoverController: PopoverController,
      private readonly toastController: ToastController,
      private readonly router: Router,
      readonly userProfiles: UserProfilesService,
  ) {}

  async goToAdmin() {
    await this.popoverController.dismiss();
    const navigationExtras: NavigationExtras = {
      replaceUrl: true,
    };
    this.router.navigateByUrl('/admin', navigationExtras);
  }

  async goToProfile() {
    if (this.pax?.name) {
      await this.popoverController.dismiss();
      const navigationExtras: NavigationExtras = {
        replaceUrl: true,  // Replace current history state instead of pushing
      };
      this.router.navigateByUrl(`/pax/${this.pax.name}`, navigationExtras);
    }
  }

  async goToBeatdownBreakdown() {
    await this.popoverController.dismiss();
    // Navigate to current year's breakdown
    const currentYear = new Date().getFullYear();
    this.router.navigateByUrl(`/${currentYear}`);
  }

  /** The line under the name: how he's known to the app. */
  get accountLine(): string {
    if (this.chosenOnly) return 'On this device only';
    return this.user?.email || this.phone || 'Signed in';
  }

  /** Not him: forget the PAX this device remembered. */
  async switchPax() {
    await this.popoverController.dismiss();
    this.currentPaxService.clearChoice();
    await goToSignIn(this.router);
  }

  /** A real sign-in, for the things a remembered PAX can't do. */
  async signIn() {
    await this.popoverController.dismiss();
    await goToSignIn(this.router);
  }

  /** Bring another man into the app. */
  async invite() {
    await this.popoverController.dismiss();
    await this.router.navigateByUrl('/invite');
  }

  /** Signed in, but the confirmation link was never clicked. */
  get unverified(): boolean {
    return !!this.user && !this.authService.isIn(this.user);
  }

  /** Back to the "check your email" screen, with a resend. */
  async confirmEmail() {
    await this.popoverController.dismiss();
    if (await this.authService.refreshVerification()) {
      const toast = await this.toastController.create({
        message: 'Email confirmed. You\'re all set!',
        duration: 3000,
        color: 'success',
        position: 'top',
      });
      await toast.present();
      return;
    }
    await this.openLoginModal('verify');
  }

  /** The number he signs in with, formatted, or '' when he has none. */
  get phone(): string {
    return formatPhone(this.user?.phoneNumber);
  }

  /** Add a phone number to the account, or swap the one on it. */
  async managePhone() {
    await this.popoverController.dismiss();
    await this.openLoginModal('phone');
  }

  async signOut() {
    await this.popoverController.dismiss();
    this.currentPaxService.clearChoice();
    await this.authService.signOut();
  }

  private async openLoginModal(mode: LoginMode) {
    const modal = await this.modalController.create({
      component: LoginModalComponent,
      componentProps: {mode},
      cssClass: 'login-modal',
    });
    await modal.present();
  }

  async dismiss() {
    await this.popoverController.dismiss();
  }
}
