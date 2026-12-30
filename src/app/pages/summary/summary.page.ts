import {Component, OnInit} from '@angular/core';
import {ActivatedRoute, Router} from '@angular/router';
import * as moment from 'moment';
import {ModalController} from '@ionic/angular';
import {MilestoneModalComponent} from 'src/app/components/milestone-modal/milestone-modal.component';
import {BackblastService} from 'src/app/services/backblast.service';
import {Backblast} from 'types';
import {MilestoneService} from 'src/app/services/milestone.service';
import {UtilService} from 'src/app/services/util.service';

import {REGION, REGION_LABELS} from '../../../../constants';

/** Months shown on first paint, and added per "show more". */
const INITIAL_MONTHS = 3;
const MONTHS_PER_PAGE = 6;

interface MonthlyStats {
  // the display name of this month like January 2021
  displayName: string;

  // PAX that posted at least once this month
  allPax: Set<string>;

  qs: Set<string>;

  // new guys to the region, showing up for the first time
  fngs: Set<string>;
  fngAoMap: Map<string, string[]>;
  fngsByAo: {name: string, fngs: string[]}[];
  breakdownFngsByAo: boolean;
  // the full PAX avatar wall is folded away until asked for
  showAllPax?: boolean;

  // PAX that were missing last month that came back this month
  returnedPax: Set<string>;

  // PAX that were present last month but didn't post this month
  missingPax: Set<string>;

  // The total number of posts for the month
  totalPosts: number;

  // The total number of posts for the month
  totalBeatdowns: number;

  // PAX count against the month before; unset for the month in progress
  paxDelta?: number;
  // "Oct", the month the delta is measured against
  prevName?: string;

  // PAX that hit milestones this month, grouped by milestone
  milestonePax: {milestone: number, pax: string[], paxNames: string}[];

  // Total number of PAX who hit milestones this month
  totalMilestonePax: number;

  // VQ tracking
  vqs: {name: string, ao: string, id?: string}[];
  totalVQs: number;
}

interface DateRangeStats {
  // PAX that posted at least once in this period
  allPax: Set<string>;
  qs: Set<string>;
  fngs: Set<string>;
  returnedPax: Set<string>;
  missingPax: Set<string>;
  totalPosts: number;
  totalBeatdowns: number;
  milestonePax: {milestone: number, pax: string[], paxNames: string}[];
  totalMilestonePax: number;
  vqs:
      {name: string,
       ao: string,
       id?: string,
       normalizedName: string,
       normalizedAo: string}[];
  totalVQs: number;
  // Add normalized names for display
  normalizedFngs: string[];
  normalizedReturnedPax: string[];
  normalizedMissingPax: string[];
  fngsByAo: {name: string, fngs: string[]}[];
  breakdownFngsByAo: boolean;
}

@Component({
  selector: 'app-summary',
  templateUrl: './summary.page.html',
  styleUrls: ['./summary.page.scss'],
})
export class SummaryPage implements OnInit {
  ao: string;
  region?: REGION;
  /** The regions to narrow to; "All of Boise" is the absence of one. */
  readonly regions = Object.values(REGION)
                         .map(value => ({value, label: REGION_LABELS[value]}))
                         .sort((a, b) => a.label.localeCompare(b.label));
  monthlyStats?: MonthlyStats[];
  /**
   * The months rendered so far. Every month since 2021 with every PAX's
   * avatar is thousands of images, so they come in a few at a time.
   */
  visibleMonths: MonthlyStats[] = [];
  dateRangeStats?: DateRangeStats;
  startDate?: string;
  endDate?: string;
  selectedTab: 'monthly'|'range' = 'monthly';
  tabs = [
    {label: 'Monthly Breakdown', value: 'monthly'},
    {label: 'Custom Range', value: 'range'}
  ];

  constructor(
      public readonly utilService: UtilService,
      private readonly backblastService: BackblastService,
      private readonly route: ActivatedRoute,
      private readonly router: Router,
      private readonly milestoneService: MilestoneService,
      private readonly modalController: ModalController,
  ) {
    const region = this.route.snapshot.queryParamMap.get('region') as REGION;
    this.region = Object.values(REGION).includes(region) ? region : undefined;
    this.ao = this.route.snapshot.queryParamMap.get('ao') as string;
    this.startDate =
        this.route.snapshot.queryParamMap.get('startDate') ?? undefined;
    this.endDate =
        this.route.snapshot.queryParamMap.get('endDate') ?? undefined;
    // Default to monthly tab
    this.selectedTab = this.isValidDateRange() ? 'range' : 'monthly';
  }

