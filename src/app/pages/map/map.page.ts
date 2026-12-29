import {Component, HostListener, OnDestroy, OnInit, ViewChild} from '@angular/core';
import {GoogleMap} from '@angular/google-maps';
import {ActivatedRoute, Router} from '@angular/router';
import {AlertController, PopoverController, ToastController} from '@ionic/angular';
import * as moment from 'moment';
import {Subscription} from 'rxjs';
import {ActionsPopoverPageComponent} from 'src/app/components/actions-popover/actions-popover-page.component';
import {PopoverAction,} from 'src/app/components/actions-popover/actions-popover.component';
import {BOISE_REGION_IDS, CreateOrUpdateEventRequest, F3_REGION_WEBSITE_URL, F3ApiService, F3Event, F3Location, F3Org, NationRegionId,} from 'src/app/services/f3-api.service';
import {PlaceSearchService, PlaceSuggestion} from 'src/app/services/place-search.service';
import {WorkoutService} from 'src/app/services/workout.service';
import {QService} from 'src/app/services/q.service';
import {MapPermissions, UserPermissionsService} from 'src/app/services/user-permissions.service';
import {UtilService} from 'src/app/services/util.service';

import {buildAoMarkerOptions} from './map-markers.helpers';
import {DARK_MAP_STYLE} from './map-style';
import {treeLocationSortKey} from './map-tree.helpers';

interface NewAoForm {
  name: string;
  regionId: number;
  addressStreet: string;
  addressCity: string;
  addressState: string;
  addressZip: string;
}

const DAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
];
/** Query param for shareable region selection (`/map?regions=1,2,3`). */
const REGIONS_QUERY_PARAM = 'regions';

const DAY_INDEX: Record<string, number> = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

export const EVENT_TYPES = [
  {id: 1, name: 'Bootcamp'},
  {id: 2, name: 'Run'},
  {id: 3, name: 'Ruck'},
  {id: 9, name: 'Wild Card'},
  {id: 21, name: 'Run/Ruck'},
];

export interface AoDay {
  dayIndex: number;
  dayName: string;
  event: F3Event|null;
}

export interface GroupedAo {
  locationId: number;
  orgId?: number;  // org ID returned from POST /v1/org; used as aoId in event
                   // payloads
  /** AO org ID from events API parents chain when present */
  parentAoId?: number;
  regionId: number;
  name: string;
  /** Formatted address for display */
  address: string;
  /** Structured address parts for editing */
  addressStreet?: string;
  addressCity?: string;
  addressZip?: string;
  region: string;
  description: string;
  eventTypes: string[];
  days: AoDay[];
  position?: google.maps.LatLngLiteral;
  markerOptions?: google.maps.MarkerOptions;
  /**
   * True when the AO's next scheduled workout date has a closure in the Q
   * lineup
   */
  closedNextDate?: boolean;
}

export interface AoUpcomingClosure {
  date: string;
  displayDate: string;
  text: string|null;
}

/**
 * Narrow shape for `/event` POST id resolution. Every `GroupedAo` is
 * assignable.
 */
type AoPayloadContext = Pick<GroupedAo, 'locationId'>&
    Partial<Pick<GroupedAo, 'orgId'|'parentAoId'|'regionId'>>;

export interface DayForm {
  enabled: boolean;
  name: string;
  /** `/event` description — distinct from AO org description */
  description: string;
  startTime: string;
  endTime: string;
  eventTypeId: number;
}

// ── Region tree (inspection / cleanup view) ───────────────────────

export interface TreeEvent {
  id: number;
  name: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  eventTypeName: string;
}

export interface AoDot {
  date: string;
  displayDate: string;
  closed: boolean;
  text: string|null;
}

export interface TreeAo {
  orgId: number;
  name: string;
  events: TreeEvent[];
  /** Whether current user may rename this AO from the region tree */
  permRenameAo: boolean;
  /** Whether current user may delete/deactivate this AO (region gate) */
  permDeleteAo: boolean;
  /**
   * Upcoming schedule dots for the overview tree (loaded after Q lineup fetch)
   */
  dots: AoDot[];
}

export interface TreeLocation {
  locationId: number;
  /** Boise metro region id — same semantics as {@link GroupedAo.regionId}. */
  regionId: number;
  /**
   * The org that owns this location — required for API update/deactivate
   * calls.
   */
  orgId: number;
  displayName: string;
  address: string;
  lat: number|null;
  lng: number|null;
  aos: TreeAo[];
  expanded: boolean;
  /** Edit shared location record (every AO at pin must be editable) */
  permEditLocation: boolean;
  /** Delete/deactivate entire location pin */
  permDeleteLocation: boolean;
}

export interface TreeRegion {
  regionId: number;
  regionName: string;
  locations: TreeLocation[];
  expanded: boolean;
}

/**
 * Boise AO org row not covered by normal event/location merge (no location,
 * etc.).
 */
interface OrphanOrgPlacement {
  readonly org: F3Org;
  readonly locationId: number;
  readonly loc: F3Location|undefined;
  readonly isSyntheticLocation: boolean;
}

@Component({
  selector: 'app-map',
  templateUrl: 'map.page.html',
  styleUrls: ['map.page.scss'],
})
export class MapPage implements OnInit, OnDestroy {
  /** Whether the device is asking for the dark theme. */
  private static readonly darkScheme =
      window.matchMedia('(prefers-color-scheme: dark)');

  /**
   * True only until the first {@link loadData} completes — gates the full-page
   * spinner. Subsequent region changes refresh in the background.
   */
  initialLoading = true;
  /** A region-change refresh is in flight (map stays mounted; pill shown). */
  refreshing = false;
  /** Monotonic counter so stale `loadData` responses are discarded. */
  private loadDataSeq = 0;
  error: string|null = null;
  aos: GroupedAo[] = [];
  selectedAo: GroupedAo|null = null;

  // Day editing state
  editingDay: AoDay|null = null;
  modalOpen = false;
  dayForm: DayForm = this.emptyForm();
  saving = false;
  deleting = false;
  saveError: string|null = null;

  // Region tree (inspection view)
  regionTree: TreeRegion[] = [];
  // Raw data for tree mutations and reload
  private rawEvents: F3Event[] = [];
  private rawOrgs: F3Org[] = [];
  private rawLocations: F3Location[] = [];
  /** Set in {@link mergeAll} for {@link buildRegionTree} orphan rows. */
  private lastOrphanPlacements: OrphanOrgPlacement[] = [];

  // Tree inline edit state
  editingAoId: number|null = null;
  aoEditNameTree = '';
  aoEditNameSaving = false;
  treeActionError: string|null = null;

  // New AO state
  newAoModalOpen = false;
  creatingAo = false;
  createAoError: string|null = null;
  newAoForm: NewAoForm = this.emptyNewAoForm();
  /**
   * Which modal the shared location-form machinery (place search, pin row,
   * Advanced coords, drag-to-place) is currently serving: the edit-location
   * modal or the New AO modal. They never open simultaneously.
   */
  private locationFormContext: 'edit'|'new' = 'edit';

  // AO / location edit modals (detail panel)
  aoMetaModalOpen = false;
  locationEditModalOpen = false;
  /** Modal target when editing from sidebar or region tree */
  locationEditModalLocationId: number|null = null;
  /** Boise region id for permission checks when saving location edits */
  locationEditModalRegionId: number|null = null;
  locationEditTreeOrgId: number|null = null;
  aoEditLocationName = '';
  aoEditName = '';
  aoEditDescription = '';
  /** The region the AO is filed under; changing it moves the AO. */
  aoEditRegionId: number|null = null;
  /** Regions the AO can be moved between: ours, where this man may add AOs. */
  aoEditRegionOptions: ReadonlyArray<{id: number; name: string}> = [];
  aoEditAddressStreet = '';
  aoEditAddressCity = '';
  aoEditAddressZip = '';
  aoSaving = false;
  aoSaveError: string|null = null;
  isDeletingAo = false;

  // ── Location edit: pin coordinates ────────────────────────────────
  /** Pin coords shown/saved by the edit-location modal. */
  locationEditCoords: google.maps.LatLngLiteral|null = null;
  /**
   * Where {@link locationEditCoords} came from — drives both the save
   * behavior and the hint under the pin row:
   * - existing: unchanged from the stored record (address edits re-geocode
   *   on save unless the pin was manually placed)
   * - place: a Places search pick (authoritative for its address)
   * - manual: dragged on the map or typed under Advanced (sticky)
   * - address: explicit "reset from address" re-geocode
   */
  locationEditCoordsSource: 'existing'|'place'|'manual'|'address' = 'existing';
  /** Sticky manual-pin flag loaded from the record's meta. */
  locationEditPinWasManual = false;
  locationEditAdvancedOpen = false;
  /** Advanced lat/lng inputs (strings so partial typing doesn't fight). */
  locationEditLatInput = '';
  locationEditLngInput = '';
  locationEditCoordError: string|null = null;
  locationEditPinResetting = false;

  // ── Location edit: place search ───────────────────────────────────
  placeSearchQuery = '';
  placeSuggestions: PlaceSuggestion[] = [];
  placeSearchLoading = false;
  placeDropdownOpen = false;
  placeHighlightIndex = -1;
  private placeSearchTimer?: number;
  /** Guards against a stale debounce resolving over a newer query. */
  private placeSearchSeq = 0;

  // ── Location edit: drag-to-place pin mode ─────────────────────────
  pinPlacementActive = false;
  pinPlacementLatLng: google.maps.LatLngLiteral|null = null;
  readonly pinPlacementMarkerOptions: google.maps.MarkerOptions = {
    draggable: true,
    zIndex: 10_000,
    cursor: 'grab',
  };
  /**
   * True while the modal is only *hidden* for pin placement — makes the
   * ion-modal didDismiss handler keep the form state instead of clearing it.
   */
  private pinPlacementHidingModal = false;

  /** Full Q lineup for the next 30 days — fetched once, used for tree dots */
  private qLineupData: import('types').QLineUp[] = [];

  /** Upcoming closure dates for the currently selected AO */
  selectedAoClosures: AoUpcomingClosure[] = [];
  /** Whether the very next scheduled date for the selected AO is closed */
  selectedAoNextDateClosed = false;
  /** AO whose marker was last tinted red — reset on deselect */
  private prevClosedAo: GroupedAo|null = null;

  readonly eventTypes = EVENT_TYPES;

  /**
   * Boise-area bundle (display order matches “Home metros” / {@link
   * resetHomeMetrosExplore}).
   */
  readonly metroRegions: ReadonlyArray<{id: number; name: string}> = [
    {id: BOISE_REGION_IDS.canyon, name: 'Canyon'},
    {id: BOISE_REGION_IDS.cityOfTrees, name: 'City of Trees'},
    {id: BOISE_REGION_IDS.highDesert, name: 'High Desert'},
    {id: BOISE_REGION_IDS.settlers, name: 'Settlers'},
  ];

  /**
   * Regions shown as chips; the map loads **only** these ids. Initialized in
   * {@link ngOnInit} from the `regions` query param or default home metros.
   * Empty ⇒ no regions selected (empty map + empty-state UI), not an implicit
   * Boise bundle.
   */
  exploredNationRegions: Array<{id: number; name: string}> = [];

  /**
   * Drives API filters + tree sections — mirrors {@link exploredNationRegions}
   * (empty after “Clear regions” ⇒ no data loaded).
   */
  activeRegionsBundle: ReadonlyArray<{id: number; name: string}> = [];

  // ── Nationwide region search (sidebar) ────────────────────────────

  regionSearchQuery = '';
  regionSearchResults: F3Org[] = [];
  regionSearchLoading = false;
  private regionSearchTimer?: number;

  /**
   * Hits from {@link regionSearchResults} minus regions already on the chips
   * row.
   */
  get regionSearchResultsFiltered(): F3Org[] {
    if (!this.exploredNationRegions.length) {
      return this.regionSearchResults;
    }
    const selected = new Set(this.exploredNationRegions.map(r => r.id));
    return this.regionSearchResults.filter(o => !selected.has(o.id));
  }

  /**
   * “Home metros” only when chips are not exactly the four {@link metroRegions}
   * (same ids; order ignored).
   */
  get showHomeMetrosButton(): boolean {
    const home = this.metroRegions;
    const cur = this.exploredNationRegions;
    if (cur.length !== home.length) return true;
    const homeIds = new Set(home.map(r => r.id));
    const curIds = new Set(cur.map(r => r.id));
    if (curIds.size !== homeIds.size) return true;
    for (const id of homeIds) {
      if (!curIds.has(id)) return true;
    }
    return false;
  }

  /** Mobile bottom-sheet state — ignored on desktop via CSS only. */
  mobileSidebarExpanded = true;

  // ── Narrowing the list (and the pins) ─────────────────────────────

  /** Typed into the AO search; narrows the list, not the regions loaded. */
  aoQuery = '';
  /** Only this region's AOs are listed and pinned; null shows them all. */
  regionFilter: number|null = null;
  /** The loaded regions that have something to list, for the filter. */
  regionTabs: Array<{id: number; name: string; count: number}> = [];
  /** Whether the "regions on the map" editor is open in the list. */
  regionsEditorOpen = false;

  /** Whether the browser can say where the viewer is. */
  readonly canLocate = 'geolocation' in navigator;
  /** Waiting on the browser for the viewer's position. */
  locating = false;

  readonly skeletonRows = Array.from({length: 7});

  /** The AOs whose pins are on the map: all of them, or one region's. */
  get markerAos(): GroupedAo[] {
    if (this.regionFilter === null) return this.aos;
    const shown =
        this.aos.filter(ao => this.regionIdForFilter(ao) === this.regionFilter);
    // a picked AO keeps its pin whatever the filter says
    const sel = this.selectedAo;
    return sel && !shown.includes(sel) ? [...shown, sel] : shown;
  }

  /** Current user's effective permissions — updated reactively. */
  permissions: MapPermissions|null = null;
  private permSub?: Subscription;

  /**
   * Detail panel — synced when selection or permissions change (no template
   * helpers).
   */
  detailEditAoTitle = false;
  detailDeleteAo = false;
  detailEditLocation = false;
  detailEditSchedule = false;
  detailShowOverflowMenu = false;

  /** Regions listed in New AO modal — filtered from {@link permissions}. */
  newAoRegionOptions: ReadonlyArray<{id: number; name: string}> = [];

