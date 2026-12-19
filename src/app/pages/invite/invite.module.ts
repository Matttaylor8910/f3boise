import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {InvitePageRoutingModule} from './invite-routing.module';
import {InvitePage} from './invite.page';

@NgModule({
  imports: [
    CommonModule,
    // (ngSubmit) comes from here: without it the browser submits the form
    // itself and reloads the page
    FormsModule,
    IonicModule,
    InvitePageRoutingModule,
    ComponentsModule,
  ],
  declarations: [InvitePage],
})
export class InvitePageModule {
}