  /**
   * Every VQ at one of the given backblasts. A VQ is the first beatdown a
   * PAX leads on his own: a first Q shared with a co-Q doesn't count, and
   * the one he leads alone after it does. Judged across every backblast,
   * so a region or an AO lists the VQs that happened there.
   */
  private async vqHits(scoped: Backblast[]):
      Promise<{name: string, ao: string, id?: string, date: string}[]> {
    const key = (bb: Backblast) => bb.id ?? `${bb.date}|${bb.ao}|${bb.title}`;
    const inScope = new Set(scoped.map(key));
    const everything = await this.backblastService.getAllData();
    const oldestFirst =
        [...everything].sort((a, b) => a.date.localeCompare(b.date));
    const ledAlone = new Set<string>();
    const hits: {name: string, ao: string, id?: string, date: string}[] = [];
    for (const bb of oldestFirst) {
      if (bb.qs?.length !== 1) continue;
      const lower = bb.qs[0].toLowerCase();
      if (ledAlone.has(lower)) continue;
      ledAlone.add(lower);
      if (inScope.has(key(bb))) {
        hits.push({name: bb.qs[0], ao: bb.ao, id: bb.id, date: bb.date});
      }
    }
    return hits;
  }

  /**
   * Every century a PAX crossed at one of the given backblasts. The count is
   * his posts everywhere, so a region or an AO lists the milestones that
   * landed there, and each one matches its celebration sheet.
   */
  private async milestoneHits(scoped: Backblast[]):
      Promise<{name: string, milestone: number, date: string}[]> {
    const key = (bb: Backblast) => bb.id ?? `${bb.date}|${bb.ao}|${bb.title}`;
    const inScope = new Set(scoped.map(key));
    const everything = await this.backblastService.getAllData();
    const oldestFirst =
        [...everything].sort((a, b) => a.date.localeCompare(b.date));
    const counts = new Map<string, number>();
    const hits: {name: string, milestone: number, date: string}[] = [];
    for (const bb of oldestFirst) {
      for (const name of bb.pax) {
        const lower = name.toLowerCase();
        const total = (counts.get(lower) ?? 0) + 1;
        counts.set(lower, total);
        if (total % 100 === 0 && inScope.has(key(bb))) {
          hits.push({name, milestone: total, date: bb.date});
        }
      }
    }
    return hits;
  }

  /** The celebration sheet for a PAX who crossed a century in this range. */
  async openMilestone(name: string, milestone: number) {
    const hit = this.milestoneService.findHit(
        name, milestone, await this.backblastService.getAllData());
    if (!hit) return;
    const modal = await this.modalController.create({
      component: MilestoneModalComponent,
      cssClass: 'milestone-modal',
      componentProps: {
        paxName: name,
        milestone,
        date: hit.date,
        backblastId: hit.id,
      },
    });
    await modal.present();
  }

  /**
   * Narrow every number on the page to one region, or back to all of
   * Boise. The address keeps the choice, so a narrowed summary can be shared.
   */
  async setRegion(region?: REGION, event?: Event) {
    // on a phone the row slides: bring the one just picked fully into view
    (event?.currentTarget as HTMLElement | undefined)
        ?.scrollIntoView({block: 'nearest', inline: 'nearest'});
    if (region === this.region && !this.ao) return;
    this.region = region;
    this.ao = '';
    this.monthlyStats = undefined;
    this.visibleMonths = [];
    this.dateRangeStats = undefined;
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {region: region ?? null, ao: null},
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
    await this.calculateMonthlyStats();
    if (this.showDateRange() && this.isValidDateRange()) {
      await this.calculateDateRangeStats();
    }
  }

  async ngOnInit() {
    await this.calculateMonthlyStats();
    if (this.showDateRange() && this.isValidDateRange()) {
      await this.calculateDateRangeStats();
    }
  }

  isValidDateRange(): boolean {
    return !!(this.startDate && this.endDate && this.startDate < this.endDate);
  }

  async onTabChange(tab: 'monthly'|'range') {
    this.selectedTab = tab;
    if (tab === 'range') {
      if (this.isValidDateRange()) {
        await this.calculateDateRangeStats();
      } else {
        this.dateRangeStats = undefined;
      }
    }
  }