  mapCenter: google.maps.LatLngLiteral = {lat: 43.615, lng: -116.35};
  /**
   * Omit zoom — `fitBounds` sets viewport; avoids fighting programmatic
   * fitting.
   */
  readonly mapOptions: google.maps.MapOptions = {
    mapTypeId: 'roadmap',
    // the page draws its own zoom and locate buttons, to match the app
    disableDefaultUI: true,
    clickableIcons: false,
    styles: MapPage.darkScheme.matches ? DARK_MAP_STYLE : null,
    backgroundColor: MapPage.darkScheme.matches ? '#1b212b' : undefined,
    // The map owns every touch on it: one finger pans and a pinch zooms the
    // map, instead of the "use two fingers" mode that fights the page.
    gestureHandling: 'greedy',
  };

  @ViewChild('mapRef') private readonly mapComponent?: GoogleMap;

  /** Coalesce rapid pin updates */
  private fitBoundsTimer?: number;
  /** Invalidates running eased camera animations when a new target is chosen */
  private cameraAnimationSeq = 0;

  constructor(
      private readonly f3Api: F3ApiService,
      private readonly alertController: AlertController,
      private readonly toastController: ToastController,
      private readonly popoverController: PopoverController,
      private readonly userPermissions: UserPermissionsService,
      private readonly qService: QService,
      private readonly workoutService: WorkoutService,
      private readonly utilService: UtilService,
      private readonly placeSearch: PlaceSearchService,
      private readonly route: ActivatedRoute,
      private readonly router: Router,
  ) {}

  async ngOnInit() {
    this.loadAoPageKeys();
    this.hydrateExploredRegionsFromRoute();
    await this.enrichExploredRegionNamesFromNationApi();
    this.permSub = this.userPermissions.mapPermissions$.subscribe(p => {
      this.permissions = p;
      this.syncPermissionDerivedViews();
    });
    this.syncActiveRegionsBundle();
    MapPage.darkScheme.addEventListener('change', this.onSchemeChange);
    await this.loadData();
  }

  ngOnDestroy(): void {
    this.permSub?.unsubscribe();
    window.clearTimeout(this.regionSearchTimer);
    MapPage.darkScheme.removeEventListener('change', this.onSchemeChange);
  }

  /** The map follows the device between light and dark. */
  private readonly onSchemeChange = (event: MediaQueryListEvent) => {
    this.mapComponent?.googleMap?.setOptions(
        {styles: event.matches ? DARK_MAP_STYLE : null});
  };

  // ── List filter + map controls ────────────────────────────────────

  /** Lists and pins one region, or all of them, and frames what's left. */
  setRegionFilter(regionId: number|null): void {
    if (this.regionFilter === regionId) return;
    this.regionFilter = regionId;
    this.scheduleFitMapToPins();
  }

  /**
   * The tree region an AO is listed under. The tree files an AO by its
   * location, so the pin follows the same rule.
   */
  private regionIdForFilter(ao: GroupedAo): number {
    for (const region of this.regionTree) {
      if (region.locations.some(loc => loc.locationId === ao.locationId)) {
        return region.regionId;
      }
    }
    return ao.regionId;
  }

  private refreshRegionTabs(): void {
    this.regionTabs = this.regionTree.filter(r => r.locations.length > 0)
                          .map(r => ({
                                 id: r.regionId,
                                 name: r.regionName,
                                 count: r.locations.length,
                               }));
    if (this.regionFilter !== null &&
        !this.regionTabs.some(tab => tab.id === this.regionFilter)) {
      this.regionFilter = null;
    }
  }

  zoomBy(step: number): void {
    const gmap = this.mapComponent?.googleMap;
    const zoom = gmap?.getZoom();
    if (!gmap || zoom === undefined) return;
    this.cameraAnimationSeq++;
    gmap.setZoom(zoom + step);
  }

  /** Back to the frame that holds every pin on show. */
  showEveryPin(): void {
    window.clearTimeout(this.fitBoundsTimer);
    this.fitBoundsTimer = undefined;
    this.fitMapToPins();
  }

  goToMyLocation(): void {
    if (!this.canLocate || this.locating) return;
    this.locating = true;
    navigator.geolocation.getCurrentPosition(
        position => {
          this.locating = false;
          this.animateCameraToPoint(
              position.coords.latitude, position.coords.longitude);
        },
        async () => {
          this.locating = false;
          const toast = await this.toastController.create({
            message: 'Couldn\'t get your location. Check the browser\'s permission.',
            duration: 3000,
            position: 'bottom',
          });
          await toast.present();
        },
        {timeout: 10000, maximumAge: 60000});
  }

  private syncActiveRegionsBundle(): void {
    this.activeRegionsBundle = [...this.exploredNationRegions];
  }

  /** The region picked in the Edit AO dialog, by name. */
  get aoEditRegionName(): string {
    return this.aoEditRegionId === null ? '' :
                                          this.nameForRegionId(this.aoEditRegionId);
  }

  private nameForRegionId(id: number): string {
    return this.metroRegions.find(r => r.id === id)?.name ?? `Region ${id}`;
  }

  private parseRegionIdsQuery(raw: string|null): number[] {
    if (raw == null || !String(raw).trim()) return [];
    const ids: number[] = [];
    const seen = new Set<number>();
    for (const part of String(raw).split(/[,\s]+/)) {
      const n = parseInt(part.trim(), 10);
      if (!isNaN(n) && !seen.has(n)) {
        seen.add(n);
        ids.push(n);
      }
    }
    return ids;
  }

  /**
   * Apply `regions` query param before first load, else default metro chips.
   */
  private hydrateExploredRegionsFromRoute(): void {
    const map = this.route.snapshot.queryParamMap;
    if (map.has(REGIONS_QUERY_PARAM)) {
      const raw = map.get(REGIONS_QUERY_PARAM);
      if (raw == null || raw.trim() === '') {
        this.exploredNationRegions = [];
        return;
      }
      const ids = this.parseRegionIdsQuery(raw);
      this.exploredNationRegions = ids.length ?
          ids.map(id => ({id, name: this.nameForRegionId(id)})) :
          [];
      return;
    }
    this.exploredNationRegions =
        this.metroRegions.map(r => ({id: r.id, name: r.name}));
  }

  /**
   * Fills chip labels for ids hydrated from the URL (`Region 123` placeholders)
   * using Nation API location rows (and events as fallback).
   */
  private async enrichExploredRegionNamesFromNationApi(): Promise<void> {
    if (!this.exploredNationRegions.length) return;
    if (!this.exploredNationRegions.some(r => r.name === `Region ${r.id}`)) {
      return;
    }
    const idOrder = this.exploredNationRegions.map(r => r.id);
    const nameById = new Map<number, string>();
    for (const r of this.metroRegions) {
      nameById.set(r.id, r.name);
    }
    const uniqueIds = [...new Set(idOrder)];

    try {
      const {locations} = await this.f3Api.listLocations({
        regionIds: uniqueIds as NationRegionId[],
        pageSize: 500,
      });
      for (const loc of locations) {
        const n = loc.regionName?.trim();
        if (n && !nameById.has(loc.regionId)) {
          nameById.set(loc.regionId, n);
        }
      }
    } catch {
      // Chips keep placeholders; map data still loads.
    }

    const missing = uniqueIds.filter(id => !nameById.has(id));
    if (missing.length) {
      try {
        const {events} = await this.f3Api.listEvents({
          regionIds: missing as NationRegionId[],
          pageSize: 200,
        });
        for (const ev of events) {
          for (const reg of ev.regions ?? []) {
            const n = reg.regionName?.trim();
            if (n && !nameById.has(reg.regionId)) {
              nameById.set(reg.regionId, n);
            }
          }
        }
      } catch {
        // ignore
      }
    }

    this.exploredNationRegions =
        idOrder.map(id => ({
                      id,
                      name: nameById.get(id) ?? `Region ${id}`,
                    }));
  }

