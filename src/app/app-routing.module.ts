import {Component, NgModule} from '@angular/core';
import {PreloadAllModules, RouterModule, Routes} from '@angular/router';

import {AdminGuard} from './guards/admin.guard';
import {LuckyGuard} from './guards/lucky.guard';
import {FeatureFlagGuard} from './guards/feature-flag.guard';
import {InstalledAppGuard} from './guards/installed-app.guard';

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
    // one workout: an AO on a day
    path: 'ao/:name/workout/:date',
    loadChildren: () =>
        import('./pages/workout/workout.module').then(m => m.WorkoutPageModule)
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
    path: 'exicon',
    loadChildren: () =>
        import('./pages/exicon/exicon.module').then(m => m.ExiconPageModule)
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