  async onDateChange() {
    if (this.selectedTab === 'range' && this.isValidDateRange()) {
      await this.calculateDateRangeStats();
    } else if (this.selectedTab === 'range') {
      this.dateRangeStats = undefined;
    }
  }

  async calculateMonthlyStats() {
    const region = this.region;
    const allData = await this.getAllData();
    const hits = await this.milestoneHits(allData);
    const vqs = await this.vqHits(allData);
    // the region was changed again while this one was loading
    if (region !== this.region) return;
    const monthlyStats = new Map<string, MonthlyStats>();
    const uniquePax = new Set<string>();
    const paxTotalBeatdowns = new Map<string, number>();

    // oldest first, on a copy: the service's array is shared with every
    // other page (reversing it in place once broke the dashboard), and
    // sorting rather than reversing means its order never matters here
    const oldestFirst =
        [...allData].sort((a, b) => a.date.localeCompare(b.date));
    for (const backblast of oldestFirst) {
      const month = moment(backblast.date).format('MMMM YYYY');
      const monthStats = monthlyStats.get(month) ?? this.newMonthlyStats(month);

      // update the monthly stats
      monthStats.totalPosts += backblast.pax.length;
      monthStats.totalBeatdowns++;

      for (const name of backblast.pax) {
        // keep track of all PAX and new FNGs
        monthStats.allPax.add(name);

        // Track total beatdowns for this PAX
        const currentTotal = paxTotalBeatdowns.get(name) ?? 0;
        const newTotal = currentTotal + 1;
        paxTotalBeatdowns.set(name, newTotal);

        if (!uniquePax.has(name)) {
          monthStats.fngs.add(name);
          uniquePax.add(name);

          // also store the fngs per ao
          const aoFngs = monthStats.fngAoMap.get(backblast.ao) ?? [];
          monthStats.fngAoMap.set(backblast.ao, [...aoFngs, name]);
        }

        // Track Q stats
        if (backblast.qs.includes(name)) {
          monthStats.qs.add(name);
        }
      }

      monthlyStats.set(month, monthStats);
    }

    // a VQ goes in the month he led it
    for (const vq of vqs) {
      const monthStats = monthlyStats.get(moment(vq.date).format('MMMM YYYY'));
      if (!monthStats) continue;
      monthStats.vqs.push({name: vq.name, ao: vq.ao, id: vq.id});
      monthStats.totalVQs++;
    }

    // a milestone goes in the month of the beatdown that made it
    for (const hit of hits) {
      const monthStats =
          monthlyStats.get(moment(hit.date).format('MMMM YYYY'));
      if (!monthStats) continue;
      const group =
          monthStats.milestonePax.find(g => g.milestone === hit.milestone);
      if (group) {
        group.pax.push(hit.name);
      } else {
        monthStats.milestonePax.push(
            {milestone: hit.milestone, pax: [hit.name], paxNames: ''});
      }
    }

    let lastMonth: MonthlyStats;
    monthlyStats.forEach(thisMonth => {
      // sort the fngs by ao
      thisMonth.fngsByAo = Array.from(thisMonth.fngAoMap.entries())
                               .map(([name, fngs]) => ({name, fngs}))
                               .sort((a, b) => b.fngs.length - a.fngs.length);

      // Sort milestone PAX by milestone (descending)
      thisMonth.milestonePax.sort((a, b) => b.milestone - a.milestone);

      // Calculate total milestone PAX and add normalized names
      thisMonth.totalMilestonePax =
          thisMonth.milestonePax.reduce((sum, group) => {
            // Add normalized names for this group
            group.paxNames =
                group.pax.map(name => this.utilService.normalizeName(name))
                    .join(', ');
            return sum + group.pax.length;
          }, 0);

      // Sort VQs by AO name
      thisMonth.vqs.sort((a, b) => a.ao.localeCompare(b.ao));

      if (lastMonth) {
        // store the PAX that posted last month but didn't post this month
        thisMonth.missingPax = new Set([...lastMonth.allPax.values()].filter(
            name => !thisMonth.allPax.has(name)));
        // store the non-FNG PAX that came back and posted this month
        thisMonth.returnedPax = new Set([...thisMonth.allPax.values()].filter(
            name => !thisMonth.fngs.has(name) && !lastMonth.allPax.has(name)));
      }
      lastMonth = thisMonth;
    });

    this.monthlyStats = Array.from(monthlyStats.values()).reverse();
    // a month still in progress would always look like a drop, so it's skipped
    this.monthlyStats.forEach((month, i) => {
      const prev = this.monthlyStats![i + 1];
      if (i === 0 || !prev) return;
      month.paxDelta = month.allPax.size - prev.allPax.size;
      month.prevName = prev.displayName.slice(0, 3);
    });
    this.visibleMonths = this.monthlyStats.slice(0, INITIAL_MONTHS);
  }

