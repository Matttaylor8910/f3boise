import {NgModule} from '@angular/core';
import {RouterModule, Routes} from '@angular/router';

import {McpPage} from './mcp.page';

const routes: Routes = [{path: '', component: McpPage}];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
})
export class McpPageRoutingModule {
}
