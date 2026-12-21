import {WorkoutFinderComponent} from './workout-finder/workout-finder.component';
import {EventTalkComponent} from './event-talk/event-talk.component';
import {BanterComponent} from './banter/banter.component';
import {WorkoutTalkComponent} from './workout-talk/workout-talk.component';
import {CommonModule, CurrencyPipe} from '@angular/common';
import {NgModule} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {GoogleMapsModule} from '@angular/google-maps';
import {RouterModule} from '@angular/router';
import {IonicModule} from '@ionic/angular';

import {ActionsPopoverPageComponent} from './actions-popover/actions-popover-page.component';
import {AccountGateComponent} from './account-gate/account-gate.component';
import {ActionsPopoverComponent} from './actions-popover/actions-popover.component';
import {AoMomentumComponent} from './ao-momentum/ao-momentum.component';
import {AttendanceTrendComponent} from './attendance-trend/attendance-trend.component';
import {AddParticipantModalComponent} from './add-participant-modal/add-participant-modal.component';
import {AuthButtonComponent} from './auth-button/auth-button.component';
import {BackblastCardComponent} from './backblast-card/backblast-card.component';
import {BackblastGridComponent} from './backblast-grid/backblast-grid.component';
import {BeatdownBreakdownBannerComponent} from './beatdown-breakdown-banner/beatdown-breakdown-banner.component';
import {BestiesGridComponent} from './besties-grid/besties-grid.component';
import {CareBearGymComponent} from './care-bear-gym/care-bear-gym.component';
import {CreateChallengeModalComponent} from './create-challenge-modal/create-challenge-modal.component';
import {CustomDateRangePopoverComponent} from './custom-date-range-popover/custom-date-range-popover.component';
import {DateRangePickerComponent} from './date-range-picker/date-range-picker.component';
import {DayDetailModalComponent} from './day-detail-modal/day-detail-modal.component';
import {DayOfWeekHeatmapComponent} from './day-of-week-heatmap/day-of-week-heatmap.component';
import {DuosGridComponent} from './duos-grid/duos-grid.component';
import {HcListComponent} from './hc-list/hc-list.component';
import {HcPopoverComponent} from './hc-popover/hc-popover.component';
import {HeaderComponent} from './header/header.component';
import {LogProgressModalComponent} from './log-progress-modal/log-progress-modal.component';
import {LoginModalComponent} from './login-modal/login-modal.component';
import {BdCommitComponent} from './bd-commit/bd-commit.component';
import {EditPaxModalComponent} from './edit-pax-modal/edit-pax-modal.component';
import {MilestoneModalComponent} from './milestone-modal/milestone-modal.component';
import {PhoneVerifyComponent} from './phone-verify/phone-verify.component';
import {AoDetailsComponent} from './ao-details/ao-details.component';
import {FirstWorkoutComponent} from './first-workout/first-workout.component';
import {PaxAvatarComponent} from './pax-avatar/pax-avatar.component';
import {PaxFacesComponent} from './pax-faces/pax-faces.component';
import {PaxChipComponent} from './pax-chip/pax-chip.component';
import {PaxListItemComponent} from './pax-list-item/pax-list-item.component';
import {PAXNameComponent} from './pax-name/pax-name.component';
import {QDepthChartComponent} from './q-depth-chart/q-depth-chart.component';
import {RegionMapComponent} from './region-map/region-map.component';
import {SidebarToggleComponent} from './sidebar-toggle/sidebar-toggle.component';
import {SlackLinkComponent} from './slack-link/slack-link.component';
import {SidebarComponent} from './sidebar/sidebar.component';
import {TabBarComponent} from './tab-bar/tab-bar.component';
import {TimeFilterComponent} from './time-filter/time-filter.component';
import {UpdateBannerComponent} from './update-banner/update-banner.component';
import {UserMenuPopoverComponent} from './user-menu-popover/user-menu-popover.component';
import {WorkoutsNavComponent} from './workouts-nav/workouts-nav.component';
import {BestieGuessComponent} from './wrapped/bestie-guess/bestie-guess.component';
import {CombinedBreakdownComponent} from './wrapped/combined-breakdown/combined-breakdown.component';
import {DayBreakdownComponent} from './wrapped/day-breakdown/day-breakdown.component';
import {HomeBaseComponent} from './wrapped/home-base/home-base.component';
import {LeadershipImpactComponent} from './wrapped/leadership-impact/leadership-impact.component';
import {MonthlyChartComponent} from './wrapped/monthly-chart/monthly-chart.component';
import {NarrativeSlideComponent} from './wrapped/narrative-slide/narrative-slide.component';
import {PaxNetworkComponent} from './wrapped/pax-network/pax-network.component';
import {RegionalGrowthStatsComponent} from './wrapped/regional-growth-stats/regional-growth-stats.component';
import {SlideChevronComponent} from './wrapped/slide-chevron/slide-chevron.component';
import {StatCardComponent} from './wrapped/stat-card/stat-card.component';
import {StreaksComponent} from './wrapped/streaks/streaks.component';
import {TopAosBreakdownComponent} from './wrapped/top-aos-breakdown/top-aos-breakdown.component';
import {VideoSlideComponent} from './wrapped/video-slide/video-slide.component';
import {WorkoutTypeBreakdownComponent} from './wrapped/workout-type-breakdown/workout-type-breakdown.component';
import {YouVsYouComponent} from './wrapped/you-vs-you/you-vs-you.component';
import {YearGridComponent} from './year-grid/year-grid.component';

