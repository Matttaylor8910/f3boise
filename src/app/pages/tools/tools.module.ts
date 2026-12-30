import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {EmomPage} from './emom/emom.page';
import {LadderPage} from './ladder/ladder.page';
import {TabataPage} from './tabata/tabata.page';
import {ToolsPageRoutingModule} from './tools-routing.module';
import {ToolsPage} from './tools.page';

@NgModule({
  imports: [
    CommonModule,
    IonicModule,
    ToolsPageRoutingModule,
    ComponentsModule,
  ],
  declarations: [ToolsPage, EmomPage, TabataPage, LadderPage]
})
export class ToolsPageModule {
}
