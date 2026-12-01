import {Component} from '@angular/core';
import {ModalController} from '@ionic/angular';
import {AccountGateService} from 'src/app/services/account-gate.service';
import {UtilService} from 'src/app/services/util.service';
import {formatPhone} from 'src/app/util/phone';

import {LoginModalComponent, SignInWith} from '../login-modal/login-modal.component';

/**
 * The full-screen page shown while a phone sign-in settles: "setting up
 * your account", "loading your profile", or what to do when the number
 * isn't tied to a PAX. Lives at the root of the app, over everything.
 */
@Component({
  selector: 'app-account-gate',
  templateUrl: './account-gate.component.html',
  styleUrls: ['./account-gate.component.scss'],
})
export class AccountGateComponent {
  readonly state$ = this.gate.state$;
  readonly formatPhone = formatPhone;

  constructor(
      private readonly gate: AccountGateService,
      private readonly modalController: ModalController,
      readonly utilService: UtilService,
  ) {}

  close(): void {
    this.gate.close();
  }

  async signIn(signInWith: SignInWith): Promise<void> {
    this.gate.close();
    const modal = await this.modalController.create({
      component: LoginModalComponent,
      componentProps: {mode: 'signin', signInWith},
      cssClass: 'login-modal',
    });
    await modal.present();
  }
}