@NgModule({
  declarations: [
    AccountGateComponent,
    ActionsPopoverComponent,
    ActionsPopoverPageComponent,
    AddParticipantModalComponent,
    AoMomentumComponent,
    AttendanceTrendComponent,
    AuthButtonComponent,
    BackblastCardComponent,
    BackblastGridComponent,
    BestiesGridComponent,
    CareBearGymComponent,
    CreateChallengeModalComponent,
    CustomDateRangePopoverComponent,
    DateRangePickerComponent,
    DayDetailModalComponent,
    DuosGridComponent,
    HcListComponent,
    HcPopoverComponent,
    HeaderComponent,
    LoginModalComponent,
    EditPaxModalComponent,
    BdCommitComponent,
    MilestoneModalComponent,
    LogProgressModalComponent,
    PaxAvatarComponent,
    AoDetailsComponent,
    FirstWorkoutComponent,
    BanterComponent,
    WorkoutTalkComponent,
    WorkoutFinderComponent,
    EventTalkComponent,
    PaxFacesComponent,
    PaxChipComponent,
    PaxListItemComponent,
    PAXNameComponent,
    PhoneVerifyComponent,
    SidebarComponent,
    SidebarToggleComponent,
    SlackLinkComponent,
    TabBarComponent,
    TimeFilterComponent,
    UpdateBannerComponent,
    UserMenuPopoverComponent,
    WorkoutsNavComponent,
    YearGridComponent,
    StatCardComponent,
    LeadershipImpactComponent,
    MonthlyChartComponent,
    DayBreakdownComponent,
    PaxNetworkComponent,
    CombinedBreakdownComponent,
    WorkoutTypeBreakdownComponent,
    HomeBaseComponent,
    TopAosBreakdownComponent,
    NarrativeSlideComponent,
    SlideChevronComponent,
    StreaksComponent,
    VideoSlideComponent,
    BestieGuessComponent,
    RegionalGrowthStatsComponent,
    YouVsYouComponent,
    BeatdownBreakdownBannerComponent,
    QDepthChartComponent,
    DayOfWeekHeatmapComponent,
    RegionMapComponent,
  ],
  imports: [
    IonicModule,
    CommonModule,
    FormsModule,
    RouterModule,
    GoogleMapsModule,
  ],
  exports: [
    AccountGateComponent,
    ActionsPopoverComponent,
    ActionsPopoverPageComponent,
    AddParticipantModalComponent,
    AoMomentumComponent,
    AttendanceTrendComponent,
    AuthButtonComponent,
    BackblastCardComponent,
    BackblastGridComponent,
    BestiesGridComponent,
    CareBearGymComponent,
    CreateChallengeModalComponent,
    DateRangePickerComponent,
    DayDetailModalComponent,
    DuosGridComponent,
    HcListComponent,
    HcPopoverComponent,
    HeaderComponent,
    LoginModalComponent,
    EditPaxModalComponent,
    BdCommitComponent,
    MilestoneModalComponent,
    LogProgressModalComponent,
    PaxAvatarComponent,
    AoDetailsComponent,
    FirstWorkoutComponent,
    BanterComponent,
    WorkoutTalkComponent,
    WorkoutFinderComponent,
    EventTalkComponent,
    PaxFacesComponent,
    PaxChipComponent,
    PaxListItemComponent,
    PAXNameComponent,
    PhoneVerifyComponent,
    SidebarComponent,
    SidebarToggleComponent,
    SlackLinkComponent,
    TabBarComponent,
    TimeFilterComponent,
    UpdateBannerComponent,
    UserMenuPopoverComponent,
    WorkoutsNavComponent,
    YearGridComponent,
    StatCardComponent,
    LeadershipImpactComponent,
    MonthlyChartComponent,
    DayBreakdownComponent,
    PaxNetworkComponent,
    CombinedBreakdownComponent,
    WorkoutTypeBreakdownComponent,
    HomeBaseComponent,
    TopAosBreakdownComponent,
    NarrativeSlideComponent,
    SlideChevronComponent,
    StreaksComponent,
    VideoSlideComponent,
    BestieGuessComponent,
    RegionalGrowthStatsComponent,
    YouVsYouComponent,
    BeatdownBreakdownBannerComponent,
    QDepthChartComponent,
    DayOfWeekHeatmapComponent,
    RegionMapComponent,
  ],
  providers: [
    CurrencyPipe,
  ]
})
export class ComponentsModule {
}
