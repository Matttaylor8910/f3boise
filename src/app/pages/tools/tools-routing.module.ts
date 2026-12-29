import {NgModule} from '@angular/core';
import {RouterModule, Routes} from '@angular/router';

import {EmomPage} from './emom/emom.page';
import {ToolsPage} from './tools.page';

const routes: Routes = [
  {path: '', component: ToolsPage},
  {path: 'emom', component: EmomPage},
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
})
export class ToolsPageRoutingModule {
}
