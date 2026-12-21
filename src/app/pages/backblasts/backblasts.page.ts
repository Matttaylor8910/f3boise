import {Router} from '@angular/router';
import {Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {IonInfiniteScroll} from '@ionic/angular';
import {BackblastService} from 'src/app/services/backblast.service';
import {UtilService} from 'src/app/services/util.service';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {CurrentPaxService} from 'src/app/services/current-pax.service';
import {Backblast, Pax} from 'types';

import {CANYON_AOS, CITY_OF_TREES_AOS, HIGH_DESERT_AOS, SETTLERS_AOS} from '../../../../constants';

const SIZE = 48;
const MAX_SUGGESTIONS = 8;

type FilterField = 'pax'|'qs'|'ao'|'date';

interface FieldConfig {
  value: FilterField;
  label: string;
  operators: string[];
  placeholder: string;
}

const FIELD_CONFIGS: FieldConfig[] = [
  {
    value: 'pax',
    label: 'PAX',
    operators: ['includes', 'does not include'],
    placeholder: 'Type a PAX name',
  },
  {
    value: 'qs',
    label: 'Q',
    operators: ['includes', 'does not include'],
    placeholder: 'Type a PAX name',
  },
  {
    value: 'ao',
    label: 'AO',
    operators: ['is', 'is not'],
    placeholder: 'Type an AO',
  },
  {
    value: 'date',
    label: 'Date',
    operators: ['on or after', 'on or before'],
    placeholder: '',
  },
];

interface FilterRule {
  field: FilterField;
  operator: string;
  value: string;
}

/** A name the search box offers to turn into a rule. */
interface Suggestion {
  field: 'pax'|'ao';
  name: string;
  /** Has led a beatdown, so "Q'd by" is worth offering too. */
  hasQd: boolean;
}

/** One way a rule can read, offered in its token's menu. */
interface RuleOption {
  field: FilterField;
  operator: string;
  label: string;
}

const PEOPLE_OPTIONS: RuleOption[] = [
  {field: 'pax', operator: 'includes', label: 'PAX includes'},
  {field: 'pax', operator: 'does not include', label: 'PAX does not include'},
  {field: 'qs', operator: 'includes', label: 'Q includes'},
  {field: 'qs', operator: 'does not include', label: 'Q does not include'},
];
const AO_OPTIONS: RuleOption[] = [
  {field: 'ao', operator: 'is', label: 'AO is'},
  {field: 'ao', operator: 'is not', label: 'AO is not'},
];
const DATE_OPTIONS: RuleOption[] = [
  {field: 'date', operator: 'on or after', label: 'On or after'},
  {field: 'date', operator: 'on or before', label: 'On or before'},
];

/** One choice in the region bar, with how many backblasts sit behind it. */
interface RegionTab {
  key: string;
  label: string;
  count: number;
}

const REGIONS: Array<{name: string, aos: Set<string>}> = [
  {name: 'City of Trees', aos: CITY_OF_TREES_AOS},
  {name: 'High Desert', aos: HIGH_DESERT_AOS},
  {name: 'Settlers', aos: SETTLERS_AOS},
  {name: 'Canyon', aos: CANYON_AOS},
];

interface FilterState {
  rules: FilterRule[];
}

@Component({
  selector: 'app-backblasts',
  templateUrl: './backblasts.page.html',
  styleUrls: ['./backblasts.page.scss'],
})
export class BackblastsPage implements OnInit, OnDestroy {
  @ViewChild(IonInfiniteScroll) infiniteScroll: IonInfiniteScroll|undefined;
  @ViewChild('search') searchInput?: ElementRef<HTMLInputElement>;

  allBackblasts?: Backblast[];
  filteredBackblasts?: Backblast[];
  backblasts?: Backblast[];

  loading = true;

  readonly fields = FIELD_CONFIGS;

  filterState: FilterState = {
    rules: [],
  };

  /** The region bar: 'all', 'mine', or a region name. */
  tabs: RegionTab[] = [];
  region = 'all';

  /** Free text in the search box: narrows by title, AO, Q or PAX as typed. */
  query = '';
  suggestions: Suggestion[] = [];
  /** Which suggestion the arrow keys are on. */
  activeSuggestion = 0;
  /** Index of the rule whose menu is open, if any. */
  openMenu: number|null = null;

  /** Headline facts about the whole record. */
  aoCount = 0;
  since = '';

  readonly skeletonRows = [0, 1, 2, 3, 4, 5, 6, 7];

  private qLower = new Set<string>();
  private paxNames: string[] = [];
  private aoNames: string[] = [];
  private paxLower = new Set<string>();
  private aoLower = new Set<string>();
  /** The viewer's regular AOs, lowercased. */
  private myAos = new Set<string>();
  private paxSubscription?: Subscription;

  constructor(
      public readonly utilService: UtilService,
      private readonly backblastService: BackblastService,
      private readonly currentPaxService: CurrentPaxService,
      private readonly router: Router,
  ) {}

  /** A region or 'mine' a link asked for, held until its tab exists. */
  private wantedRegion = '';

  /**
   * A link can open the list narrowed: ?ao=bleach for one AO's backblasts,
   * ?show=mine or ?show=settlers for a tab of the region bar.
   */
  private readLink() {
    const params = this.router.parseUrl(this.router.url).queryParams;
    const show = params['show'];
    if (typeof show === 'string' && show) {
      this.wantedRegion = show.toLowerCase();
    }
    const ao = params['ao'];
    if (typeof ao !== 'string' || !ao || !this.allBackblasts) return;
    const key = (name: string) =>
        this.utilService.normalizeName(name).trim().toLowerCase();
    const name = this.aoNames.find(n => key(n) === key(ao));
    if (!name) return;
    this.filterState.rules =
        this.filterState.rules.filter(rule => rule.field !== 'ao');
    this.filterState.rules.push({field: 'ao', operator: 'is', value: name});
  }

  ionViewWillEnter() {
    if (!this.allBackblasts) return;
    this.readLink();
    this.applyFilter();
  }

  async ngOnInit() {
    this.allBackblasts = await this.backblastService.getAllData();

    // build the typeahead pools, keeping first-seen display casing
    const pax = new Map<string, string>();
    const aos = new Map<string, string>();
    let earliest = '';
    for (const bb of this.allBackblasts) {
      for (const name of [...bb.pax, ...bb.qs]) {
        const lower = name.toLowerCase();
        if (!pax.has(lower)) pax.set(lower, name);
      }
      for (const q of bb.qs) this.qLower.add(q.toLowerCase());
      if (bb.date && (!earliest || bb.date < earliest)) earliest = bb.date;
      const aoLower = bb.ao.trim().toLowerCase();
      if (!aos.has(aoLower)) aos.set(aoLower, bb.ao.trim());
    }
    const byName = (a: string, b: string) =>
        a.toLowerCase().localeCompare(b.toLowerCase());
    this.paxNames = Array.from(pax.values()).sort(byName);
    this.aoNames = Array.from(aos.values()).sort(byName);
    this.paxLower = new Set(pax.keys());
    this.aoLower = new Set(aos.keys());

    this.aoCount = aos.size;
    this.since = earliest ? moment(earliest).format('MMMM YYYY') : '';

    this.readLink();
    this.applyFilter();

    this.paxSubscription =
        this.currentPaxService.pax$.subscribe(async (pax: Pax|undefined) => {
          const aos =
              pax ? await this.currentPaxService.getMyAos(pax.name) : [];
          this.myAos = new Set(aos.map(ao => ao.name));
          this.applyFilter();
        });
  }

  ngOnDestroy() {
    this.paxSubscription?.unsubscribe();
  }

  setRegion(key: string) {
    this.region = key;
    this.applyFilter();
  }

  get hasFilters(): boolean {
    return this.filterState.rules.length > 0 || !!this.query.trim() ||
        this.region !== 'all';
  }

  // close a token's menu when the click lands anywhere else
  @HostListener('document:click')
  closeMenu() {
    this.openMenu = null;
  }

  toggleMenu(index: number, event: Event) {
    event.stopPropagation();
    this.openMenu = this.openMenu === index ? null : index;
  }

  /** The ways this rule can read; people rules can flip between PAX and Q. */
  ruleOptions(rule: FilterRule): RuleOption[] {
    return rule.field === 'ao' ? AO_OPTIONS :
                                 rule.field === 'date' ? DATE_OPTIONS :
                                                         PEOPLE_OPTIONS;
  }

  ruleLabel(rule: FilterRule): string {
    return this.ruleOptions(rule)
               .find(
                   option => option.field === rule.field &&
                       option.operator === rule.operator)
               ?.label ??
        this.fieldConfig(rule).label;
  }

  /** Switches how a rule reads, keeping the value it already has. */
  chooseOption(rule: FilterRule, option: RuleOption) {
    this.openMenu = null;
    if (option.field === rule.field && option.operator === rule.operator) {
      return;
    }
    rule.field = option.field;
    rule.operator = option.operator;
    this.applyFilter();
  }

  /** Adds a finished rule. */
  addRule(field: FilterField, operator: string, value: string) {
    this.filterState.rules.push({field, operator, value});
    this.applyFilter();
  }

  addDateRule() {
    // a second date rule most likely closes the range the first one opened
    const hasAfter = this.filterState.rules.some(
        rule => rule.field === 'date' && rule.operator === 'on or after');
    this.addRule('date', hasAfter ? 'on or before' : 'on or after', '');
  }

  clearFilters() {
    this.filterState.rules = [];
    this.region = 'all';
    this.query = '';
    this.suggestions = [];
    this.openMenu = null;
    this.applyFilter();
  }

  onQueryInput(event: Event) {
    this.query = (event.target as HTMLInputElement)?.value ?? '';
    this.updateSuggestions();
    this.applyFilter();
  }

  onQueryKeydown(event: KeyboardEvent) {
    const count = this.suggestions.length;
    switch (event.key) {
      case 'ArrowDown':
        if (!count) return;
        event.preventDefault();
        this.activeSuggestion = (this.activeSuggestion + 1) % count;
        break;
      case 'ArrowUp':
        if (!count) return;
        event.preventDefault();
        this.activeSuggestion = (this.activeSuggestion - 1 + count) % count;
        break;
      case 'Enter':
        if (!count) return;
        event.preventDefault();
        this.pickSuggestion(this.suggestions[this.activeSuggestion]);
        break;
      case 'Escape':
        this.suggestions = [];
        break;
      case 'Backspace':
        // backing out of an empty box takes the last token with it
        if (!this.query && this.filterState.rules.length) {
          this.removeFilterRule(this.filterState.rules.length - 1);
        }
        break;
      default:
    }
  }

  /**
   * Turns a suggestion into a rule and clears the box for the next one.
   * `asQ` files a PAX under "Q includes" instead of "PAX includes".
   */
  pickSuggestion(suggestion: Suggestion, asQ = false, event?: Event) {
    // keep focus in the box so the next filter is a keystroke away
    event?.preventDefault();
    event?.stopPropagation();
    this.query = '';
    this.suggestions = [];
    if (this.searchInput) this.searchInput.nativeElement.value = '';
    if (suggestion.field === 'ao') {
      this.addRule('ao', 'is', suggestion.name);
    } else {
      this.addRule(asQ ? 'qs' : 'pax', 'includes', suggestion.name);
    }
  }

  onQueryFocus() {
    this.openMenu = null;
    this.updateSuggestions();
  }

  hideSuggestions() {
    setTimeout(() => this.suggestions = [], 150);
  }

  fieldConfig(rule: FilterRule): FieldConfig {
    return this.fields.find(field => field.value === rule.field) ??
        this.fields[0];
  }

  removeFilterRule(index: number, event?: Event) {
    event?.stopPropagation();
    this.openMenu = null;
    this.filterState.rules.splice(index, 1);
    this.applyFilter();
  }

  onDateChange(rule: FilterRule, value: string|null|undefined) {
    rule.value = value ?? '';
    this.applyFilter();
  }

  private updateSuggestions() {
    const query = this.query.trim().toLowerCase();
    this.activeSuggestion = 0;
    if (!query) {
      this.suggestions = [];
      return;
    }

    const taken = new Set(this.filterState.rules.map(
        rule => `${rule.field === 'ao' ? 'ao' : 'pax'}:${
            rule.value.toLowerCase()}`));

    // names that start with the query rank above names that just contain it
    const starts: Suggestion[] = [];
    const contains: Suggestion[] = [];
    const scan = (pool: string[], field: 'pax'|'ao') => {
      for (const name of pool) {
        const lower = name.toLowerCase();
        if (taken.has(`${field}:${lower}`)) continue;
        const hasQd = field === 'pax' && this.qLower.has(lower);
        if (lower.startsWith(query)) {
          starts.push({field, name, hasQd});
        } else if (lower.includes(query)) {
          contains.push({field, name, hasQd});
        }
      }
    };
    scan(this.aoNames, 'ao');
    scan(this.paxNames, 'pax');
    this.suggestions = [...starts, ...contains].slice(0, MAX_SUGGESTIONS);
  }

  applyFilter() {
    this.loading = true;

    delete this.backblasts;

    let filtered = this.allBackblasts ?? [];
    if (this.filterState.rules.length > 0) {
      filtered =
          filtered.filter(bb => this.filterState.rules.every(
                              rule => this.applyRule(bb, rule)));
    }

    // whatever is still in the search box narrows across every field
    const query = this.query.trim().toLowerCase();
    if (query) {
      filtered = filtered.filter(bb => this.matchesQuery(bb, query));
    }

    // the bar counts what the search leaves, so each number is what a tap
    // on it would show
    const inRegion = (bb: Backblast, key: string) => {
      const ao = bb.ao.trim().toLowerCase();
      if (key === 'all') return true;
      if (key === 'mine') return this.myAos.has(ao);
      return !!REGIONS.find(r => r.name === key)?.aos.has(ao);
    };
    const tabs: RegionTab[] = [{key: 'all', label: 'All', count: filtered.length}];
    if (this.myAos.size > 0) {
      tabs.push({
        key: 'mine',
        label: 'My AOs',
        count: filtered.filter(bb => inRegion(bb, 'mine')).length,
      });
    }
    for (const {name} of REGIONS) {
      tabs.push({
        key: name,
        label: name,
        count: filtered.filter(bb => inRegion(bb, name)).length,
      });
    }
    this.tabs = tabs;
    if (this.wantedRegion) {
      const slug = (key: string) => key.toLowerCase().replace(/\s+/g, '-');
      const tab = tabs.find(t => slug(t.key) === this.wantedRegion);
      // 'mine' only shows once his AOs are known, so keep waiting for it
      if (tab) {
        this.region = tab.key;
        this.wantedRegion = '';
      }
    } else if (!tabs.some(tab => tab.key === this.region)) {
      this.region = 'all';
    }
    if (this.region !== 'all') {
      filtered = filtered.filter(bb => inRegion(bb, this.region));
    }

    this.filteredBackblasts = filtered;

    if (this.infiniteScroll) {
      this.infiniteScroll.disabled = false;
    }
    this.loadMore();
  }

  private matchesQuery(bb: Backblast, query: string): boolean {
    return bb.ao.toLowerCase().includes(query) ||
        (bb.title ?? '').toLowerCase().includes(query) ||
        bb.qs.some(name => name.toLowerCase().includes(query)) ||
        bb.pax.some(name => name.toLowerCase().includes(query));
  }

  private applyRule(bb: Backblast, rule: FilterRule): boolean {
    const value = rule.value.toLowerCase().trim();
    if (!value) {
      return true;
    }

    switch (rule.field) {
      case 'qs':
        return this.evaluateArrayField(bb.qs, rule.operator, value);
      case 'pax':
        return this.evaluateArrayField(bb.pax, rule.operator, value);
      case 'ao':
        return this.evaluateStringField(bb.ao, rule.operator, value);
      case 'date':
        // ISO dates compare lexicographically
        return rule.operator === 'on or after' ? bb.date >= value :
                                                 bb.date <= value;
      default:
        return true;
    }
  }

  /**
   * Exact match once a full name is picked from the typeahead, otherwise a
   * forgiving substring match so results narrow while typing.
   */
  private evaluateArrayField(
      fieldValues: string[], operator: string, value: string): boolean {
    const lower = fieldValues.map(name => name.toLowerCase());
    const matches = this.paxLower.has(value) ?
        lower.includes(value) :
        lower.some(name => name.includes(value));
    return operator === 'does not include' ? !matches : matches;
  }

  private evaluateStringField(
      fieldValue: string, operator: string, value: string): boolean {
    const lower = fieldValue.trim().toLowerCase();
    const matches =
        this.aoLower.has(value) ? lower === value : lower.includes(value);
    return operator === 'is not' ? !matches : matches;
  }

  loadMore(event?: any) {
    this.loading = true;

    const doLoad = () => {
      const backblasts = this.backblasts ?? [];
      const filtered = this.filteredBackblasts ?? [];
      const start = backblasts.length;
      const end = start + SIZE;
      backblasts.push(...filtered.slice(start, end));
      this.backblasts = backblasts;

      this.loading = false;

      if (event) {
        event.target.complete();
        if (backblasts.length >= filtered.length) {
          event.target.disabled = true;
        }
      }
    };

    // When loading more via infinite scroll, defer so the "Loading more..." spinner can render
    if (event) {
      setTimeout(doLoad, 0);
    } else {
      doLoad();
    }
  }
}
