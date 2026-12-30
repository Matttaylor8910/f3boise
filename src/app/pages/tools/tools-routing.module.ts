import {NgModule} from '@angular/core';
import {RouterModule, Routes} from '@angular/router';

import {EmomPage} from './emom/emom.page';
import {LadderPage} from './ladder/ladder.page';
import {TabataPage} from './tabata/tabata.page';
import {ToolsPage} from './tools.page';

const routes: Routes = [
  {path: '', component: ToolsPage},
  {path: 'emom', component: EmomPage},
  {path: 'tabata', component: TabataPage},
  {path: 'merkin-ladder', component: LadderPage},
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
})
export class ToolsPageRoutingModule {
}