  /** Keep the address bar shareable whenever chips change (clear vs list). */
  private syncExploredRegionsToUrl(): void {
    const value = !this.exploredNationRegions.length ?
        '' :
        this.exploredNationRegions.map(r => r.id).join(',');
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {[REGIONS_QUERY_PARAM]: value},
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  private activeRegionIdSet(): Set<number> {
    return new Set(this.activeRegionsBundle.map(r => r.id));
  }

  private defaultPayloadRegionId(): number {
    return this.activeRegionsBundle[0]?.id ?? BOISE_REGION_IDS.cityOfTrees;
  }

  onRegionSearchInput(value: string): void {
    this.regionSearchQuery = value;
    window.clearTimeout(this.regionSearchTimer);
    const q = value.trim();
    if (q.length < 2) {
      this.regionSearchResults = [];
      return;
    }
    this.regionSearchTimer = window.setTimeout(() => {
      void this.runNationRegionSearch(q);
    }, 320);
  }

  private async runNationRegionSearch(q: string): Promise<void> {
    this.regionSearchLoading = true;
    try {
      const {orgs} = await this.f3Api.listOrgs({
        orgTypes: ['region'],
        searchTerm: q,
        pageSize: 40,
        statuses: 'active',
      });
      this.regionSearchResults = orgs;
    } catch {
      this.regionSearchResults = [];
    } finally {
      this.regionSearchLoading = false;
    }
  }

  /** Add a Nation region from manual search (replaces default home bundle). */
  async exploreNationRegion(org: F3Org): Promise<void> {
    const id = org.id;
    const name = org.name?.trim() || `Region ${id}`;
    const already = this.exploredNationRegions.some(r => r.id === id);
    if (!already) {
      this.exploredNationRegions = [...this.exploredNationRegions, {id, name}];
      this.syncActiveRegionsBundle();
      this.selectedAo = null;
      this.closeDetailEditModals();
      this.closeModal();
      this.refreshNewAoRegionOptions();
      this.syncExploredRegionsToUrl();
      await this.loadData();
    }
    this.regionSearchResults = [];
    const q = this.regionSearchQuery.trim();
    if (q.length >= 2) {
      void this.runNationRegionSearch(q);
    }
  }

  /** Remove one appended region; reload if the list changed. */
  async removeExploredNationRegion(regionId: number): Promise<void> {
    const next = this.exploredNationRegions.filter(r => r.id !== regionId);
    if (next.length === this.exploredNationRegions.length) return;
    this.exploredNationRegions = next;
    this.syncActiveRegionsBundle();
    this.selectedAo = null;
    this.closeDetailEditModals();
    this.closeModal();
    this.refreshNewAoRegionOptions();
    this.syncExploredRegionsToUrl();
    await this.loadData();
  }

  /**
   * Replace the chip list with the four Boise home metros (same IDs/names as
   * {@link metroRegions}) and reload — not an implicit empty default.
   */
  async resetHomeMetrosExplore(): Promise<void> {
    this.exploredNationRegions =
        this.metroRegions.map(r => ({id: r.id, name: r.name}));
    this.clearRegionSearchUi();
    this.syncActiveRegionsBundle();
    this.selectedAo = null;
    this.closeDetailEditModals();
    this.closeModal();
    this.refreshNewAoRegionOptions();
    this.syncExploredRegionsToUrl();
    await this.loadData();
  }

  /** Drop all chips — empty map until the user selects regions again. */
  async clearAllRegionsExplore(): Promise<void> {
    if (!this.exploredNationRegions.length) return;
    this.exploredNationRegions = [];
    this.clearRegionSearchUi();
    this.syncActiveRegionsBundle();
    this.selectedAo = null;
    this.closeDetailEditModals();
    this.closeModal();
    this.refreshNewAoRegionOptions();
    this.syncExploredRegionsToUrl();
    await this.loadData();
  }

  private clearRegionSearchUi(): void {
    window.clearTimeout(this.regionSearchTimer);
    this.regionSearchQuery = '';
    this.regionSearchResults = [];
  }

  // ── Permission-derived view fields (synced; avoid getters/functions in
  // templates)

  /**
   * Exploring non-Boise regions is view-only; edits apply only to the four
   * {@link metroRegions} IDs.
   */
  private mapEditsAllowedInRegion(regionId: number): boolean {
    return this.metroRegions.some(r => r.id === regionId);
  }

  /** Shared location row — requires edit rights on every AO org at this pin. */
  private canEditSharedLocationRecord(regionId: number, locationId: number):
      boolean {
    if (!this.mapEditsAllowedInRegion(regionId)) return false;
    const p = this.permissions;
    if (!p) return false;
    const orgIds = this.orgIdsAtLocation(locationId);
    if (orgIds.length === 0) {
      return p.canDeleteAo({regionId});
    }
    return orgIds.every(oid => p.canEditAo({
      regionId,
      orgId: oid,
      parentAoId: oid,
    }));
  }

  /** AO org ids sharing this physical location (pin). */
  private orgIdsAtLocation(locationId: number): number[] {
    const ids = new Set<number>();
    for (const o of this.rawOrgs) {
      if (o.defaultLocationId === locationId) ids.add(o.id);
    }
    for (const e of this.rawEvents) {
      if (e.locationId !== locationId) continue;
      const pid = e.parents?.[0]?.parentId;
      if (pid) ids.add(pid);
    }
    return [...ids];
  }

  private patchRegionTreePermissions(): void {
    const p = this.permissions;
    for (const region of this.regionTree) {
      for (const loc of region.locations) {
        if (!p) {
          loc.permEditLocation = false;
          loc.permDeleteLocation = false;
          for (const ao of loc.aos) {
            ao.permRenameAo = false;
            ao.permDeleteAo = false;
          }
          continue;
        }
        loc.permEditLocation = loc.locationId > 0 &&
            this.canEditSharedLocationRecord(loc.regionId, loc.locationId);
        loc.permDeleteLocation = loc.locationId > 0 &&
            this.mapEditsAllowedInRegion(loc.regionId) &&
            p.canDeleteAo({regionId: loc.regionId});
        for (const ao of loc.aos) {
          ao.permRenameAo =
              this.mapEditsAllowedInRegion(loc.regionId) && p.canEditAo({
                regionId: loc.regionId,
                orgId: ao.orgId,
                parentAoId: ao.orgId,
              });
          ao.permDeleteAo = this.mapEditsAllowedInRegion(loc.regionId) &&
              p.canDeleteAo({regionId: loc.regionId});
        }
      }
    }
  }

  private refreshDetailSelectionVm(): void {
    const ao = this.selectedAo;
    const p = this.permissions;
    if (!ao || !p) {
      this.detailEditAoTitle = false;
      this.detailDeleteAo = false;
      this.detailEditLocation = false;
      this.detailEditSchedule = false;
      this.detailShowOverflowMenu = false;
      return;
    }
    this.detailEditAoTitle =
        this.mapEditsAllowedInRegion(ao.regionId) && p.canEditAo({
          regionId: ao.regionId,
          orgId: ao.orgId,
          parentAoId: ao.parentAoId,
        });
    this.detailDeleteAo = this.mapEditsAllowedInRegion(ao.regionId) &&
        p.canDeleteAo({regionId: ao.regionId});
    const locOk = ao.locationId > 0;
    this.detailEditLocation =
        locOk && this.canEditSharedLocationRecord(ao.regionId, ao.locationId);
    this.detailEditSchedule =
        locOk && this.mapEditsAllowedInRegion(ao.regionId) && p.canEditDay({
          regionId: ao.regionId,
          orgId: ao.orgId,
          parentAoId: ao.parentAoId,
        });
    this.detailShowOverflowMenu = this.detailEditAoTitle ||
        this.detailEditLocation || this.detailDeleteAo;
  }

  private syncPermissionDerivedViews(): void {
    this.patchRegionTreePermissions();
    this.refreshDetailSelectionVm();
    this.refreshNewAoRegionOptions();
  }

  /** Builds the region dropdown options from {@link permissions}. */
  private refreshNewAoRegionOptions(): void {
    const p = this.permissions;
    if (!p?.canCreate || !p.creatableRegionIds.length) {
      this.newAoRegionOptions = [];
      return;
    }
    const allowed = new Set(p.creatableRegionIds);
    this.newAoRegionOptions = this.activeRegionsBundle.filter(
        r => allowed.has(r.id) && this.mapEditsAllowedInRegion(r.id),
    );
  }

  // ── Legacy bridge removed — templates bind detail* and Tree*.perm* fields
  // only.

  /**
   * Full fetch — runs on startup and on region-bundle changes. Map stays
   * mounted across reloads (only the first call shows the full-page spinner);
   * concurrent calls are protected by {@link loadDataSeq} so a slow first
   * response can't overwrite a fast follow-up.
   */
  private async loadData() {
    const seq = ++this.loadDataSeq;
    this.refreshing = true;
    this.error = null;
    try {
      if (!this.activeRegionsBundle.length) {
        if (seq !== this.loadDataSeq) return;
        this.rawEvents = [];
        this.rawOrgs = [];
        this.rawLocations = [];
        this.rebuildDerivedFromRaw(false);
        this.refreshing = false;
        this.initialLoading = false;
        void this.fetchQLineupForTree();
        return;
      }

      const regionIds = this.activeRegionsBundle.map(r => r.id);
      const [{events}, {orgs}, regionalLocs, mineLocs] = await Promise.all([
        this.f3Api.listEvents({regionIds, pageSize: 500}),
        this.f3Api.listOrgs({
          orgTypes: ['ao'],
          parentOrgIds: regionIds,
          pageSize: 500,
        }),
        this.f3Api.listLocations({regionIds, pageSize: 500}),
        // AO locations we created can have regionId = AO org id (not Boise
        // metro IDs) and are omitted from regional list — merge onlyMine coords
        // for pin placement.
        this.f3Api.listLocations({onlyMine: true, pageSize: 500}),
      ]);
      if (seq !== this.loadDataSeq) return;

      const locations =
          this.mergeLocationsById(regionalLocs.locations, mineLocs.locations);

      this.rawEvents = events;
      this.rawOrgs = orgs;
      this.rawLocations = locations;

      this.rebuildDerivedFromRaw(false);
      this.refreshing = false;
      this.initialLoading = false;
      void this.fetchQLineupForTree();
    } catch (e: any) {
      if (seq !== this.loadDataSeq) return;
      this.error = e.message ?? 'Failed to load events';
      this.refreshing = false;
      this.initialLoading = false;
    }
  }

  private captureTreeExpansion():
      {regions: Map<number, boolean>; locations: Map<string, boolean>} {
    const regions = new Map<number, boolean>();
    const locs = new Map<string, boolean>();
    for (const r of this.regionTree) {
      regions.set(r.regionId, r.expanded);
      for (const loc of r.locations) {
        locs.set(`${r.regionId}:${loc.locationId}`, loc.expanded);
      }
    }
    return {regions, locations: locs};
  }

  private restoreTreeExpansion(
      snap: {regions: Map<number, boolean>; locations: Map<string, boolean>},
      tree: TreeRegion[],
      ): void {
    for (const r of tree) {
      const re = snap.regions.get(r.regionId);
      if (re !== undefined) r.expanded = re;
      for (const loc of r.locations) {
        const le = snap.locations.get(`${r.regionId}:${loc.locationId}`);
        if (le !== undefined) loc.expanded = le;
      }
    }
  }

  /** Recompute map pins + region tree from in-memory raw API rows. No HTTP. */
  private rebuildDerivedFromRaw(preserveExpansion: boolean) {
    const snap = preserveExpansion ? this.captureTreeExpansion() : null;
    const sel = this.selectedAo;

    this.aos = this.mergeAll(this.rawEvents, this.rawOrgs, this.rawLocations);
    this.regionTree =
        this.buildRegionTree(this.rawEvents, this.rawOrgs, this.rawLocations);
    if (snap) this.restoreTreeExpansion(snap, this.regionTree);
    this.refreshRegionTabs();

    if (sel) {
      const match = this.findGroupedAoInList(this.aos, sel);
      if (match) {
        this.selectedAo = match;
        this.redrawMarker(match);
      } else {
        this.selectedAo = null;
        this.closeDetailEditModals();
        this.closeModal();
      }
    }

    this.syncPermissionDerivedViews();
    this.scheduleFitMapToPins();
    if (this.qLineupData.length) this.annotateTreeWithDots();
  }

  private findGroupedAoInList(
      list: GroupedAo[],
      snapshot: Pick<GroupedAo, 'locationId'>&
      Partial<Pick<GroupedAo, 'orgId'|'parentAoId'>>,
      ): GroupedAo|undefined {
    const oid = snapshot.orgId ?? snapshot.parentAoId;
    const atLoc = list.filter(a => a.locationId === snapshot.locationId);
    if (!atLoc.length) return undefined;
    if (oid != null && oid > 0) {
      const hit = atLoc.find(a => a.orgId === oid || a.parentAoId === oid);
      if (hit) return hit;
    }
    return atLoc[0];
  }

  // ── Grouping ────────────────────────────────────────────────────

  private groupEvents(events: F3Event[]): GroupedAo[] {
    const byLocation = new Map<number, F3Event[]>();
    for (const event of events) {
      const group = byLocation.get(event.locationId) ?? [];
      group.push(event);
      byLocation.set(event.locationId, group);
    }

    return Array.from(byLocation.entries()).map(([locationId, evts]) => {
      const first = evts[0];
      const dayMap = new Map<number, F3Event>();
      for (const ev of evts) {
        const idx = DAY_INDEX[ev.dayOfWeek.toLowerCase()];
        if (idx !== undefined && !dayMap.has(idx)) dayMap.set(idx, ev);
      }

      const days: AoDay[] = DAYS.map((dayName, i) => ({
                                       dayIndex: i,
                                       dayName,
                                       event: dayMap.get(i) ?? null,
                                     }));

      const allEventTypes = new Set<string>();
      for (const ev of evts) {
        for (const et of (ev.eventTypes ?? []))
          allEventTypes.add(et.eventTypeName);
      }

      const aoName = first.locationName || first.name;
      // Prefer structured address for display; map pins require lat/lng from
      // the Locations API (no client-side geocoding).
      const structuredAddress = [
        first.locationAddress,
        first.locationCity,
        first.locationState,
        first.locationZip,
      ].filter(Boolean).join(', ');
      const address = structuredAddress || first.location || '';

      let parentAoId: number|undefined;
      for (const ev of evts) {
        const p = ev.parents?.[0]?.parentId;
        if (p != null && p > 0) {
          parentAoId = p;
          break;
        }
      }

      const regionPick = this.pickActiveBundleRegion(evts);
      return {
        locationId,
        parentAoId,
        regionId: regionPick.id,
        name: aoName,
        address,
        addressStreet: first.locationAddress || undefined,
        addressCity: first.locationCity || undefined,
        addressZip: first.locationZip || undefined,
        region: regionPick.name,
        description: first.description,
        eventTypes: Array.from(allEventTypes),
        days,
      };
    });
  }

  /**
   * Merges two location arrays; second array overwrites duplicates by id
   * (onlyMine payloads can include rows missing from regional-filter lists).
   */
  private mergeLocationsById(a: F3Location[], b: F3Location[]): F3Location[] {
    const map = new Map<number, F3Location>();
    for (const loc of a) map.set(loc.id, loc);
    for (const loc of b) map.set(loc.id, loc);
    return Array.from(map.values());
  }

  private collectEmptyAoRows(
      orgs: F3Org[],
      locationById: Map<number, F3Location>,
      eventLocationIds: Set<number>,
      ): GroupedAo[] {
    const emptyAos: GroupedAo[] = [];
    const allowed = this.activeRegionIdSet();

    for (const org of orgs) {
      if (!allowed.has(org.parentId)) continue;

      const locId = org.defaultLocationId;
      if (!locId) continue;
      if (eventLocationIds.has(locId)) continue;

      const loc = locationById.get(locId);
      if (!loc) continue;

      const address = [
        loc.addressStreet, loc.addressCity, loc.addressState
      ].filter(Boolean).join(', ');

      const parentRegion =
          this.activeRegionsBundle.find(r => r.id === org.parentId);

      const ao: GroupedAo = {
        locationId: locId,
        orgId: org.id,
        regionId: org.parentId,
        name: org.name,
        address,
        addressStreet: loc.addressStreet || undefined,
        addressCity: loc.addressCity || undefined,
        addressZip: loc.addressZip || undefined,
        region: parentRegion?.name ?? loc.regionName,
        description: org.description ?? '',
        eventTypes: [],
        days: DAYS.map((dayName, i) => ({dayIndex: i, dayName, event: null})),
      };

      if (loc.latitude && loc.longitude) {
        ao.position = {lat: loc.latitude, lng: loc.longitude};
        ao.markerOptions = this.buildMarkerOptions(ao);
      }

      emptyAos.push(ao);
    }

    return emptyAos;
  }

  /**
   * AOs that never appear in {@link groupEvents} or {@link collectEmptyAoRows}
   * (e.g. no `defaultLocationId`, or location row missing from the API).
   */
  private computeOrphanOrgPlacements(
      orgs: F3Org[],
      eventAos: GroupedAo[],
      emptyAos: GroupedAo[],
      locationById: Map<number, F3Location>,
      eventLocationIds: Set<number>,
      ): OrphanOrgPlacement[] {
    const coveredOrgIds = new Set<number>();
    for (const a of [...eventAos, ...emptyAos]) {
      if (a.orgId != null && a.orgId > 0) coveredOrgIds.add(a.orgId);
      if (a.parentAoId != null && a.parentAoId > 0)
        coveredOrgIds.add(a.parentAoId);
    }

    const allowed = this.activeRegionIdSet();
    const out: OrphanOrgPlacement[] = [];

    for (const org of orgs) {
      if (!allowed.has(org.parentId)) continue;
      if (coveredOrgIds.has(org.id)) continue;

      const lid = org.defaultLocationId;
      if (lid != null && lid > 0) {
        if (eventLocationIds.has(lid)) continue;
        out.push({
          org,
          locationId: lid,
          loc: locationById.get(lid),
          isSyntheticLocation: false,
        });
      } else {
        out.push({
          org,
          locationId: -org.id,
          loc: undefined,
          isSyntheticLocation: true,
        });
      }
    }

    return out;
  }

  private groupedAoFromOrphanPlacement(p: OrphanOrgPlacement): GroupedAo {
    const {org, locationId, loc, isSyntheticLocation} = p;
    const parentRegion =
        this.activeRegionsBundle.find(r => r.id === org.parentId);

    let address: string;
    if (isSyntheticLocation) {
      address = '(no location on file — assign a location or delete this AO)';
    } else if (loc) {
      address = [loc.addressStreet, loc.addressCity, loc.addressState]
                    .filter(Boolean)
                    .join(', ');
    } else {
      address = `(location id ${
          locationId} not returned by API — you can still delete the AO)`;
    }

    const ao: GroupedAo = {
      locationId,
      orgId: org.id,
      regionId: org.parentId,
      name: org.name,
      address,
      addressStreet: loc?.addressStreet || undefined,
      addressCity: loc?.addressCity || undefined,
      addressZip: loc?.addressZip || undefined,
      region: parentRegion?.name ?? '',
      description: org.description ?? '',
      eventTypes: [],
      days: DAYS.map((dayName, i) => ({dayIndex: i, dayName, event: null})),
    };

    if (loc?.latitude && loc.longitude) {
      ao.position = {lat: loc.latitude, lng: loc.longitude};
      ao.markerOptions = this.buildMarkerOptions(ao);
    }

    return ao;
  }

  /**
   * Merges event-based AOs with orgs/locations that have no events yet, plus
   * orphan org rows (no location / missing location record) so they stay
   * visible in the sidebar and detail panel.
   */
  private mergeAll(events: F3Event[], orgs: F3Org[], locations: F3Location[]):
      GroupedAo[] {
    const eventAos = this.groupEvents(events);
    const locationById = new Map(locations.map(l => [l.id, l]));
    const eventLocationIds = new Set(eventAos.map(a => a.locationId));
    const emptyAos =
        this.collectEmptyAoRows(orgs, locationById, eventLocationIds);
    this.lastOrphanPlacements = this.computeOrphanOrgPlacements(
        orgs, eventAos, emptyAos, locationById, eventLocationIds);
    const orphanAos = this.lastOrphanPlacements.map(
        p => this.groupedAoFromOrphanPlacement(p));

    for (const ao of eventAos) {
      const loc = locationById.get(ao.locationId);
      if (loc?.latitude != null && loc.longitude != null &&
          loc.latitude !== 0 && loc.longitude !== 0) {
        ao.position = {lat: loc.latitude!, lng: loc.longitude!};
        ao.markerOptions = this.buildMarkerOptions(ao);
      }
    }

    return [...eventAos, ...emptyAos, ...orphanAos];
  }

  /**
   * Prefer a region id from the loaded bundle (event payload may list others
   * first).
   */
  private pickActiveBundleRegion(evts: F3Event[]): {id: number; name: string} {
    const allowed = this.activeRegionIdSet();
    for (const ev of evts) {
      for (const r of ev.regions ?? []) {
        if (allowed.has(r.regionId)) {
          return {id: r.regionId, name: r.regionName};
        }
      }
    }
    const r0 = evts[0].regions?.[0];
    return {id: r0?.regionId ?? 0, name: r0?.regionName ?? ''};
  }

  /**
   * Region id for POST: prefer Boise on the event; fall back to context; last
   * resort default region.
   */
  private regionIdForPayload(
      ev: F3Event|null|undefined, fallback: AoPayloadContext): number {
    const allowed = this.activeRegionIdSet();
    if (ev?.regions?.length) {
      const hit = ev.regions.find(r => allowed.has(r.regionId));
      if (hit) return hit.regionId;
    }
    if (fallback.regionId && allowed.has(fallback.regionId))
      return fallback.regionId;
    return this.defaultPayloadRegionId();
  }

  /**
   * aoId MUST be the AO org id — never `locationId`.
   * Order: event parent → ctx org ids → org whose defaultLocationId is this
   * location.
   */
  private aoIdForPayload(ev: F3Event|null|undefined, ctx: AoPayloadContext):
      number {
    const fromEvent = ev?.parents?.[0]?.parentId;
    if (fromEvent != null && fromEvent > 0) return fromEvent;

    const fromAo = ctx.orgId ?? ctx.parentAoId;
    if (fromAo != null && fromAo > 0) return fromAo;

    const fromOrgAtLocation =
        this.rawOrgs.find(o => o.defaultLocationId === ctx.locationId)?.id;
    if (fromOrgAtLocation != null && fromOrgAtLocation > 0)
      return fromOrgAtLocation;

    throw new Error(
        'Cannot save workout: missing AO org id for this location. Try reopening the AO from the map.',
    );
  }

  /**
   * Prefer `event.locationId` when positive; skip `0` from bad API payloads
   * (use ctx).
   */
  private locationIdForPayload(
      ev: F3Event|null|undefined, ctx: AoPayloadContext): number {
    const fromEv = ev?.locationId;
    const lid = fromEv != null && fromEv > 0 ? fromEv : ctx.locationId;
    if (!lid || lid <= 0) {
      throw new Error('Cannot save workout: missing location id.');
    }
    return lid;
  }

  private eventIdsForMutation(
      ev: F3Event|null|undefined, ctx: AoPayloadContext):
      {aoId: number; regionId: number; locationId: number;} {
    return {
      aoId: this.aoIdForPayload(ev, ctx),
      regionId: this.regionIdForPayload(ev, ctx),
      locationId: this.locationIdForPayload(ev, ctx),
    };
  }

  private payloadContextFromTreeLocation(
      loc: TreeLocation, sampleEv?: F3Event|null): AoPayloadContext {
    const picked = sampleEv ? this.pickActiveBundleRegion([sampleEv]) : null;
    const allowed = this.activeRegionIdSet();
    const regionId = picked?.id && allowed.has(picked.id) ?
        picked.id :
        this.defaultPayloadRegionId();
    return {locationId: loc.locationId, regionId};
  }

  /**
   * Tree AO flow: pin org ids to the `TreeAo` row; region from a sample raw
   * event when present.
   */
  private payloadContextFromTreeAo(
      loc: TreeLocation,
      treeAo: TreeAo,
      sampleEv?: F3Event|null,
      ): AoPayloadContext {
    return {
      ...this.payloadContextFromTreeLocation(loc, sampleEv),
      orgId: treeAo.orgId,
      parentAoId: treeAo.orgId,
    };
  }

  // ── Region tree ──────────────────────────────────────────────────

  private buildRegionTree(
      events: F3Event[], orgs: F3Org[], locations: F3Location[]): TreeRegion[] {
    const activeRegionIds = this.activeRegionIdSet();
    const locationById = new Map(locations.map(l => [l.id, l]));

    // Group events by locationId → Map<orgId, events[]>
    const eventsByLocOrg = new Map<string, F3Event[]>();
    const eventsByLocation = new Map<number, F3Event[]>();
    for (const ev of events) {
      const orgId = ev.parents?.[0]?.parentId ?? 0;
      const key = `${ev.locationId}:${orgId}`;
      const evList = eventsByLocOrg.get(key) ?? [];
      evList.push(ev);
      eventsByLocOrg.set(key, evList);

      const locList = eventsByLocation.get(ev.locationId) ?? [];
      locList.push(ev);
      eventsByLocation.set(ev.locationId, locList);
    }

    // Determine region for each relevant locationId
    const locationToRegion = new Map<number, number>();
    for (const loc of locations) {
      if (activeRegionIds.has(loc.regionId)) {
        locationToRegion.set(loc.id, loc.regionId);
      }
    }
    // Fallback: org's parentId for locations whose regionId is non-standard
    for (const org of orgs) {
      if (!activeRegionIds.has(org.parentId)) continue;
      if (org.defaultLocationId &&
          !locationToRegion.has(org.defaultLocationId)) {
        locationToRegion.set(org.defaultLocationId, org.parentId);
      }
    }
    // Fallback: event's regions array
    for (const [locId, evs] of eventsByLocation) {
      if (!locationToRegion.has(locId)) {
        for (const ev of evs) {
          const r = ev.regions?.find(r => activeRegionIds.has(r.regionId));
          if (r) {
            locationToRegion.set(locId, r.regionId);
            break;
          }
        }
      }
    }

    // Collect all relevant locationIds (from events + org.defaultLocationId)
    const allLocIds = new Set<number>(locationToRegion.keys());
    for (const org of orgs) {
      if (org.defaultLocationId &&
          locationToRegion.has(org.defaultLocationId)) {
        allLocIds.add(org.defaultLocationId);
      }
    }

    // Build region → TreeLocation map
    const regionMap = new Map<number, Map<number, TreeLocation>>(
        this.activeRegionsBundle.map(r => [r.id, new Map()]));

    for (const locId of allLocIds) {
      const regionId = locationToRegion.get(locId);
      if (!regionId) continue;
      const regionLocs = regionMap.get(regionId);
      if (!regionLocs) continue;

      const loc = locationById.get(locId);
      const parts = [
        loc?.addressStreet, loc?.addressCity, loc?.addressState
      ].filter(Boolean);
      const address = parts.join(', ');

      // Build AO map for this location
      const aoMap = new Map<number, TreeAo>();

      // Seed from orgs that default to this location (captures AOs with no
      // events)
      for (const org of orgs) {
        if (org.defaultLocationId === locId) {
          aoMap.set(org.id, {
            orgId: org.id,
            name: org.name,
            events: [],
            permRenameAo: false,
            permDeleteAo: false,
            dots: [],
          });
        }
      }

      // Populate events
      for (const [key, evs] of eventsByLocOrg) {
        const [kLoc, kOrg] = key.split(':').map(Number);
        if (kLoc !== locId) continue;
        const orgId = kOrg;
        const firstName =
            evs[0]?.parents?.[0]?.parentName ?? evs[0]?.name ?? `AO ${orgId}`;
        if (!aoMap.has(orgId)) {
          aoMap.set(orgId, {
            orgId,
            name: firstName,
            events: [],
            permRenameAo: false,
            permDeleteAo: false,
            dots: [],
          });
        }
        const ao = aoMap.get(orgId)!;
        for (const ev of evs) {
          ao.events.push({
            id: ev.id,
            name: ev.name,
            dayOfWeek: ev.dayOfWeek ?? '',
            startTime: ev.startTime ?? '',
            endTime: ev.endTime ?? '',
            eventTypeName: ev.eventTypes?.[0]?.eventTypeName ?? '',
          });
        }
      }

      // Sort events within each AO by day
      for (const ao of aoMap.values()) {
        ao.events.sort(
            (a, b) => (DAY_INDEX[a.dayOfWeek?.toLowerCase()] ?? 7) -
                (DAY_INDEX[b.dayOfWeek?.toLowerCase()] ?? 7));
      }

      regionLocs.set(locId, {
        locationId: locId,
        regionId,
        // Prefer an org that explicitly points to this location; fall back to
        // loc.regionId (which for newly-created AOs is the AO org id).
        orgId: orgs.find(o => o.defaultLocationId === locId)?.id ??
            loc?.regionId ?? locId,
        displayName: loc?.locationName ?? '',
        address,
        lat: loc?.latitude ?? null,
        lng: loc?.longitude ?? null,
        aos: Array.from(aoMap.values())
                 .sort((a, b) => a.name.localeCompare(b.name)),
        expanded: false,
        permEditLocation: false,
        permDeleteLocation: false,
      });
    }

    for (const p of this.lastOrphanPlacements) {
      const {org, locationId, loc, isSyntheticLocation} = p;
      const regionId = org.parentId;
      const regionLocs = regionMap.get(regionId);
      if (!regionLocs) continue;

      const address = loc ?
          [loc.addressStreet, loc.addressCity, loc.addressState]
              .filter(Boolean)
              .join(', ') :
          '';

      const displayName = (loc?.locationName?.trim()) ||
          (isSyntheticLocation ? '(no location)' :
                                 `Location ${locationId} (missing)`);

      const treeAo: TreeAo = {
        orgId: org.id,
        name: org.name,
        events: [],
        permRenameAo: false,
        permDeleteAo: false,
        dots: [],
      };

      const existing = regionLocs.get(locationId);
      if (existing) {
        if (!existing.aos.some(a => a.orgId === org.id)) {
          existing.aos.push(treeAo);
          existing.aos.sort((a, b) => a.name.localeCompare(b.name));
        }
      } else {
        regionLocs.set(locationId, {
          locationId,
          regionId,
          orgId: org.id,
          displayName,
          address,
          lat: loc?.latitude ?? null,
          lng: loc?.longitude ?? null,
          aos: [treeAo],
          expanded: false,
          permEditLocation: false,
          permDeleteLocation: false,
        });
      }
    }

    return this.activeRegionsBundle.map(
        r => ({
          regionId: r.id,
          regionName: r.name,
          locations: Array.from(regionMap.get(r.id)?.values() ?? [])
                         .sort(
                             (a, b) => treeLocationSortKey(a).localeCompare(
                                 treeLocationSortKey(b),
                                 undefined,
                                 {sensitivity: 'base'},
                                 ),
                             ),
          expanded: true,
        }));
  }

  selectTreeAo(ao: TreeAo, loc: TreeLocation) {
    const match = this.aos.find(
        a => (a.orgId === ao.orgId || a.parentAoId === ao.orgId) &&
            a.locationId === loc.locationId);
    if (match) {
      this.selectAo(match);
    } else if (loc.lat !== null && loc.lng !== null) {
      this.animateCameraToPoint(loc.lat, loc.lng);
    }
  }

  /**
   * Expand / focus a tree location row without changing zoom — avoids fighting
   * `fitBounds` zoom pulses.
   */
  panToLocation(loc: TreeLocation) {
    if (loc.lat !== null && loc.lng !== null) {
      this.panMapPreserveZoom(loc.lat, loc.lng);
    }
  }

  /**
   * Smooth pan only; preserves current zoom (for marker taps we skip camera
   * entirely).
   */
  private panMapPreserveZoom(lat: number, lng: number): void {
    const gmap = this.mapComponent?.googleMap;
    if (!gmap) return;
    gmap.panTo({lat, lng});
    google.maps.event.addListenerOnce(
        gmap, 'idle', () => this.syncMapCenterFromNativeMap(gmap));
  }

  // ── Tree: rename AO ──────────────────────────────────────────────

  startEditAoName(ao: TreeAo, loc: TreeLocation, event: Event) {
    event.stopPropagation();
    if (!ao.permRenameAo) return;
    this.editingAoId = ao.orgId;
    this.aoEditNameTree = ao.name;
    this.treeActionError = null;
  }

  cancelEditAoName() {
    this.editingAoId = null;
    this.aoEditNameTree = '';
    this.treeActionError = null;
  }

  async saveAoName(ao: TreeAo, loc: TreeLocation, event: Event) {
    event.stopPropagation();
    if (!ao.permRenameAo) return;
    const name = this.aoEditNameTree.trim();
    if (!name) return;
    this.aoEditNameSaving = true;
    this.treeActionError = null;
    try {
      const rawOrg = this.rawOrgs.find(o => o.id === ao.orgId);
      await this.f3Api.createOrg({
        id: ao.orgId,
        parentId: rawOrg?.parentId ?? this.defaultPayloadRegionId(),
        name,
        description: rawOrg?.description ?? '',
        isActive: true,
        orgType: 'ao',
        website: F3_REGION_WEBSITE_URL,
        twitter: '',
        facebook: '',
        instagram: '',
      });
      this.editingAoId = null;
      const o = this.rawOrgs.find(r => r.id === ao.orgId);
      if (o) o.name = name;
      for (const ev of this.rawEvents) {
        const ps = ev.parents;
        if (ps?.length && ps[0].parentId === ao.orgId) {
          ps[0] = {...ps[0], parentName: name};
        }
      }
      this.rebuildDerivedFromRaw(true);
    } catch (e: any) {
      this.treeActionError = e.message ?? 'Failed to rename AO';
    } finally {
      this.aoEditNameSaving = false;
    }
  }

  async confirmDeleteLocation(loc: TreeLocation, event: Event) {
    event.stopPropagation();
    if (!loc.permDeleteLocation) return;
    const eventsAtLoc =
        this.rawEvents.filter(e => e.locationId === loc.locationId);
    const orgsAtLoc =
        this.rawOrgs.filter(o => o.defaultLocationId === loc.locationId);
    const n = eventsAtLoc.length;
    const a = orgsAtLoc.length;

    const lines: string[] = [];
    if (a > 0) lines.push(`${a} AO org${a !== 1 ? 's' : ''}`);
    if (n > 0) lines.push(`${n} workout event${n !== 1 ? 's' : ''}`);
    const detail = lines.length ?
        `This will also deactivate ${
            lines.join(' and ')} associated with it. ` :
        '';

    const alert = await this.alertController.create({
      header: 'Delete location?',
      message: `${detail}This cannot be undone.`,
      buttons: [
        {text: 'Cancel', role: 'cancel'},
        {
          text: 'Delete',
          role: 'destructive',
          cssClass: 'alert-button-destructive',
          handler: () => {
            this.deleteLocation(loc, eventsAtLoc, orgsAtLoc);
          },
        },
      ],
    });
    await alert.present();
  }

  private async deleteLocation(
      loc: TreeLocation, eventsAtLoc: F3Event[], orgsAtLoc: F3Org[]) {
    if (!loc.permDeleteLocation) return;
    this.treeActionError = null;
    try {
      // 1. Deactivate all events at this location
      for (const ev of eventsAtLoc) {
        const ctx = this.payloadContextFromTreeLocation(loc, ev);
        const ids = this.eventIdsForMutation(ev, ctx);
        await this.f3Api.createOrUpdateEvent({
          id: ev.id,
          ...ids,
          eventTypeIds: ev.eventTypes?.map(t => t.eventTypeId) ?? [1],
          name: ev.name,
          description: ev.description,
          isActive: false,
          isPrivate: ev.isPrivate,
          highlight: false,
          startDate: ev.startDate,
          dayOfWeek: ev.dayOfWeek,
          startTime: ev.startTime,
          endTime: ev.endTime,
        });
      }
      // 2. Deactivate all orgs pointing to this location
      for (const org of orgsAtLoc) {
        await this.f3Api.createOrg({
          id: org.id,
          parentId: org.parentId,
          name: org.name,
          isActive: false,
          orgType: 'ao',
          website: F3_REGION_WEBSITE_URL,
          twitter: '',
          facebook: '',
          instagram: '',
        });
      }
      // 3. Deactivate the location itself
      await this.f3Api.createLocation({
        id: loc.locationId,
        orgId: loc.orgId,
        name: loc.displayName || `Location ${loc.locationId}`,
        isActive: false,
      });

      const lid = loc.locationId;
      this.rawEvents = this.rawEvents.filter(e => e.locationId !== lid);
      this.rawOrgs = this.rawOrgs.filter(o => o.defaultLocationId !== lid);
      this.rawLocations = this.rawLocations.filter(l => l.id !== lid);
      if (this.selectedAo?.locationId === lid) {
        this.selectedAo = null;
        this.closeDetailEditModals();
        this.closeModal();
      }
      this.rebuildDerivedFromRaw(true);

      const toast = await this.toastController.create({
        message: `Location removed.`,
        duration: 3000,
        color: 'dark',
        position: 'bottom',
      });
      await toast.present();
    } catch (e: any) {
      this.treeActionError = e.message ?? 'Failed to delete location';
    }
  }

  // ── Tree: delete AO org ──────────────────────────────────────────

  async confirmDeleteTreeAo(ao: TreeAo, loc: TreeLocation, event: Event) {
    event.stopPropagation();
    if (!ao.permDeleteAo) return;
    const n = ao.events.length;
    const eventLine =
        n > 0 ? ` and its ${n} workout event${n !== 1 ? 's' : ''}` : '';

    const alert = await this.alertController.create({
      header: 'Archive AO?',
      message: `This takes "${ao.name}"${
          eventLine} off the map and the schedule. Past backblasts and ` +
          `attendance are kept.`,
      buttons: [
        {text: 'Cancel', role: 'cancel'},
        {
          text: 'Archive AO',
          role: 'destructive',
          cssClass: 'alert-button-destructive',
          handler: () => {
            this.deleteTreeAo(ao, loc);
          },
        },
      ],
    });
    await alert.present();
  }

  private async deleteTreeAo(ao: TreeAo, loc: TreeLocation) {
    if (!ao.permDeleteAo) return;
    this.treeActionError = null;
    try {
      // 1. Deactivate all events for this AO
      for (const ev of ao.events) {
        const rawEv = this.rawEvents.find(e => e.id === ev.id);
        if (!rawEv) continue;
        const ctx = this.payloadContextFromTreeAo(loc, ao, rawEv);
        const ids = this.eventIdsForMutation(rawEv, ctx);
        await this.f3Api.createOrUpdateEvent({
          id: rawEv.id,
          ...ids,
          eventTypeIds: rawEv.eventTypes?.map(t => t.eventTypeId) ?? [1],
          name: rawEv.name,
          description: rawEv.description,
          isActive: false,
          isPrivate: rawEv.isPrivate,
          highlight: false,
          startDate: rawEv.startDate,
          dayOfWeek: rawEv.dayOfWeek,
          startTime: rawEv.startTime,
          endTime: rawEv.endTime,
        });
      }
      // 2. Deactivate the org
      if (ao.orgId) {
        const rawOrg = this.rawOrgs.find(o => o.id === ao.orgId);
        await this.f3Api.createOrg({
          id: ao.orgId,
          parentId: rawOrg?.parentId ?? loc.orgId,
          name: ao.name,
          isActive: false,
          orgType: 'ao',
          website: F3_REGION_WEBSITE_URL,
          twitter: '',
          facebook: '',
          instagram: '',
        });
      }

      const lid = loc.locationId;
      const orgIdRemoved = ao.orgId;
      this.rawEvents = this.rawEvents.filter(
          e =>
              !(e.locationId === lid &&
                (e.parents?.[0]?.parentId ?? 0) === orgIdRemoved),
      );
      this.rawOrgs = this.rawOrgs.filter(o => o.id !== orgIdRemoved);

      if (this.selectedAo) {
        const sid = this.selectedAo.orgId ?? this.selectedAo.parentAoId;
        if (this.selectedAo.locationId === lid && sid === orgIdRemoved) {
          this.selectedAo = null;
          this.closeDetailEditModals();
          this.closeModal();
        }
      }

      this.rebuildDerivedFromRaw(true);

      const toast = await this.toastController.create({
        message: `${ao.name} archived.`,
        duration: 3000,
        color: 'dark',
        position: 'bottom',
      });
      await toast.present();
    } catch (e: any) {
      this.treeActionError = e.message ?? 'Failed to archive AO';
    }
  }

  /**
   * Fit viewport to every pin (as zoomed as possible subject to fitting all
   * markers).
   */
  scheduleFitMapToPins(): void {
    window.clearTimeout(this.fitBoundsTimer);
    this.fitBoundsTimer = window.setTimeout(() => {
      this.fitBoundsTimer = undefined;
      this.fitMapToPins();
    }, 170);
  }

  private fitMapToPins(): void {
    /** Drop any eased `animateCameraToPoint` frames before we fit/refit pins */
    this.cameraAnimationSeq++;

    const gmap = this.mapComponent?.googleMap;
    if (!gmap) return;

    const coords =
        this.markerAos
            .filter(
                (ao): ao is GroupedAo&{position: google.maps.LatLngLiteral} =>
                    !!ao.position,
                )
            .map(ao => ao.position);
    if (coords.length === 0) {
      gmap.setCenter(this.mapCenter);
      gmap.setZoom(MapPage.NO_PINS_FALLBACK_ZOOM);
      return;
    }

    const PAD = 56;

    if (coords.length === 1) {
      this.animateCameraToPoint(coords[0].lat, coords[0].lng);
      return;
    }

    const bounds = new google.maps.LatLngBounds();
    coords.forEach(c => bounds.extend(c));

    gmap.fitBounds(bounds, {top: PAD, bottom: PAD, left: PAD, right: PAD});
    google.maps.event.addListenerOnce(gmap, 'idle', () => {
      const z = gmap.getZoom();
      if (z !== undefined && z > MapPage.MULTI_PIN_MAX_ZOOM) {
        gmap.setZoom(MapPage.MULTI_PIN_MAX_ZOOM);
      }
      this.syncMapCenterFromNativeMap(gmap);
    });
  }

  /**
   * Eased pan + zoom for overview → AO: `fitBounds` + `setZoom` on idle snaps
   * abruptly; Google's pattern is many `moveCamera` frames (see
   * move-camera-ease sample).
   */
  private animateCameraToPoint(lat: number, lng: number): void {
    const gmap = this.mapComponent?.googleMap;
    if (!gmap) return;

    const start = gmap.getCenter();
    const z0 = gmap.getZoom();
    if (!start) return;

    const fromLat = start.lat();
    const fromLng = start.lng();
    const fromZoom = z0 ?? MapPage.SINGLE_AO_ZOOM;
    const endZoom = MapPage.SINGLE_AO_ZOOM;

    const token = ++this.cameraAnimationSeq;
    const duration = MapPage.AO_CAMERA_DURATION_MS;
    const tStart = performance.now();

    const move = (camera: google.maps.CameraOptions) => {
      const gm = gmap as google.maps.Map & {
        moveCamera ? (camera: google.maps.CameraOptions) : void;
      };
      if (typeof gm.moveCamera === 'function') {
        gm.moveCamera(camera);
      } else if (camera.center) {
        const c = camera.center;
        const lit = c instanceof google.maps.LatLng ? c.toJSON() : {
          lat: (c as google.maps.LatLngLiteral).lat,
          lng: (c as google.maps.LatLngLiteral).lng
        };
        gmap.setCenter(lit);
        if (camera.zoom !== undefined) {
          gmap.setZoom(Math.round(camera.zoom));
        }
      }
    };

    const frame = (now: number) => {
      if (token !== this.cameraAnimationSeq) return;
      const u = Math.min(1, (now - tStart) / duration);
      const e = MapPage.easeOutCubic(u);
      const clat = fromLat + (lat - fromLat) * e;
      const clng = fromLng + (lng - fromLng) * e;
      const zoom = fromZoom + (endZoom - fromZoom) * e;
      move({
        center: {lat: clat, lng: clng},
        zoom,
        tilt: 0,
        heading: gmap.getHeading?.() ?? 0,
      });
      if (u < 1) {
        requestAnimationFrame(frame);
      } else {
        if (token !== this.cameraAnimationSeq) return;
        move({
          center: {lat, lng},
          zoom: endZoom,
          tilt: 0,
          heading: gmap.getHeading?.() ?? 0,
        });
        this.syncMapCenterFromNativeMap(gmap);
      }
    };
    requestAnimationFrame(frame);
  }

  /**
   * AO selection from overview — slower than default so zoom-in reads as
   * deliberate (Back still uses native `fitBounds`).
   */
  private static readonly AO_CAMERA_DURATION_MS = 1450;

  private static easeOutCubic(t: number): number {
    return 1 - (1 - t) ** 3;
  }

  private syncMapCenterFromNativeMap(gmap: google.maps.Map): void {
    const c = gmap.getCenter();
    if (c) this.mapCenter = {lat: c.lat(), lng: c.lng()};
  }

  private static readonly SINGLE_AO_ZOOM = 14;
  /** When there are no pins, reset framing to the default metro center. */
  private static readonly NO_PINS_FALLBACK_ZOOM = 10;
  /** Keeps clustered markers visible when overlapping pins inflate zoom */
  private static readonly MULTI_PIN_MAX_ZOOM = 17;

  private buildMarkerOptions(ao: GroupedAo): google.maps.MarkerOptions {
    return buildAoMarkerOptions({
      name: ao.name,
      days: ao.days,
      closedNextDate: ao.closedNextDate,
      selected: ao === this.selectedAo,
    });
  }

  // ── Selection ────────────────────────────────────────────────────

  onMapClick(event: google.maps.MapMouseEvent) {
    // Pin placement mode: clicks reposition the pending pin.
    if (this.pinPlacementActive) {
      const latLng = event.latLng?.toJSON();
      if (latLng) this.pinPlacementLatLng = latLng;
      return;
    }
    if (this.modalOpen || this.newAoModalOpen) return;
    if (!this.permissions?.canCreate) return;
    if (!this.newAoRegionOptions.length) return;
    const latLng = event.latLng?.toJSON();
    if (!latLng) return;
    this.newAoForm = this.emptyNewAoForm();
    const opts = this.newAoRegionOptions;
    if (opts.length >= 1) {
      this.newAoForm.regionId = opts[0].id;
    }
    // Seed the shared location-form machinery with the clicked spot — a
    // deliberate drop, so it's sticky like a dragged pin.
    this.locationFormContext = 'new';
    this.resetPlaceSearchState();
    this.locationEditAdvancedOpen = false;
    this.locationEditPinWasManual = false;
    this.setLocationEditCoords(latLng, 'manual');
    this.createAoError = null;
    this.newAoModalOpen = true;
  }

  closeNewAoModal() {
    if (this.creatingAo) return;
    // Hidden (not closed) while the user drags the pin on the map.
    if (this.pinPlacementHidingModal) {
      this.newAoModalOpen = false;
      return;
    }
    this.newAoModalOpen = false;
    this.createAoError = null;
    this.resetNewAoLocationFormState();
  }

  /** Clears the shared location-form state the New AO modal borrowed. */
  private resetNewAoLocationFormState(): void {
    this.setLocationEditCoords(null, 'existing');
    this.locationEditPinWasManual = false;
    this.locationEditAdvancedOpen = false;
    this.resetPlaceSearchState();
    this.locationFormContext = 'edit';
  }

  async createNewAo() {
    const name = this.newAoForm.name.trim();
    const coords = this.locationEditCoords;
    if (!name || !coords) return;
    const allowed = new Set(this.permissions?.creatableRegionIds ?? []);
    if (!allowed.has(this.newAoForm.regionId)) {
      this.createAoError = 'Choose a region you are allowed to create AOs in.';
      return;
    }
    if (!this.mapEditsAllowedInRegion(this.newAoForm.regionId)) {
      this.createAoError =
          'New AOs from the map are limited to Boise metro regions.';
      return;
    }
    this.creatingAo = true;
    this.createAoError = null;

    // A place pick or address re-geocode is address-derived; a map click,
    // dragged pin, or typed coordinates is a deliberate manual drop that
    // stays sticky across future address edits.
    const pinManual = this.locationEditCoordsSource !== 'place' &&
        this.locationEditCoordsSource !== 'address';

    try {
      // Step 1: create the org (AO node in the hierarchy)
      const {org} = await this.f3Api.createOrg({
        parentId: this.newAoForm.regionId,
        name,
        isActive: true,
        orgType: 'ao',
        website: F3_REGION_WEBSITE_URL,
        twitter: '',
        facebook: '',
        instagram: '',
      });

      // Step 2: create the location tied to that org
      const {location} = await this.f3Api.createLocation({
        orgId: org.id,
        name,
        isActive: true,
        latitude: coords.lat,
        longitude: coords.lng,
        ...(this.newAoForm.addressStreet.trim() ?
                {addressStreet: this.newAoForm.addressStreet.trim()} :
                {}),
        ...(this.newAoForm.addressCity.trim() ?
                {addressCity: this.newAoForm.addressCity.trim()} :
                {}),
        addressState: this.newAoForm.addressState.trim() || 'ID',
        ...(this.newAoForm.addressZip.trim() ?
                {addressZip: this.newAoForm.addressZip.trim()} :
                {}),
        addressCountry: 'US',
        meta: {pinManuallyPlaced: pinManual},
      });

      // Tie org ↔ default location (API returns defaultLocationId: null until
      // patched)
      await this.f3Api.createOrg({
        id: org.id,
        parentId: this.newAoForm.regionId,
        defaultLocationId: location.id,
        name,
        isActive: true,
        orgType: 'ao',
        website: F3_REGION_WEBSITE_URL,
        twitter: '',
        facebook: '',
        instagram: '',
      });

      const region = this.activeRegionsBundle.find(
                         r => r.id === this.newAoForm.regionId) ??
          this.metroRegions.find(r => r.id === this.newAoForm.regionId);

      this.rawOrgs.push({
        id: org.id,
        parentId: this.newAoForm.regionId,
        name,
        orgType: 'ao',
        defaultLocationId: location.id,
        isActive: true,
        description: '',
        website: null,
      });

      const street = this.newAoForm.addressStreet.trim();
      const city = this.newAoForm.addressCity.trim();
      const zip = this.newAoForm.addressZip.trim();
      this.rawLocations.push({
        id: location.id,
        locationName: name,
        regionId: org.id,
        regionName: region?.name ?? '',
        description: '',
        isActive: true,
        latitude: location.latitude ?? null,
        longitude: location.longitude ?? null,
        addressStreet: street,
        addressCity: city,
        addressState: this.newAoForm.addressState.trim() || 'ID',
        addressZip: zip,
        meta: {pinManuallyPlaced: pinManual},
      });

      this.selectedAo = null;
      this.rebuildDerivedFromRaw(false);
      this.selectedAo =
          this.findGroupedAoInList(
              this.aos, {locationId: location.id, orgId: org.id}) ??
          null;

      this.newAoModalOpen = false;
      this.resetNewAoLocationFormState();
    } catch (e: any) {
      this.createAoError = this.apiErrorMessage(e, 'Failed to create AO');
    } finally {
      this.creatingAo = false;
    }
  }

  /**
   * Prefers the API's own error body (validation details) over Angular's
   * generic "Http failure response for … 400 OK" message.
   */
  private apiErrorMessage(e: any, fallback: string): string {
    const body = e?.error;
    const msg = typeof body === 'string' ?
        body :
        body?.message ?? body?.error?.message ??
            (typeof body?.error === 'string' ? body.error : undefined);
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
    return e?.message ?? fallback;
  }

  /**
   * Marker on the map — select detail only (camera stays where the user
   * already panned/zoomed).
   */
  onMarkerClick(ao: GroupedAo) {
    if (this.pinPlacementActive) return;
    this.applyAoSelection(ao);
  }

  /** Region-overview / tree: select AO and fly the camera to it. */
  selectAo(ao: GroupedAo) {
    this.applyAoSelection(ao);
    if (ao.position) {
      this.animateCameraToPoint(ao.position.lat, ao.position.lng);
    }
  }

  /** Redraws an AO's pin, so it gains or loses the picked outline. */
  private redrawMarker(ao: GroupedAo|null): void {
    if (ao?.position) ao.markerOptions = this.buildMarkerOptions(ao);
  }

  private applyAoSelection(ao: GroupedAo): void {
    this.resetPrevClosedAoMarker();
    const previous = this.selectedAo;
    this.selectedAo = ao;
    this.redrawMarker(previous);
    this.redrawMarker(ao);
    this.mobileSidebarExpanded = true;
    this.selectedAoClosures = [];
    this.selectedAoNextDateClosed = false;
    this.closeDetailEditModals();
    this.aoSaveError = null;
    this.closeModal();
    this.refreshDetailSelectionVm();
    void this.loadClosuresForSelectedAo(ao);
  }

  clearSelection() {
    this.resetPrevClosedAoMarker();
    const previous = this.selectedAo;
    this.selectedAo = null;
    this.redrawMarker(previous);
    this.selectedAoClosures = [];
    this.selectedAoNextDateClosed = false;
    this.closeDetailEditModals();
    this.aoSaveError = null;
    this.closeModal();
    this.refreshDetailSelectionVm();
    window.clearTimeout(this.fitBoundsTimer);
    this.fitBoundsTimer = undefined;
    this.fitMapToPins();
  }

  /** Restores the previous closed-AO marker back to its normal style. */
  private resetPrevClosedAoMarker(): void {
    const prev = this.prevClosedAo;
    if (!prev) return;
    prev.closedNextDate = false;
    if (prev.position) {
      prev.markerOptions = this.buildMarkerOptions(prev);
      this.aos = [...this.aos];
    }
    this.prevClosedAo = null;
  }

  /** Max dots to show per AO in the overview tree (keeps rows compact). */
  private static readonly MAX_TREE_DOTS = 10;

  /**
   * Loads Q lineup for the next 30 days and annotates the region tree.
   * Non-critical.
   */
  private async fetchQLineupForTree(): Promise<void> {
    const FORMAT = 'YYYY-MM-DD';
    const today = moment().format(FORMAT);
    const end = moment().add(30, 'days').format(FORMAT);
    try {
      this.qLineupData = await this.qService.getQLineUp(today, end);
      this.annotateTreeWithDots();
    } catch {
      // Non-critical: tree still works without dots
    }
  }

  /** Stamps `.dots` on every TreeAo from the cached lineup. */
  private annotateTreeWithDots(): void {
    for (const region of this.regionTree) {
      for (const loc of region.locations) {
        for (const ao of loc.aos) {
          ao.dots = this.buildDotsForTreeAo(ao);
        }
      }
    }
  }

  /**
   * Builds the ordered dot array for one TreeAo, capped at {@link
   * MAX_TREE_DOTS}.
   */
  private buildDotsForTreeAo(ao: TreeAo): AoDot[] {
    return this.qLineupData
        .filter(q => this.lineupAoKeyMatchesName(q.ao, ao.name))
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, MapPage.MAX_TREE_DOTS)
        .map(q => ({
               date: q.date,
               displayDate: moment(q.date).format('ddd M/D'),
               closed: q.closed,
               text: q.text,
             }));
  }

