import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {GoogleMapsModule} from '@angular/google-maps';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {FindPageRoutingModule} from './find-routing.module';
import {FindPage} from './find.page';

@NgModule({
  imports: [
    CommonModule,
    IonicModule,
    GoogleMapsModule,
    FindPageRoutingModule,
    ComponentsModule,
  ],
  declarations: [FindPage]
})
export class FindPageModule {
}
