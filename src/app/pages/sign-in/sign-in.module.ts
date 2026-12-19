import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {SignInPageRoutingModule} from './sign-in-routing.module';
import {SignInPage} from './sign-in.page';

@NgModule({
  imports: [
    CommonModule,
    IonicModule,
    SignInPageRoutingModule,
    ComponentsModule,
  ],
  declarations: [SignInPage],
})
export class SignInPageModule {
}