  /**
   * Single-name variant of {@link lineupAoMatchesGroupedAo} used for tree
   * annotations.
   */
  private lineupAoKeyMatchesName(lineupAoNormalized: string, aoName: string):
      boolean {
    const lineupKey = MapPage.slugCollapseAoKey(lineupAoNormalized);
    if (!lineupKey) return false;
    const mapKey =
        MapPage.slugCollapseAoKey(this.utilService.normalizeName(aoName));
    if (!mapKey) return false;
    return MapPage.aoCollapsedKeysMatch(mapKey, lineupKey);
  }

  /**
   * Min ratio for fuzzy AO match on collapsed alphanumeric keys (see {@link
   * aoCollapsedKeysMatch}).
   */
  private static readonly AO_NAME_MATCH_MIN_SIMILARITY = 0.82;

  /**
   * Collapses an AO label for fuzzy comparison (handles hyphen vs space vs
   * apostrophe drift).
   */
  private static slugCollapseAoKey(raw: string): string {
    return raw.toLowerCase().replace(/['']/g, '').replace(/[^a-z0-9]/g, '');
  }

  /** Normalized Levenshtein similarity in [0, 1]. */
  private static levenshteinSimilarity(a: string, b: string): number {
    if (!a.length && !b.length) return 1;
    const maxLen = Math.max(a.length, b.length);
    return 1 - MapPage.levenshteinDistance(a, b) / maxLen;
  }

