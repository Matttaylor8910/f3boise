import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {GoogleMapsModule} from '@angular/google-maps';
import {RouterModule} from '@angular/router';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {WorkoutPage} from './workout.page';

@NgModule({
  imports: [
    CommonModule,
    FormsModule,
    IonicModule,
    GoogleMapsModule,
    ComponentsModule,
    RouterModule.forChild([{path: '', component: WorkoutPage}]),
  ],
  declarations: [WorkoutPage],
})
export class WorkoutPageModule {
}
