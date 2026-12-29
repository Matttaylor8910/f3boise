import {Component} from '@angular/core';

interface Tool {
  name: string;
  route: string;
  icon: string;
  detail: string;
}

/** Things to pull out at a beatdown: timers and the like. */
@Component({
  selector: 'app-tools',
  templateUrl: './tools.page.html',
  styleUrls: ['./tools.page.scss'],
})
export class ToolsPage {
  readonly tools: Tool[] = [
    {
      name: 'EMOM Timer',
      route: '/tools/emom',
      icon: 'stopwatch-outline',
      detail: 'Every minute on the minute',
    },
    {
      name: 'Tabata Timer',
      route: '/tools/tabata',
      icon: 'timer-outline',
      detail: 'Work, rest, repeat',
    },
  ];
}