  private static levenshteinDistance(a: string, b: string): number {
    const n = a.length;
    const m = b.length;
    if (n === 0) return m;
    if (m === 0) return n;
    const prev = new Array<number>(m + 1);
    const curr = new Array<number>(m + 1);
    for (let j = 0; j <= m; j++) prev[j] = j;
    for (let i = 1; i <= n; i++) {
      curr[0] = i;
      const ai = a.charCodeAt(i - 1);
      for (let j = 1; j <= m; j++) {
        const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
        curr[j] = Math.min(
            curr[j - 1] + 1,
            prev[j] + 1,
            prev[j - 1] + cost,
        );
      }
      for (let j = 0; j <= m; j++) prev[j] = curr[j];
    }
    return prev[m];
  }

  /**
   * Whether two collapsed AO keys refer to the same workout site name.
   * Map/F3Nation strings often diverge from scraper slugs (`camel-back` vs
   * `Camel's Back`).
   */
  private static aoCollapsedKeysMatch(mapKey: string, lineupKey: string):
      boolean {
    if (!mapKey || !lineupKey) return false;
    if (mapKey === lineupKey) return true;

    const short = mapKey.length <= lineupKey.length ? mapKey : lineupKey;
    const long = mapKey.length <= lineupKey.length ? lineupKey : mapKey;
    // Substring only when the shorter token is long enough to avoid e.g. "gem"
    // inside "gem island park".
    if (short.length >= 6 && long.includes(short)) return true;
    if (short.length >= 4 && long.includes(short) &&
        long.length <= short.length + 3) {
      return true;
    }

    const maxLen = Math.max(mapKey.length, lineupKey.length);
    if (maxLen < 4) return false;

    return MapPage.levenshteinSimilarity(mapKey, lineupKey) >=
        MapPage.AO_NAME_MATCH_MIN_SIMILARITY;
  }

