import {Component, OnDestroy, OnInit} from '@angular/core';
import {NavigationExtras, Router} from '@angular/router';
import {ModalController, PopoverController} from '@ionic/angular';
import {Subscription} from 'rxjs';
import {AuthService} from 'src/app/services/auth.service';
import {CurrentPax, CurrentPaxService} from 'src/app/services/current-pax.service';
import {SidebarService} from 'src/app/services/sidebar.service';
import {UtilService} from 'src/app/services/util.service';

// Use any for User type - will be properly typed at runtime
type FirebaseUser = any;

import {LoginModalComponent, LoginMode} from '../login-modal/login-modal.component';
import {UserMenuPopoverComponent} from '../user-menu-popover/user-menu-popover.component';

@Component({
  selector: 'app-auth-button',
  templateUrl: './auth-button.component.html',
  styleUrls: ['./auth-button.component.scss'],
})
export class AuthButtonComponent implements OnInit, OnDestroy {
  user: FirebaseUser|null = null;
  current: CurrentPax|undefined;
  private readonly subscriptions = new Subscription();

  constructor(
      private readonly authService: AuthService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly utilService: UtilService,
      private readonly modalController: ModalController,
      private readonly popoverController: PopoverController,
      private readonly router: Router,
      private readonly sidebarService: SidebarService,
  ) {}

  ngOnInit() {
    this.subscriptions.add(
        this.authService.authState$.subscribe(user => this.user = user));
    this.subscriptions.add(this.currentPaxService.current$.subscribe(
        current => this.current = current));
  }

  ngOnDestroy() {
    this.subscriptions.unsubscribe();
  }

  /** Someone is known: signed in, or picked themselves from the roster. */
  get known(): boolean {
    return !!this.user || !!this.current;
  }

  /** The app's front door, which brings him back to where he was. */
  goSignIn() {
    const url = this.router.url;
    void this.router.navigate(
        ['/sign-in'],
        {queryParams: url.startsWith('/sign-in') ? {} : {next: url}});
    if (window.innerWidth < 1024) this.sidebarService.close();
  }

  async openLoginModal(mode: LoginMode = 'pick') {
    const modal = await this.modalController.create({
      component: LoginModalComponent,
      componentProps: {mode},
      cssClass: 'login-modal',
    });
    await modal.present();
  }

  async showUserMenu(event: Event) {
    event.stopPropagation();
    const popover = await this.popoverController.create({
      component: UserMenuPopoverComponent,
      componentProps: {
        pax: this.current?.pax,
        user: this.user,
        displayName: this.displayName,
        photoURL: this.photoURL,
        chosenOnly: !this.user && this.current?.source === 'chosen',
      },
      cssClass: 'user-menu-popover',
      event,
      // the footer sits at the bottom of the window: open upwards
      side: 'top',
      alignment: 'end',
    });
    await popover.present();
  }

  /** Signed in, but the confirmation link was never clicked. */
  get unverified(): boolean {
    return !!this.user && !this.authService.isIn(this.user);
  }

  /** The PAX page behind the name, when there is a PAX to show. */
  get profileUrl(): string|null {
    const name = this.current?.pax.name;
    return name ? `/pax/${name}` : null;
  }

  /** The small line under the name: what kind of sign-in this is. */
  get statusLine(): string {
    if (!this.user) return 'On this device only';
    if (this.unverified) return 'Confirm your email';
    if (!this.current) return this.user.email || 'Signed in';
    return 'View your profile';
  }

  goToPaxPage(event: Event) {
    const mouse = event as MouseEvent;
    // let Cmd/Ctrl-click open a new tab the way a link should
    if (mouse.metaKey || mouse.ctrlKey || mouse.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    const name = this.current?.pax.name;
    if (name) {
      const navigationExtras: NavigationExtras = {
        replaceUrl: true,  // Replace current history state instead of pushing
      };
      this.router.navigateByUrl(`/pax/${name}`, navigationExtras);
      // on a phone this lives in the drawer: get it out of the way
      if (window.innerWidth < 1024) this.sidebarService.close();
    }
  }

  get displayName(): string {
    // Prefer PAX name if available, otherwise use Firebase displayName or email
    const paxName = this.current?.pax.name;
    if (paxName) return this.utilService.normalizeName(paxName);
    return this.user?.displayName || this.user?.email?.split('@')[0] || 'User';
  }

  get photoURL(): string|null {
    // Prefer PAX img_url if available, otherwise use Firebase photoURL
    return this.current?.pax.img_url || this.user?.photoURL || null;
  }
}