  get hasMoreMonths(): boolean {
    return this.visibleMonths.length < (this.monthlyStats?.length ?? 0);
  }

  showMoreMonths() {
    this.visibleMonths = this.monthlyStats!.slice(
        0, this.visibleMonths.length + MONTHS_PER_PAGE);
  }

  async calculateDateRangeStats() {
    const region = this.region;
    const allData = await this.getAllData();
    const hits = await this.milestoneHits(allData);
    const vqHits = await this.vqHits(allData);
    if (region !== this.region) return;
    const startMoment = moment(this.startDate);
    const endMoment = moment(this.endDate);

    // Build PAX history from all data
    interface PaxHistory {
      firstPost: moment.Moment;
      firstQ: moment.Moment|null;
      totalPostsBefore: number;
      totalQsBefore: number;
      totalPostsInRange: number;
      totalQsInRange: number;
      aosFng: Set<string>;  // AOs where FNG in range
    }
    const paxHistory = new Map<string, PaxHistory>();
    const aoFngMap = new Map<string, string[]>();

    // First pass: build full history
    for (const bb of allData) {
      const date = moment(bb.date);
      for (const name of bb.pax) {
        let hist = paxHistory.get(name);
        if (!hist) {
          hist = {
            firstPost: date,
            firstQ: null,
            totalPostsBefore: 0,
            totalQsBefore: 0,
            totalPostsInRange: 0,
            totalQsInRange: 0,
            aosFng: new Set<string>(),
          };
          paxHistory.set(name, hist);
        }
        // Update first post
        if (date.isBefore(hist.firstPost)) hist.firstPost = date;
      }
      for (const name of bb.qs) {
        let hist = paxHistory.get(name);
        if (!hist) {
          hist = {
            firstPost: date,
            firstQ: date,
            totalPostsBefore: 0,
            totalQsBefore: 0,
            totalPostsInRange: 0,
            totalQsInRange: 0,
            aosFng: new Set<string>(),
          };
          paxHistory.set(name, hist);
        }
        // Update first Q
        if (!hist.firstQ || date.isBefore(hist.firstQ)) hist.firstQ = date;
      }
    }

    // Second pass: count posts/Qs before and in range, and collect FNG AOs
    for (const bb of allData) {
      const date = moment(bb.date);
      for (const name of bb.pax) {
        const hist = paxHistory.get(name)!;
        if (date.isBefore(startMoment)) {
          hist.totalPostsBefore++;
          if (bb.qs.includes(name)) hist.totalQsBefore++;
        } else if (
            date.isSameOrAfter(startMoment) && date.isSameOrBefore(endMoment)) {
          hist.totalPostsInRange++;
          if (bb.qs.includes(name)) hist.totalQsInRange++;
          // FNG by AO
          if (hist.firstPost.isSame(date, 'day')) {
            const aoFngs = aoFngMap.get(bb.ao) ?? [];
            if (!aoFngs.includes(name)) {
              aoFngs.push(name);
              aoFngMap.set(bb.ao, aoFngs);
            }
            hist.aosFng.add(bb.ao);
          }
        }
      }
    }

    // Now, build the stats for the range
    const allPax = new Set<string>();
    const qs = new Set<string>();
    const fngs = new Set<string>();
    const vqs:
        {name: string,
         ao: string,
         id?: string,
         normalizedName: string,
         normalizedAo: string}[] = [];
    const milestones: {milestone: number, pax: string[], paxNames: string}[] =
        [];
    let totalPosts = 0;
    let totalBeatdowns = 0;
    let totalVQs = 0;
    let totalMilestonePax = 0;

    // For milestone grouping
    const milestoneMap = new Map<number, string[]>();

    for (const [name, hist] of paxHistory.entries()) {
      // FNG: first post in range
      if (hist.firstPost.isSameOrAfter(startMoment) &&
          hist.firstPost.isSameOrBefore(endMoment)) {
        fngs.add(name);
      }
      // All PAX and Qs in range
      if (hist.totalPostsInRange > 0) allPax.add(name);
      if (hist.totalQsInRange > 0) qs.add(name);
    }

    // the VQs led inside the range
    for (const vq of vqHits) {
      const date = moment(vq.date);
      if (date.isBefore(startMoment) || date.isAfter(endMoment)) continue;
      vqs.push({
        name: vq.name,
        ao: vq.ao,
        id: vq.id,
        normalizedName: this.utilService.normalizeName(vq.name),
        normalizedAo: this.utilService.normalizeName(vq.ao),
      });
      totalVQs++;
    }
    vqs.sort((a, b) => a.ao.localeCompare(b.ao));

    // the centuries crossed at a beatdown inside the range
    for (const hit of hits) {
      const date = moment(hit.date);
      if (date.isBefore(startMoment) || date.isAfter(endMoment)) continue;
      if (!milestoneMap.has(hit.milestone)) milestoneMap.set(hit.milestone, []);
      milestoneMap.get(hit.milestone)!.push(hit.name);
      totalMilestonePax++;
    }

    // Build milestone groups
    for (const [milestone, paxArr] of milestoneMap.entries()) {
      milestones.push({
        milestone,
        pax: paxArr,
        paxNames: paxArr.map(n => this.utilService.normalizeName(n)).join(', ')
      });
    }
    milestones.sort((a, b) => b.milestone - a.milestone);

    // Count posts and beatdowns in range
    for (const bb of allData) {
      const date = moment(bb.date);
      if (date.isSameOrAfter(startMoment) && date.isSameOrBefore(endMoment)) {
        totalPosts += bb.pax.length;
        totalBeatdowns++;
      }
    }

    // FNGs by AO
    const fngsByAo = Array.from(aoFngMap.entries())
                         .map(([name, fngs]) => ({name, fngs}))
                         .sort((a, b) => b.fngs.length - a.fngs.length);

    // Returned and missing PAX
    const baselinePax = new Set<string>();
    for (const [name, hist] of paxHistory.entries()) {
      if (hist.totalPostsBefore > 0) baselinePax.add(name);
    }
    const returnedPax = new Set(
        [...allPax].filter(name => !fngs.has(name) && !baselinePax.has(name)));
    const missingPax =
        new Set([...baselinePax].filter(name => !allPax.has(name)));

    // Pre-calculate normalized names for display
    const normalizedFngs =
        Array.from(fngs).map(name => this.utilService.normalizeName(name));
    const normalizedReturnedPax =
        Array.from(returnedPax)
            .map(name => this.utilService.normalizeName(name));
    const normalizedMissingPax =
        Array.from(missingPax)
            .map(name => this.utilService.normalizeName(name));

    this.dateRangeStats = {
      allPax,
      qs,
      fngs,
      returnedPax,
      missingPax,
      totalPosts,
      totalBeatdowns,
      milestonePax: milestones,
      totalMilestonePax,
      vqs,
      totalVQs,
      normalizedFngs,
      normalizedReturnedPax,
      normalizedMissingPax,
      // For card UI:
      fngsByAo,
      breakdownFngsByAo: false,
    } as any;
  }