  /**
   * Match grouped AO display labels to a lineup row (`q.ao` is already
   * {@link UtilService.normalizeName}'d by {@link QService}).
   */
  private lineupAoMatchesGroupedAo(lineupAoNormalized: string, ao: GroupedAo):
      boolean {
    const lineupKey = MapPage.slugCollapseAoKey(lineupAoNormalized);
    if (!lineupKey) return false;

    const candidates = [
      this.utilService.normalizeName(this.detailPanelAoTitle(ao)),
      this.utilService.normalizeName(ao.name),
    ];
    const keys = [...new Set(
        candidates.map(c => MapPage.slugCollapseAoKey(c)).filter(Boolean))];

    return keys.some(mapKey => MapPage.aoCollapsedKeysMatch(mapKey, lineupKey));
  }

  /**
   * Fetches the Q lineup for the next 30 days, finds closures matching this
   * AO by fuzzy name match, and updates the closure banner + marker color.
   */
  private async loadClosuresForSelectedAo(ao: GroupedAo): Promise<void> {
    const FORMAT = 'YYYY-MM-DD';
    const today = moment().format(FORMAT);
    const end = moment().add(30, 'days').format(FORMAT);

    try {
      const lineups = await this.qService.getQLineUp(today, end);

      // Guard: AO may have changed while the request was in flight
      if (this.selectedAo !== ao) return;

      const closures = lineups
                           .filter(q => {
                             if (!q.closed) return false;
                             return this.lineupAoMatchesGroupedAo(q.ao, ao);
                           })
                           .sort((a, b) => a.date.localeCompare(b.date));

      this.selectedAoClosures =
          closures.map(q => ({
                         date: q.date,
                         displayDate: moment(q.date).format('ddd, M/D'),
                         text: q.text,
                       }));

      // Determine whether the AO's very next scheduled date is closed
      const activeDayIndices =
          ao.days.filter(d => d.event).map(d => d.dayIndex);
      if (activeDayIndices.length > 0 && closures.length > 0) {
        const nextDate = this.getNextScheduledDate(activeDayIndices);
        this.selectedAoNextDateClosed =
            !!nextDate && closures.some(q => q.date === nextDate);
      } else {
        this.selectedAoNextDateClosed = false;
      }

      // Tint the marker red when the next workout is cancelled
      if (this.selectedAoNextDateClosed) {
        ao.closedNextDate = true;
        this.prevClosedAo = ao;
        if (ao.position) {
          ao.markerOptions = this.buildMarkerOptions(ao);
          this.aos = [...this.aos];
        }
      }
    } catch {
      // Closure data is informational — silently swallow fetch errors
    }
  }

  /**
   * Returns the next calendar date (YYYY-MM-DD) that falls on one of the
   * given day-of-week indices (0 = Sunday … 6 = Saturday), looking up to
   * 7 days ahead from today.
   */
  private getNextScheduledDate(dayIndices: number[]): string|null {
    const FORMAT = 'YYYY-MM-DD';
    const today = moment().startOf('day');
    for (let i = 0; i <= 7; i++) {
      const d = today.clone().add(i, 'days');
      if (dayIndices.includes(d.day())) {
        return d.format(FORMAT);
      }
    }
    return null;
  }

  // ── AO detail: modals & display helpers ──────────────────────────

  private closeDetailEditModals(): void {
    this.aoMetaModalOpen = false;
    this.locationEditModalOpen = false;
    this.locationEditModalLocationId = null;
    this.locationEditModalRegionId = null;
    this.locationEditTreeOrgId = null;
    this.aoSaveError = null;
  }

  /**
   * Prefer org roster name when we have an AO org id (event rows can mix
   * workout/location naming).
   */
  /** The app's own names for the AOs that have a page, once loaded. */
  private aoPageKeys: string[]|null = null;
  private aoPageRoutes = new Map<GroupedAo, string>();

  private async loadAoPageKeys() {
    try {
      const workouts = await this.workoutService.getAllData();
      this.aoPageKeys = workouts.map(w => this.workoutService.aoKey(w));
    } catch {
      this.aoPageKeys = [];
    }
    this.aoPageRoutes.clear();
  }

  /** The AO's own page in the app, when one matches its name on the map. */
  aoPageRoute(ao: GroupedAo): string {
    if (!this.aoPageKeys) return '';
    let route = this.aoPageRoutes.get(ao);
    if (route === undefined) {
      route = this.aoPageKeys.find(
                  key => this.lineupAoMatchesGroupedAo(
                      this.utilService.normalizeName(key), ao)) ??
          '';
      this.aoPageRoutes.set(ao, route);
    }
    return route;
  }

  detailPanelAoTitle(ao: GroupedAo): string {
    const oid = ao.orgId ?? ao.parentAoId;
    if (oid) {
      const o = this.rawOrgs.find(x => x.id === oid);
      if (o?.name?.trim()) return o.name.trim();
    }
    return ao.name;
  }

  /**
   * Sidebar "About" text: AO org `/org` description, not
   * `GroupedAo.description` (that field is seeded from the first *event*
   * workout row and can diverge).
   */
  detailPanelAoAbout(ao: GroupedAo): string {
    const oid = ao.orgId ?? ao.parentAoId;
    const org = oid ? this.rawOrgs.find(x => x.id === oid) : undefined;
    return (org?.description ?? ao.description ?? '').trim();
  }

  /** Location name shown above the address lines. */
  detailPanelLocationLabel(ao: GroupedAo): string {
    const loc = this.rawLocations.find(l => l.id === ao.locationId);
    const firstEv = ao.days.map(d => d.event).find((e): e is F3Event => !!e);
    const n = (loc?.locationName ?? firstEv?.locationName ?? '').trim();
    if (n) return n;
    return this.detailPanelAoTitle(ao);
  }

