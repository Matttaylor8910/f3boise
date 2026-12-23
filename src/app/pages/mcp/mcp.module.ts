import {CommonModule} from '@angular/common';
import {NgModule} from '@angular/core';
import {IonicModule} from '@ionic/angular';
import {ComponentsModule} from 'src/app/components/components.module';

import {McpPageRoutingModule} from './mcp-routing.module';
import {McpPage} from './mcp.page';

@NgModule({
  imports: [
    CommonModule,
    IonicModule,
    McpPageRoutingModule,
    ComponentsModule,
  ],
  declarations: [McpPage]
})
export class McpPageModule {
}
