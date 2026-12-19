import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {SignInPageRoutingModule} from './sign-in-routing.module';
import {SignInPage} from './sign-in.page';

@NgModule({
  imports: [
    CommonModule,
    // (ngSubmit) comes from here: without it the browser submits the form
    // itself and reloads the page
    FormsModule,
    IonicModule,
    SignInPageRoutingModule,
    ComponentsModule,
  ],
  declarations: [SignInPage],
})
export class SignInPageModule {
}
