import {Component, OnDestroy} from '@angular/core';
import {Subscription} from 'rxjs';
import {emailIsAdminBootstrap} from 'src/app/config/privileged-users';
import {AuthService} from 'src/app/services/auth.service';

interface Tool {
  name: string;
  route: string;
  icon: string;
  detail: string;
  /** Still being tried out: only the app's owner sees it listed. */
  ownerOnly?: boolean;
}

/** Things to pull out at a beatdown: timers and the like. */
@Component({
  selector: 'app-tools',
  templateUrl: './tools.page.html',
  styleUrls: ['./tools.page.scss'],
})
export class ToolsPage implements OnDestroy {
  private readonly all: Tool[] = [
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
    {
      name: 'Merkin Ladder',
      route: '/tools/merkin-ladder',
      icon: 'trending-down-outline',
      detail: '10 rounds of 10, down to 1',
      ownerOnly: true,
    },
  ];
  tools: Tool[] = this.all.filter(tool => !tool.ownerOnly);

  private readonly sub: Subscription;

  constructor(authService: AuthService) {
    this.sub = authService.authState$.subscribe(user => {
      const owner = !!user?.emailVerified && emailIsAdminBootstrap(user.email);
      this.tools = this.all.filter(tool => owner || !tool.ownerOnly);
    });
  }

  ngOnDestroy() {
    this.sub.unsubscribe();
  }
}