  private populateLocationFormForLocationId(locationId: number): void {
    this.locationFormContext = 'edit';
    const loc = this.rawLocations.find(l => l.id === locationId);
    const eventsHere = this.rawEvents.filter(e => e.locationId === locationId);
    const firstEv = eventsHere[0];
    this.aoEditLocationName =
        (loc?.locationName ?? firstEv?.locationName ?? '').trim();
    this.aoEditAddressStreet =
        loc?.addressStreet ?? firstEv?.locationAddress ?? '';
    this.aoEditAddressCity = loc?.addressCity ?? firstEv?.locationCity ?? '';
    this.aoEditAddressZip = loc?.addressZip ?? firstEv?.locationZip ?? '';

    this.locationEditPinWasManual = loc?.meta?.['pinManuallyPlaced'] === true;
    const hasCoords = loc?.latitude != null && loc.longitude != null &&
        loc.latitude !== 0 && loc.longitude !== 0;
    this.setLocationEditCoords(
        hasCoords ? {lat: loc!.latitude!, lng: loc!.longitude!} : null,
        'existing');
    this.locationEditAdvancedOpen = false;
    this.locationEditCoordError = null;
    this.locationEditPinResetting = false;
    this.resetPlaceSearchState();
  }

  /** Single entry point so the Advanced inputs stay in sync with the pin. */
  private setLocationEditCoords(
      coords: google.maps.LatLngLiteral|null,
      source: 'existing'|'place'|'manual'|'address'): void {
    this.locationEditCoords = coords;
    this.locationEditCoordsSource = source;
    this.locationEditLatInput = coords ? coords.lat.toFixed(6) : '';
    this.locationEditLngInput = coords ? coords.lng.toFixed(6) : '';
    this.locationEditCoordError = null;
  }

  private resetPlaceSearchState(): void {
    window.clearTimeout(this.placeSearchTimer);
    this.placeSearchSeq++;
    this.placeSearchQuery = '';
    this.placeSuggestions = [];
    this.placeSearchLoading = false;
    this.placeDropdownOpen = false;
    this.placeHighlightIndex = -1;
  }

  async openAoDetailMenu(ev: Event): Promise<void> {
    ev.preventDefault();
    ev.stopPropagation();
    const actions: PopoverAction[] = [];
    if (this.detailEditAoTitle) {
      actions.push({
        label: 'Edit AO',
        icon: 'create-outline',
        onClick: () => {
          this.openAoMetaModal();
        },
      });
    }
    if (this.detailEditLocation) {
      actions.push({
        label: 'Edit Location',
        icon: 'location-outline',
        onClick: () => {
          this.openLocationEditModal();
        },
      });
    }
    if (this.detailDeleteAo) {
      actions.push({
        label: 'Archive AO',
        icon: 'archive-outline',
        onClick: () => {
          void this.confirmDeleteAo();
        },
      });
    }
    if (!actions.length) return;
    const popover = await this.popoverController.create({
      component: ActionsPopoverPageComponent,
      componentProps: {actions},
      event: ev,
      translucent: true,
      showBackdrop: true,
    });
    await popover.present();
    const {data} = await popover.onDidDismiss<PopoverAction>();
    if (data?.onClick) data.onClick();
  }

  openAoMetaModal(): void {
    const sel = this.selectedAo;
    if (!sel) return;
    if (!this.detailEditAoTitle) return;
    const oid = sel.orgId ?? sel.parentAoId;
    const org = oid ? this.rawOrgs.find(o => o.id === oid) : undefined;
    this.aoEditName = (org?.name ?? this.detailPanelAoTitle(sel)).trim();
    this.aoEditDescription = this.detailPanelAoAbout(sel);
    this.aoEditRegionId = sel.regionId;
    // its own region is always listed, so the field shows where it is now
    const here = this.metroRegions.find(r => r.id === sel.regionId);
    this.aoEditRegionOptions = [
      ...(here ? [here] : []),
      ...this.newAoRegionOptions.filter(r => r.id !== sel.regionId),
    ].sort((a, b) => a.name.localeCompare(b.name));
    this.aoSaveError = null;
    this.aoMetaModalOpen = true;
  }

  closeAoMetaModal(): void {
    this.aoMetaModalOpen = false;
    this.aoSaveError = null;
  }

  openLocationEditModal(): void {
    const sel = this.selectedAo;
    if (!sel?.locationId) return;
    if (!this.detailEditLocation) return;
    this.locationEditModalLocationId = sel.locationId;
    this.locationEditModalRegionId = sel.regionId;
    this.locationEditTreeOrgId = null;
    this.populateLocationFormForLocationId(sel.locationId);
    this.aoSaveError = null;
    this.locationEditModalOpen = true;
  }

  /** Region tree pencil — same form as AO detail “location name” edit. */
  openLocationEditModalFromTree(loc: TreeLocation, event?: Event): void {
    event?.stopPropagation?.();
    if (!loc.permEditLocation) return;
    this.locationEditModalLocationId = loc.locationId;
    this.locationEditModalRegionId = loc.regionId;
    this.locationEditTreeOrgId = loc.orgId;
    this.populateLocationFormForLocationId(loc.locationId);
    this.aoSaveError = null;
    this.locationEditModalOpen = true;
  }

  closeLocationEditModal(): void {
    // The modal is only hidden while the user drags the pin on the map —
    // keep the form + target so Confirm/Cancel can restore it.
    if (this.pinPlacementHidingModal) {
      this.locationEditModalOpen = false;
      return;
    }
    this.locationEditModalOpen = false;
    this.locationEditModalLocationId = null;
    this.locationEditModalRegionId = null;
    this.locationEditTreeOrgId = null;
    this.aoSaveError = null;
    this.setLocationEditCoords(null, 'existing');
    this.locationEditPinWasManual = false;
    this.locationEditAdvancedOpen = false;
    this.resetPlaceSearchState();
  }

  // ── Edit location: place search ───────────────────────────────────

  get placeSearchAvailable(): boolean {
    return this.placeSearch.available;
  }

  onPlaceSearchInput(query: string): void {
    window.clearTimeout(this.placeSearchTimer);
    const seq = ++this.placeSearchSeq;
    const q = query.trim();
    if (q.length < 3) {
      this.placeSuggestions = [];
      this.placeDropdownOpen = false;
      this.placeSearchLoading = false;
      return;
    }
    this.placeSearchTimer = window.setTimeout(async () => {
      this.placeSearchLoading = true;
      const suggestions =
          await this.placeSearch.getSuggestions(q, this.mapCenter);
      if (seq !== this.placeSearchSeq) return;
      this.placeSearchLoading = false;
      this.placeSuggestions = suggestions;
      this.placeHighlightIndex = suggestions.length ? 0 : -1;
      this.placeDropdownOpen = suggestions.length > 0;
    }, 300);
  }

  onPlaceSearchFocus(): void {
    if (this.placeSuggestions.length) this.placeDropdownOpen = true;
  }

  onPlaceSearchBlur(): void {
    // Delay so a mousedown on a suggestion lands before the list hides.
    window.setTimeout(() => {
      this.placeDropdownOpen = false;
    }, 150);
  }

  onPlaceSearchKeydown(event: KeyboardEvent): void {
    if (!this.placeDropdownOpen || !this.placeSuggestions.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const n = this.placeSuggestions.length;
      this.placeHighlightIndex =
          ((this.placeHighlightIndex + delta) % n + n) % n;
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const pick = this.placeSuggestions[this.placeHighlightIndex];
      if (pick) void this.selectPlaceSuggestion(pick);
    } else if (event.key === 'Escape') {
      this.placeDropdownOpen = false;
    }
  }

  async selectPlaceSuggestion(suggestion: PlaceSuggestion): Promise<void> {
    this.placeDropdownOpen = false;
    this.placeSearchQuery = suggestion.description;
    this.placeSearchLoading = true;
    const details = await this.placeSearch.getDetails(suggestion.placeId);
    this.placeSearchLoading = false;
    if (!details) {
      const err = 'Could not load that place — try another result.';
      if (this.locationFormContext === 'new') this.createAoError = err;
      else this.aoSaveError = err;
      return;
    }
    if (this.locationFormContext === 'new') {
      this.createAoError = null;
      // A POI pick (park, school) seeds the AO name only while it's blank —
      // AOs usually carry their own F3 name.
      if (details.name && !this.newAoForm.name.trim()) {
        this.newAoForm.name = details.name;
      }
      if (details.street) this.newAoForm.addressStreet = details.street;
      if (details.city) this.newAoForm.addressCity = details.city;
      if (details.zip) this.newAoForm.addressZip = details.zip;
    } else {
      this.aoSaveError = null;
      // A POI pick (park, school) carries a display name; keep it as the
      // location name. Plain-address picks leave the current name alone.
      if (details.name) this.aoEditLocationName = details.name;
      if (details.street) this.aoEditAddressStreet = details.street;
      if (details.city) this.aoEditAddressCity = details.city;
      if (details.zip) this.aoEditAddressZip = details.zip;
    }
    this.setLocationEditCoords(
        {lat: details.lat, lng: details.lng}, 'place');
  }

  // ── Edit location: advanced coordinates ───────────────────────────

  toggleLocationEditAdvanced(): void {
    this.locationEditAdvancedOpen = !this.locationEditAdvancedOpen;
  }

  onManualCoordInput(): void {
    const lat = Number(this.locationEditLatInput);
    const lng = Number(this.locationEditLngInput);
    const valid = this.locationEditLatInput.trim() !== '' &&
        this.locationEditLngInput.trim() !== '' && Number.isFinite(lat) &&
        Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    if (!valid) {
      this.locationEditCoordError =
          'Enter a latitude (−90 to 90) and longitude (−180 to 180).';
      return;
    }
    this.locationEditCoords = {lat, lng};
    this.locationEditCoordsSource = 'manual';
    this.locationEditCoordError = null;
  }

  /** Re-derive the pin from the typed address, clearing any manual pin. */
  async resetPinToAddress(): Promise<void> {
    const isNew = this.locationFormContext === 'new';
    const address = [
      (isNew ? this.newAoForm.addressStreet : this.aoEditAddressStreet).trim(),
      (isNew ? this.newAoForm.addressCity : this.aoEditAddressCity).trim(),
      'ID',
      (isNew ? this.newAoForm.addressZip : this.aoEditAddressZip).trim(),
    ].filter(Boolean).join(', ');
    if (!address) {
      this.locationEditCoordError = 'Add a street or city first.';
      return;
    }
    this.locationEditPinResetting = true;
    const coords = await this.placeSearch.geocodeAddress(address);
    this.locationEditPinResetting = false;
    if (!coords) {
      this.locationEditCoordError =
          'Could not find that address on the map — adjust it and retry.';
      return;
    }
    this.setLocationEditCoords(coords, 'address');
    this.locationEditPinWasManual = false;
  }

  /** One-line pin status under the coordinates row. */
  get pinStatusLabel(): string {
    if (!this.locationEditCoords) {
      return 'No pin yet — search a place, drag one on the map, or save to '
          + 'derive it from the address.';
    }
    switch (this.locationEditCoordsSource) {
      case 'place':
        return 'Pin set from your place selection.';
      case 'manual':
        return 'Pin placed manually — address edits won’t move it.';
      case 'address':
        return 'Pin re-derived from the address.';
      default:
        return this.locationEditPinWasManual ?
            'Pin was placed manually — address edits won’t move it.' :
            'Pin follows the address — it re-geocodes if you change it.';
    }
  }

  // ── Edit location: drag-to-place pin mode ─────────────────────────

  startPinPlacement(): void {
    if (this.pinPlacementActive) return;
    this.pinPlacementHidingModal = true;
    if (this.locationFormContext === 'new') this.newAoModalOpen = false;
    else this.locationEditModalOpen = false;
    this.pinPlacementActive = true;
    this.pinPlacementLatLng =
        this.locationEditCoords ? {...this.locationEditCoords} :
                                  {...this.mapCenter};
    // Give the map the full stage on mobile.
    this.mobileSidebarExpanded = false;
    this.animateCameraToPoint(
        this.pinPlacementLatLng.lat, this.pinPlacementLatLng.lng);
  }

  onPinPlacementDragend(event: google.maps.MapMouseEvent): void {
    const latLng = event.latLng?.toJSON();
    if (latLng) this.pinPlacementLatLng = latLng;
  }

  confirmPinPlacement(): void {
    if (this.pinPlacementLatLng) {
      this.setLocationEditCoords({...this.pinPlacementLatLng}, 'manual');
    }
    this.exitPinPlacement();
  }

  cancelPinPlacement(): void {
    this.exitPinPlacement();
  }