  private async getAllData() {
    return this.region ?
        await this.backblastService.getBackblastsForAo(this.region) :
        this.ao ? await this.backblastService.getBackblastsForAo(this.ao) :
                  await this.backblastService.getAllData();
  }

  /** Whose numbers these are, for the page heading. */
  get scope(): string {
    if (this.region) return `${REGION_LABELS[this.region]} region`;
    if (this.ao) return this.utilService.normalizeName(this.ao);
    return 'All of Boise';
  }

  get title(): string {
    let scope = 'Region';
    if (this.ao) scope = this.utilService.normalizeName(this.ao);
    if (this.region) scope = REGION_LABELS[this.region];
    let dateRange = '';
    if (this.startDate && this.endDate) {
      dateRange = ` (${moment(this.startDate).format('MM/DD')} - ${
          moment(this.endDate).format('MM/DD')})`;
    }
    return `${scope} Summary${dateRange}`;
  }

  copyMonthCard(index: number) {
    const thisMonth = this.monthlyStats![index];
    const prevMonth = this.monthlyStats![index + 1];
    // the very first month has nothing to compare against
    if (!prevMonth) return;
    const [thisName] = thisMonth.displayName.split(' ');
    const [prevName] = prevMonth.displayName.split(' ');

    let string = `We had ${thisMonth.allPax.size} PAX in ${thisName}, ${
        thisMonth.qs.size} of which Qd at least one BD, and we had ${
        thisMonth.returnedPax.size} PAX come back out in ${
        thisName} that didn't post in ${prevName}!\n\n`;

    // Add milestone information if there are any
    if (thisMonth.milestonePax.length > 0) {
      string += `Milestone Achievements in ${thisName}:\n`;
      thisMonth.milestonePax.forEach(group => {
        string += `${group.paxNames} hit ${group.milestone} posts!\n`;
      });
      string += '\n';
    }

    // Add VQ information if there are any
    if (thisMonth.vqs.length > 0) {
      string += `VQ Achievements in ${thisName}:\n`;
      thisMonth.vqs.forEach(vq => {
        string +=
            `${this.utilService.normalizeName(vq.name)} VQ'd at ${vq.ao}\n`;
      });
      string += '\n';
    }

    const fngs =
        Array.from(thisMonth.fngs.values()).map(this.utilService.normalizeName);
    string += `We had ${fngs.length} FNGs in ${
        thisName}! If you met one of these HIMs, keep encouraging them to come out and push them towards joining slack as we see more stickiness that way!\n${
        fngs.join('\n')}\n\n`;

    const missing = Array.from(thisMonth.missingPax.values())
                        .map(this.utilService.normalizeName);
    string += `We had ${missing.length} PAX drop off in ${
        thisName} that came out at least once in ${
        prevName}. If you know one of the HIMs below, maybe give em a shout to encourage them to come join us in the gloom again:\n${
        missing.join('\n')}`;

    this.utilService.copyToClipboard(
        string, 'Copied the deails to the clipboard');
  }

