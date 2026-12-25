import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {ChallengeDetailPage} from './challenge-detail/challenge-detail.page';
import {ChallengesPageRoutingModule} from './challenges-routing.module';
import {ChallengesPage} from './challenges.page';
import {MyProgressComponent} from './my-progress/my-progress.component';

@NgModule({
  imports: [
    CommonModule, FormsModule, IonicModule, ChallengesPageRoutingModule,
    ComponentsModule
  ],
  declarations: [ChallengesPage, ChallengeDetailPage, MyProgressComponent]
})
export class ChallengesPageModule {
}