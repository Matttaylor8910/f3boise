import {Component, NgModule} from '@angular/core';
import {PreloadAllModules, RouterModule, Routes, UrlMatchResult, UrlSegment} from '@angular/router';

import {AdminGuard} from './guards/admin.guard';
import {LuckyGuard} from './guards/lucky.guard';
import {FeatureFlagGuard} from './guards/feature-flag.guard';
import {InstalledAppGuard} from './guards/installed-app.guard';
import {BREAKDOWN_STORY_SINCE} from './util/beatdown-breakdown';

/**
 * A year from 2026 on (/2026): the Beatdown Breakdown as a story. Earlier
 * years fall through to the original, below it.
 */
export function breakdownStoryYear(segments: UrlSegment[]): UrlMatchResult|
    null {
  if (segments.length !== 1 || !/^\d{4}$/.test(segments[0].path)) return null;
  if (Number(segments[0].path) < BREAKDOWN_STORY_SINCE) return null;
  return {consumed: segments, posParams: {year: segments[0]}};
}

const routes: Routes = [
  {
    path: '',
    canActivate: [InstalledAppGuard],
    loadChildren: () =>
        import('./pages/home/home.module').then(m => m.HomePageModule)
  },
  {
    path: 'ao/:name',
    loadChildren: () => import('./pages/ao/ao.module').then(m => m.AoPageModule)
  },
  {
    path: 'region/:name',
    loadChildren: () => import('./pages/ao/ao.module').then(m => m.AoPageModule)
  },
  {
    path: 'dd/:name',
    loadChildren: () => import('./pages/ao/ao.module').then(m => m.AoPageModule)
  },
  {
    path: 'pax/:name',
    loadChildren: () =>
        import('./pages/pax/pax.module').then(m => m.PaxPageModule)
  },
  {
    path: 'fng',
    canActivate: [InstalledAppGuard],
    loadChildren: () =>
        import('./pages/fng/fng.module').then(m => m.FNGPageModule)
  },
  {
    // the home page, opened at its workouts
    path: 'workouts',
    canActivate: [InstalledAppGuard],
    data: {section: 'workouts'},
    loadChildren: () =>
        import('./pages/home/home.module').then(m => m.HomePageModule)
  },
  {
    // the old address of what /ao/<name> now opens with
    path: 'ao/:name/details',
    data: {view: 'details'},
    loadChildren: () => import('./pages/ao/ao.module').then(m => m.AoPageModule)
  },
  {
    // everything an AO has logged, a step past its own page
    path: 'ao/:name/stats',
    data: {view: 'stats'},
    loadChildren: () => import('./pages/ao/ao.module').then(m => m.AoPageModule)
  },
  {
    // a workout's own page, for a morning: the AO's page has it all now
    path: 'ao/:name/workout/:date',
    redirectTo: 'ao/:name',
  },
  {
    path: 'ao/:name/kotter',
    loadChildren: () =>
        import('./pages/kotter/kotter.module').then(m => m.KotterPageModule)
  },
  {
    path: 'region/:name/kotter',
    loadChildren: () =>
        import('./pages/kotter/kotter.module').then(m => m.KotterPageModule)
  },
  {
    path: 'q-line-up',
    loadChildren: () => import('./pages/q-line-up/q-line-up.module')
                            .then(m => m.QLineUpPageModule)
  },
  {
    path: 'challenges',
    loadChildren: () => import('./pages/challenges/challenges.module')
                            .then(m => m.ChallengesPageModule)
  },
  {
    path: 'backblasts',
    loadChildren: () => import('./pages/backblasts/backblasts.module')
                            .then(m => m.BackblastsPageModule)
  },
  {
    path: 'backblasts/:id',
    loadChildren: () =>
        import('./pages/backblast-detail/backblast-detail.module')
            .then(m => m.BackblastDetailPageModule)
  },
  {
    path: 'calendar',
    loadChildren: () => import('./pages/calendar/calendar.module')
                            .then(m => m.CalendarPageModule)
  },
  {
    path: 'summary',
    loadChildren: () =>
        import('./pages/summary/summary.module').then(m => m.SummaryPageModule)
  },
  {
    path: 'family-tree',
    loadChildren: () => import('./pages/family-tree/family-tree.module')
                            .then(m => m.FamilyTreePageModule)
  },
  {
    path: 'lucky',
    component: Component,
    canActivate: [LuckyGuard],
  },
  {
    path: 'map',
    loadChildren: () =>
        import('./pages/map/map.module').then(m => m.MapPageModule),
  },
  {
    // unlisted: how to connect an AI to F3 Boise, handed to the nerds by hand
    path: 'mcp',
    loadChildren: () =>
        import('./pages/mcp/mcp.module').then(m => m.McpPageModule)
  },
  {
    path: 'exicon',
    loadChildren: () =>
        import('./pages/exicon/exicon.module').then(m => m.ExiconPageModule)
  },
  {
    // things to pull out at a beatdown: the EMOM timer, for a start
    path: 'tools',
    loadChildren: () =>
        import('./pages/tools/tools.module').then(m => m.ToolsPageModule)
  },
  {
    path: 'admin',
    loadChildren: () =>
        import('./pages/admin/admin.module').then(m => m.AdminPageModule),
    canActivate: [AdminGuard],
  },
  {
    path: 'vs',
    loadChildren: () => import('./pages/vs/vs.module').then(m => m.VsPageModule)
  },
  {
    path: 'bestie-web',
    loadChildren: () => import('./pages/bestie-web/bestie-web.module')
                            .then(m => m.BestieWebPageModule)
  },
  {
    path: 'stats',
    canActivate: [InstalledAppGuard],
    loadChildren: () => import('./pages/dashboard/dashboard.module')
                            .then(m => m.DashboardPageModule)
  },
  {
    // the app's own conversation, for the men it's switched on for
    path: 'chat',
    canActivate: [FeatureFlagGuard],
    data: {flag: 'messaging'},
    loadChildren: () =>
        import('./pages/chat/chat.module').then(m => m.ChatPageModule)
  },
  {
    path: 'chat/:id',
    canActivate: [FeatureFlagGuard],
    data: {flag: 'messaging'},
    loadChildren: () => import('./pages/chat-channel/chat-channel.module')
                            .then(m => m.ChatChannelPageModule)
  },
  {
    path: 'tomorrow',
    loadChildren: () => import('./pages/tomorrow/tomorrow.module')
                            .then(m => m.TomorrowPageModule)
  },
  {
    path: 'aos',
    loadChildren: () => import('./pages/ao-directory/ao-directory.module')
                            .then(m => m.AoDirectoryPageModule)
  },
  {
    path: 'invite',
    loadChildren: () =>
        import('./pages/invite/invite.module').then(m => m.InvitePageModule)
  },
  {
    path: 'find',
    loadChildren: () =>
        import('./pages/find/find.module').then(m => m.FindPageModule)
  },
  // the sign-in page as the first thing a new install shows
  {
    path: 'welcome',
    canActivate: [InstalledAppGuard],
    loadChildren: () =>
        import('./pages/sign-in/sign-in.module').then(m => m.SignInPageModule)
  },
  {
    path: 'sign-in',
    loadChildren: () =>
        import('./pages/sign-in/sign-in.module').then(m => m.SignInPageModule)
  },
  {
    matcher: breakdownStoryYear,
    loadChildren: () => import('./pages/breakdown/breakdown.module')
                            .then(m => m.BreakdownPageModule)
  },
  {
    // the original Beatdown Breakdown, for the years it was made for
    path: ':year',
    loadChildren: () =>
        import('./pages/beatdown-breakdown/beatdown-breakdown.module')
            .then(m => m.BeatdownBreakdownPageModule)
  }
];

// fallback to home, must be the last route in this list
routes.push({
  path: '**',
  redirectTo: '',
  pathMatch: 'full',
});

@NgModule({
  imports: [
    RouterModule.forRoot(routes, {preloadingStrategy: PreloadAllModules}),
  ],
  exports: [RouterModule]
})
export class AppRoutingModule {
}
