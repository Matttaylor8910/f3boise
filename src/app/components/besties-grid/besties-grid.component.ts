import {Component, ElementRef, Input, OnInit} from '@angular/core';
import {Router} from '@angular/router';
import {ModalController} from '@ionic/angular';
import {UtilService} from 'src/app/services/util.service';

export interface Bestie {
  name: string;
  count: number;
}

@Component({
  selector: 'app-besties-grid',
  templateUrl: './besties-grid.component.html',
  styleUrls: ['./besties-grid.component.scss'],
})
export class BestiesGridComponent implements OnInit {
  @Input() besties: Bestie[] = [];
  @Input() paxName: string = '';

  constructor(
      private readonly modalController: ModalController,
      private readonly router: Router,
      public readonly utilService: UtilService,
      private readonly host: ElementRef<HTMLElement>,
  ) {}

  ngOnInit() {
    // The shared modal class is a fixed 85vh tall, which leaves half the
    // sheet empty under a short list. Size it to the list, up to that cap.
    const perRow = 80;
    const chrome = 150;
    const rows = window.innerWidth > 700 ? this.rows : this.besties.length;
    this.host.nativeElement.closest('ion-modal')?.style.setProperty(
        '--height', `min(85vh, ${chrome + rows * perRow}px)`);
  }

  /** Rows per column when the list splits in two. */
  get rows(): number {
    return Math.ceil(this.besties.length / 2);
  }

  /** Bar length next to the top bestie, 0-100. */
  share(bestie: Bestie): number {
    const most = this.besties[0]?.count || 1;
    return Math.max(3, (bestie.count / most) * 100);
  }

  async navigateToPax(name: string) {
    await this.modalController.dismiss();
    this.router.navigate(['/pax', name]);
  }

  async navigateToVs(name: string) {
    await this.modalController.dismiss();
    this.router.navigate(
        ['/vs', this.paxName.toLowerCase(), name.toLowerCase()]);
  }

  async navigateToWeb() {
    await this.modalController.dismiss();
    this.router.navigate(
        ['/bestie-web'], {queryParams: {pax: this.paxName.toLowerCase()}});
  }

  close() {
    this.modalController.dismiss();
  }
}
