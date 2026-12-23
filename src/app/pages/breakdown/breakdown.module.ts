import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {BreakdownPageRoutingModule} from './breakdown-routing.module';
import {BreakdownPage} from './breakdown.page';
import {BestieScene} from './scenes/bestie/bestie.scene';
import {CountScene} from './scenes/count/count.scene';
import {DawnScene} from './scenes/dawn/dawn.scene';
import {ElementsScene} from './scenes/elements/elements.scene';
import {EncoreScene} from './scenes/encore/encore.scene';
import {GoalScene} from './scenes/goal/goal.scene';
import {FaceComponent} from './scenes/face.component';
import {FinaleScene} from './scenes/finale/finale.scene';
import {HomeScene} from './scenes/home/home.scene';
import {LedScene} from './scenes/led/led.scene';
import {LineageScene} from './scenes/lineage/lineage.scene';
import {OrbitScene} from './scenes/orbit/orbit.scene';
import {RidgelineScene} from './scenes/ridgeline/ridgeline.scene';
import {RingScene} from './scenes/ring/ring.scene';
import {RoamScene} from './scenes/roam/roam.scene';
import {TrophiesScene} from './scenes/trophies/trophies.scene';
import {VersusScene} from './scenes/versus/versus.scene';

/**
 * The Beatdown Breakdown from 2026 on: a man's year, told as a story he
 * taps through. Earlier years open pages/beatdown-breakdown.
 */
@NgModule({
  imports: [
    CommonModule,
    ComponentsModule,
    // (ngSubmit) on the phone form comes from here
    FormsModule,
    IonicModule,
    BreakdownPageRoutingModule,
  ],
  declarations: [
    BreakdownPage,
    BestieScene,
    CountScene,
    DawnScene,
    ElementsScene,
    EncoreScene,
    GoalScene,
    FaceComponent,
    FinaleScene,
    HomeScene,
    LedScene,
    LineageScene,
    OrbitScene,
    RidgelineScene,
    RingScene,
    RoamScene,
    TrophiesScene,
    VersusScene,
  ],
})
export class BreakdownPageModule {
}
