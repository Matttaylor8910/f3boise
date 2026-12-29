import {Component} from '@angular/core';

interface Tool {
  name: string;
  route: string;
  icon: string;
  what: string;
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
      what: 'Every minute on the minute',
      detail:
          'Pick the minutes and go. Three beeps count you into each one, and ' +
          'the screen shows how many are left.',
    },
    {
      name: 'Tabata Timer',
      route: '/tools/tabata',
      icon: 'timer-outline',
      what: 'Work, rest, repeat',
      detail:
          'Set the work, the rest and the rounds, or take the classic 20 on, ' +
          '10 off for 8. A high beep starts the work and a low one the rest.',
    },
  ];
}
