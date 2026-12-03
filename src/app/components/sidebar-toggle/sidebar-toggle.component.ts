import {Component, HostListener} from '@angular/core';
import {SidebarService} from 'src/app/services/sidebar.service';

/** The menu button in a page toolbar; only there when the sidebar isn't. */
@Component({
  selector: 'app-sidebar-toggle',
  template: `
    <ion-button
      *ngIf="isMobile"
      fill="clear"
      aria-label="Open menu"
      (click)="toggleSidebar()">
      <ion-icon slot="icon-only" name="menu" aria-hidden="true"></ion-icon>
    </ion-button>
  `,
  styles: [`
    :host {
      display: block;
    }

    ion-button {
      --color: var(--text);
    }
  `]
})
export class SidebarToggleComponent {
  isMobile = window.innerWidth < 1024;

  constructor(private readonly sidebarService: SidebarService) {}

  @HostListener('window:resize')
  checkMobile() {
    this.isMobile = window.innerWidth < 1024;
  }

  toggleSidebar() {
    this.sidebarService.toggle();
  }
}