  copyDateRangeCard() {
    if (!this.dateRangeStats) return;
    const start = this.startDate ? moment(this.startDate).format('MM/DD') : '';
    const end = this.endDate ? moment(this.endDate).format('MM/DD') : '';
    let string = `We had ${this.dateRangeStats.allPax.size} PAX from ${
        start} to ${end}, ${
        this.dateRangeStats.qs.size} of which Qd at least one BD, and we had ${
        this.dateRangeStats.returnedPax
            .size} PAX come back out in this period that didn't post before!\n\n`;

    // Add milestone information if there are any
    if (this.dateRangeStats.milestonePax.length > 0) {
      string += `Milestone Achievements in this period:\n`;
      this.dateRangeStats.milestonePax.forEach(group => {
        string += `${group.paxNames} hit ${group.milestone} posts!\n`;
      });
      string += '\n';
    }

    // Add VQ information if there are any
    if (this.dateRangeStats.vqs.length > 0) {
      string += `VQ Achievements in this period:\n`;
      this.dateRangeStats.vqs.forEach(vq => {
        string += `${vq.normalizedName} VQ'd at ${vq.normalizedAo}\n`;
      });
      string += '\n';
    }

    const fngs = this.dateRangeStats.normalizedFngs;
    string += `We had ${
        fngs.length} FNGs in this period! If you met one of these HIMs, keep encouraging them to come out and push them towards joining slack as we see more stickiness that way!\n${
        fngs.join('\n')}\n\n`;

    const missing = this.dateRangeStats.normalizedMissingPax;
    string += `We had ${
        missing
            .length} PAX drop off in this period that came out at least once before. If you know one of the HIMs below, maybe give em a shout to encourage them to come join us in the gloom again:\n${
        missing.join('\n')}`;

    this.utilService.copyToClipboard(
        string, 'Copied the details to the clipboard');
  }

  private newMonthlyStats(displayName: string): MonthlyStats {
    return {
      displayName,
      allPax: new Set<string>(),
      qs: new Set<string>(),
      fngs: new Set<string>(),
      fngAoMap: new Map<string, string[]>(),
      fngsByAo: [],
      breakdownFngsByAo: false,
      returnedPax: new Set<string>(),
      missingPax: new Set<string>(),
      totalPosts: 0,
      totalBeatdowns: 0,
      milestonePax: [],
      totalMilestonePax: 0,
      vqs: [],
      totalVQs: 0,
    };
  }

  showDateRange(): boolean {
    return this.selectedTab === 'range';
  }
}