  private exitPinPlacement(): void {
    this.pinPlacementActive = false;
    this.pinPlacementLatLng = null;
    this.mobileSidebarExpanded = true;
    if (this.locationFormContext === 'new') this.newAoModalOpen = true;
    else this.locationEditModalOpen = true;
    // Past the reopen, dismissals are real closes again.
    this.pinPlacementHidingModal = false;
  }

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    if (this.pinPlacementActive) this.cancelPinPlacement();
  }

  async saveAoMetaFromModal(): Promise<void> {
    if (!this.selectedAo || !this.detailEditAoTitle) return;
    const ao = this.selectedAo;
    if (!this.mapEditsAllowedInRegion(ao.regionId)) return;
    const orgId = ao.orgId ?? ao.parentAoId;
    if (!orgId) {
      this.aoSaveError = 'No AO org id is linked to this pin.';
      return;
    }
    const name = this.aoEditName.trim();
    if (!name) return;

    this.aoSaving = true;
    this.aoSaveError = null;

    try {
      const regionId = this.aoEditRegionId ?? ao.regionId;
      const moving = regionId !== ao.regionId;
      await this.f3Api.createOrg({
        id: orgId,
        parentId: regionId,
        name,
        description: this.aoEditDescription.trim(),
        isActive: true,
        orgType: 'ao',
        website: F3_REGION_WEBSITE_URL,
        twitter: '',
        facebook: '',
        instagram: '',
      });

      const o = this.rawOrgs.find(r => r.id === orgId);
      if (o) {
        o.name = name;
        o.description = this.aoEditDescription.trim();
      }
      for (const ev of this.rawEvents) {
        const ps = ev.parents;
        if (ps?.length && ps[0].parentId === orgId)
          ps[0] = {...ps[0], parentName: name};
      }

      this.closeAoMetaModal();
      if (moving) {
        // Nation files the AO's locations under the new region as copies
        // with new ids, so what's on screen is stale: read it all again
        this.selectedAo = null;
        await this.loadData();
      } else {
        this.rebuildDerivedFromRaw(true);
      }
    } catch (e: any) {
      this.aoSaveError = this.apiErrorMessage(e, 'Failed to save changes');
    } finally {
      this.aoSaving = false;
    }
  }

  async saveLocationFromModal(): Promise<void> {
    const locationId =
        this.locationEditModalLocationId ?? this.selectedAo?.locationId ?? null;
    const regionId = this.locationEditModalRegionId;
    if (!locationId || locationId <= 0 || regionId === null ||
        !this.canEditSharedLocationRecord(regionId, locationId)) {
      this.closeLocationEditModal();
      return;
    }

    const ao = this.selectedAo;
    const locRecord = this.rawLocations.find(l => l.id === locationId);

    const nameFallback =
        (ao ? this.detailPanelAoTitle(ao) : locRecord?.locationName?.trim()) ||
        '';
    const newLocName = this.aoEditLocationName.trim() ||
        locRecord?.locationName?.trim() || nameFallback ||
        `Location ${locationId}`;

    const street = this.aoEditAddressStreet.trim();
    const city = this.aoEditAddressCity.trim();
    const zip = this.aoEditAddressZip.trim();

    const aoOrgFallback = ao ? (ao.orgId ?? ao.parentAoId) : undefined;
    let locOrgId: number;
    if (locRecord) {
      locOrgId =
          this.rawOrgs.find(o => o.defaultLocationId === locationId)?.id ??
          locRecord.regionId;
    } else {
      locOrgId =
          (this.locationEditTreeOrgId && this.locationEditTreeOrgId > 0) ?
          this.locationEditTreeOrgId :
          (aoOrgFallback && aoOrgFallback > 0 ? aoOrgFallback : locationId);
    }

    const addrDirty = !locRecord ||
        street !== (locRecord.addressStreet ?? '').trim() ||
        city !== (locRecord.addressCity ?? '').trim() ||
        zip !== (locRecord.addressZip ?? '').trim();
    const missingCoords = !locRecord?.latitude || !locRecord?.longitude;
    const coordsDirty = this.locationEditCoordsSource !== 'existing';
    const locDirty = addrDirty || coordsDirty ||
        newLocName !== (locRecord?.locationName ?? '').trim();

    if (!locDirty && !missingCoords) {
      this.closeLocationEditModal();
      return;
    }

    this.aoSaving = true;
    this.aoSaveError = null;

    try {
      // The Nation API stores lat/lng verbatim (no server-side geocoding),
      // and pins render only from those coords. A place pick or manual
      // drag/entry is authoritative; otherwise re-geocode when the address
      // changed or coords are missing — unless the pin was placed manually,
      // which stays sticky across address edits.
      let coords = this.locationEditCoords;
      let pinManual = this.locationEditPinWasManual;
      switch (this.locationEditCoordsSource) {
        case 'manual':
          pinManual = true;
          break;
        case 'place':
        case 'address':
          pinManual = false;
          break;
        default:
          if ((addrDirty || missingCoords) && (street || city) && !pinManual) {
            coords = await this.placeSearch.geocodeAddress(
                         [street, city, 'ID', zip].filter(Boolean).join(', ')) ??
                coords;
          }
      }

      await this.f3Api.createLocation({
        id: locationId,
        orgId: locOrgId,
        name: newLocName || `Location ${locationId}`,
        isActive: true,
        ...(coords ? {latitude: coords.lat, longitude: coords.lng} : {}),
        ...(street ? {addressStreet: street} : {}),
        ...(city ? {addressCity: city} : {}),
        addressState: 'ID',
        ...(zip ? {addressZip: zip} : {}),
        addressCountry: 'US',
        meta: {...(locRecord?.meta ?? {}), pinManuallyPlaced: pinManual},
      });

      const L = this.rawLocations.find(l => l.id === locationId);
      if (L) {
        L.locationName = newLocName || L.locationName;
        if (street) L.addressStreet = street;
        if (city) L.addressCity = city;
        if (zip) L.addressZip = zip;
        if (coords) {
          L.latitude = coords.lat;
          L.longitude = coords.lng;
        }
        L.meta = {...(L.meta ?? {}), pinManuallyPlaced: pinManual};
      }
      for (const ev of this.rawEvents) {
        if (ev.locationId === locationId) {
          if (newLocName) ev.locationName = newLocName;
          if (street) ev.locationAddress = street;
          if (city) ev.locationCity = city;
          if (zip) ev.locationZip = zip;
        }
      }

      this.rebuildDerivedFromRaw(true);
      this.closeLocationEditModal();
    } catch (e: any) {
      this.aoSaveError = this.apiErrorMessage(e, 'Failed to save location');
    } finally {
      this.aoSaving = false;
    }
  }

  async confirmDeleteAo() {
    if (!this.selectedAo || this.isDeletingAo || !this.detailDeleteAo) return;
    const ao = this.selectedAo;
    const activeEvents = ao.days.filter(d => d.event);
    const n = activeEvents.length;
    const eventLine = n > 0 ?
        `${n} workout event${n !== 1 ? 's' : ''} at this location` :
        'no scheduled events';

    const alert = await this.alertController.create({
      header: 'Archive AO?',
      message: `This takes the AO, its location, and ${
          eventLine} off the map and the schedule. ` +
          `Past backblasts and attendance are kept.`,
      buttons: [
        {text: 'Cancel', role: 'cancel'},
        {
          text: 'Archive AO',
          role: 'destructive',
          cssClass: 'alert-button-destructive',
          handler: () => {
            this.deleteAo();
          },
        },
      ],
    });
    await alert.present();
  }

  private async deleteAo() {
    if (!this.selectedAo || this.isDeletingAo || !this.detailDeleteAo) return;
    const ao = this.selectedAo;
    const orgId = ao.orgId ?? ao.parentAoId;
    this.isDeletingAo = true;
    this.aoSaveError = null;

    try {
      // 1. Deactivate all events at this location
      for (const day of ao.days) {
        const ev = day.event;
        if (!ev) continue;
        await this.f3Api.createOrUpdateEvent({
          id: ev.id,
          ...this.eventIdsForMutation(ev, ao),
          eventTypeIds: ev.eventTypes?.map(t => t.eventTypeId) ?? [1],
          name: ev.name,
          description: ev.description,
          isActive: false,
          isPrivate: ev.isPrivate,
          highlight: false,
          startDate: ev.startDate,
          dayOfWeek: ev.dayOfWeek,
          startTime: ev.startTime,
          endTime: ev.endTime,
        });
      }

      // 2. Deactivate the org
      if (orgId) {
        await this.f3Api.createOrg({
          id: orgId,
          parentId: ao.regionId,
          name: ao.name,
          isActive: false,
          orgType: 'ao',
          website: F3_REGION_WEBSITE_URL,
          twitter: '',
          facebook: '',
          instagram: '',
        });
      }

      // 3. Deactivate the location (skip synthetic / missing rows: id ≤ 0)
      if (ao.locationId > 0) {
        await this.f3Api.createLocation({
          id: ao.locationId,
          orgId: orgId ?? ao.locationId,
          name: ao.name,
          isActive: false,
        });
      }

      const lid = ao.locationId!;
      const oid = orgId ?? 0;
      if (lid < 0) {
        if (oid > 0) {
          this.rawOrgs = this.rawOrgs.filter(o => o.id !== oid);
        }
        this.rawEvents =
            this.rawEvents.filter(e => (e.parents?.[0]?.parentId ?? 0) !== oid);
      } else {
        this.rawEvents = this.rawEvents.filter(e => e.locationId !== lid);
        this.rawOrgs = this.rawOrgs.filter(o => o.defaultLocationId !== lid);
        this.rawLocations = this.rawLocations.filter(l => l.id !== lid);
      }
      this.selectedAo = null;
      this.closeDetailEditModals();
      this.closeModal();
      this.rebuildDerivedFromRaw(true);

      const toast = await this.toastController.create({
        message: `${ao.name} has been archived.`,
        duration: 3000,
        color: 'dark',
        position: 'bottom',
      });
      await toast.present();
    } catch (e: any) {
      this.aoSaveError = e.message ?? 'Failed to archive AO';
    } finally {
      this.isDeletingAo = false;
    }
  }

  // ── Day edit ─────────────────────────────────────────────────────

  openDayEdit(day: AoDay) {
    if (!this.detailEditSchedule) return;
    this.editingDay = day;
    this.saveError = null;
    this.modalOpen = true;
    const ao = this.selectedAo;
    if (day.event) {
      const ev = day.event;
      const tid = ev.eventTypes?.[0]?.eventTypeId;
      this.dayForm = {
        enabled: true,
        name: ev.name,
        description: ev.description ?? '',
        startTime: this.apiTimeToInput(ev.startTime),
        endTime: this.apiTimeToInput(ev.endTime),
        eventTypeId: tid != null ? Number(tid) : 1,
      };
    } else {
      this.dayForm = {
        ...this.emptyForm(),
        name: ao ? this.detailPanelAoTitle(ao) : '',
        description: ao ? this.detailPanelAoAbout(ao) : '',
      };
    }
  }

  closeModal() {
    this.modalOpen = false;
    this.editingDay = null;
    this.saveError = null;
  }

  async deleteDay() {
    if (!this.selectedAo || !this.editingDay?.event) return;
    if (!this.mapEditsAllowedInRegion(this.selectedAo.regionId)) return;
    this.deleting = true;
    this.saveError = null;

    const ao = this.selectedAo;
    const day = this.editingDay;
    const ev = day.event!;

    try {
      await this.f3Api.createOrUpdateEvent({
        id: ev.id,
        ...this.eventIdsForMutation(ev, ao),
        eventTypeIds: ev.eventTypes?.map(t => t.eventTypeId) ?? [1],
        name: ev.name,
        description: ev.description,
        isActive: false,
        isPrivate: ev.isPrivate,
        highlight: false,
        startDate: ev.startDate,
        dayOfWeek: ev.dayOfWeek,
        startTime: ev.startTime,
        endTime: ev.endTime,
      });

      this.rawEvents = this.rawEvents.filter(e => e.id !== ev.id);
      this.rebuildDerivedFromRaw(true);
      this.closeModal();
    } catch (e: any) {
      this.saveError = e.message ?? 'Delete failed';
    } finally {
      this.deleting = false;
    }
  }

  async saveDay() {
    if (!this.selectedAo || !this.editingDay) return;
    if (!this.mapEditsAllowedInRegion(this.selectedAo.regionId)) return;
    this.saving = true;
    this.saveError = null;

    const ao = this.selectedAo;
    const day = this.editingDay;

    try {
      const ev = day.event;
      const ids = this.eventIdsForMutation(ev, ao);
      const aoPayloadId = ids.aoId;
      const lid = ids.locationId;
      const body: CreateOrUpdateEventRequest = {
        ...(ev?.id ? {id: ev.id} : {}),
        aoId: ids.aoId,
        regionId: ids.regionId,
        locationId: ids.locationId,
        eventTypeIds: [Number(this.dayForm.eventTypeId)],
        name: this.dayForm.name.trim(),
        description: this.dayForm.description.trim(),
        isActive: true,
        isPrivate: false,
        highlight: false,
        startDate: ev?.startDate ?? new Date().toISOString().slice(0, 10),
        dayOfWeek: day.dayName.toLowerCase(),
        startTime: this.inputTimeToApi(this.dayForm.startTime),
        endTime: this.inputTimeToApi(this.dayForm.endTime),
      };

      const {event: saved} = await this.f3Api.createOrUpdateEvent(body);
      let merged =
          this.mergeEventAfterSave(saved, Number(this.dayForm.eventTypeId));
      merged = this.normalizeEventAfterSave(merged, aoPayloadId, ao.name, lid);
      const idx =
          merged.id ? this.rawEvents.findIndex(e => e.id === merged.id) : -1;
      if (idx >= 0)
        this.rawEvents[idx] = merged;
      else
        this.rawEvents.push(merged);

      this.rebuildDerivedFromRaw(true);
      this.closeModal();
    } catch (e: any) {
      this.saveError = e.message ?? 'Save failed';
    } finally {
      this.saving = false;
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────

  private emptyForm(): DayForm {
    return {
      enabled: false,
      name: '',
      description: '',
      startTime: '05:15',
      endTime: '06:00',
      eventTypeId: 1,
    };
  }

  private emptyNewAoForm(): NewAoForm {
    return {
      name: '',
      regionId: this.activeRegionsBundle?.[0]?.id ??
          this.metroRegions?.[0]?.id ?? BOISE_REGION_IDS.cityOfTrees,
      addressStreet: '',
      addressCity: 'Boise',
      addressState: 'ID',
      addressZip: '',
    };
  }

  /**
   * POST /event often returns an event without `eventTypes`. Fill from the type
   * we just submitted so the next open/edit doesn't default the dropdown to
   * Bootcamp.
   */
  private mergeEventAfterSave(saved: F3Event, submittedTypeId: number):
      F3Event {
    if (saved.eventTypes?.length) return saved;
    const name =
        EVENT_TYPES.find(t => t.id === submittedTypeId)?.name ?? 'Bootcamp';
    return {
      ...saved,
      eventTypes: [{
        eventTypeId: submittedTypeId,
        eventTypeName: name,
        eventCategory: 'first_f',
      }],
    };
  }

  /**
   * API sometimes echoes `parents[0].parentId: 0`; keep local model aligned
   * with the org + location we POSTed so merges / tree never treat the workout
   * as orphan.
   */
  private normalizeEventAfterSave(
      ev: F3Event,
      aoId: number,
      aoDisplayName: string,
      locationId: number,
      ): F3Event {
    let out: F3Event = {...ev};
    if (!out.locationId || out.locationId <= 0) out = {...out, locationId};
    const pid = out.parents?.[0]?.parentId;
    if (pid == null || pid <= 0) {
      out = {
        ...out,
        parents: [{parentId: aoId, parentName: aoDisplayName}],
      };
    }
    return out;
  }

  private apiTimeToInput(time: string): string {
    const p = time.padStart(4, '0');
    return `${p.slice(0, 2)}:${p.slice(2)}`;
  }

  /** Converts `<input type="time">` value → F3 API "HHMM". */
  private inputTimeToApi(time: string): string {
    if (!time) return '0000';
    // Browsers may emit "HH:MM" or "HH:MM:SS" — never use replace(':', '')
    // once.
    const [h = '0', m = '0'] = time.trim().split(':');
    return `${h.padStart(2, '0')}${m.padStart(2, '0')}`;
  }
}
