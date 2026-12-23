import {Injectable} from '@angular/core';
import {AngularFirestore} from '@angular/fire/compat/firestore';
import {BackblastService} from 'src/app/services/backblast.service';
import {PaxService} from 'src/app/services/pax.service';
import {UtilService} from 'src/app/services/util.service';
import {WorkoutService} from 'src/app/services/workout.service';
import {BBType, WorkoutDates} from 'types';

import {BreakdownData} from './breakdown-data';
import {buildBreakdown, DailyWeather} from './build-breakdown';
import {VALLEY} from './sun';

/** How long the weather gets before the Breakdown goes on without it. */
const WEATHER_TIMEOUT_MS = 6000;

/** How long the saved copy gets before we go to Open-Meteo ourselves. */
const SAVED_WEATHER_TIMEOUT_MS = 2500;

/** The day's shared copy of a year's weather: `breakdownWeather/{year}`. */
interface SavedWeather extends DailyWeather {
  /** The Boise date it was fetched on. Good for that day only. */
  day: string;
  /**
   * Fetched after the morning's beatdowns were over, so the day's own low
   * is in. A copy from earlier in the day is fetched again once they are.
   */
  settled?: boolean;
  /** Which make of the numbers this is. Older makes are fetched again. */
  v?: number;
}

/** 2: lows from the National Blend of Models, not the reanalysis archive. */
const WEATHER_VERSION = 2;

/** The hour in Boise by which the morning's beatdowns are over. */
const BEATDOWNS_OVER_HOUR = 7;

/**
 * Gathers what a man's Beatdown Breakdown is worked out from: the
 * backblasts, the roster and its family tree, when each AO meets, and the
 * year's weather.
 */
@Injectable({providedIn: 'root'})
export class BreakdownDataService {
  /** One fetch of a year's weather, shared by everyone who asks. */
  private readonly weather = new Map<number, Promise<DailyWeather|null>>();

  constructor(
      private readonly backblasts: BackblastService,
      private readonly paxService: PaxService,
      private readonly workouts: WorkoutService,
      private readonly util: UtilService,
      private readonly firestore: AngularFirestore,
  ) {}

  /**
   * @param paxName Whose, as the backblasts or the roster spell him
   * @throws When the stats server can't be reached and there's no saved copy
   */
  async load(paxName: string, year: number): Promise<BreakdownData> {
    const today = localDate(new Date());
    const [all, roster, workouts, weather] = await Promise.all([
      this.backblasts.getAllData(BBType.BACKBLAST),
      this.paxService.getAllData(),
      this.workouts.getAllData().catch(() => []),
      this.loadWeather(year, today),
      // only for the maps it leaves on the service
      this.paxService.loadPaxTree().catch(() => undefined),
    ]);

    const schedules = new Map<string, WorkoutDates>();
    for (const workout of workouts) {
      schedules.set(this.workouts.aoKey(workout), workout.workout_dates ?? {});
    }

    return buildBreakdown({
      year,
      today,
      paxName,
      backblasts: all,
      roster,
      parents: this.paxService.parentMap,
      children: this.paxService.childrenMap,
      schedules,
      weather,
      displayName: name => this.util.normalizeName(name),
    });
  }

  /**
   * Boise's low, rain and snow for each day of the year so far. The first
   * man in on a given day fetches it from Open-Meteo's free archive and
   * saves it to Firestore; everyone after him that day reads the saved
   * copy. Nothing about the man is sent to Open-Meteo: only the valley's
   * coordinates and the dates. Resolves null when it can't be had, and the
   * Breakdown simply leaves the weather out.
   */
  private loadWeather(year: number, today: string): Promise<DailyWeather|null> {
    let pending = this.weather.get(year);
    if (!pending) {
      pending = this.savedOrFetched(year, today);
      this.weather.set(year, pending);
      // a miss shouldn't stick: the next man to open his gets another try
      void pending.then(found => {
        if (!found) this.weather.delete(year);
      });
    }
    return pending;
  }

  private async savedOrFetched(year: number, today: string):
      Promise<DailyWeather|null> {
    const doc = this.firestore.firestore.doc(`breakdownWeather/${year}`);
    try {
      const saved = await Promise.race([
        doc.get().then(snap => snap.data() as SavedWeather | undefined),
        new Promise<undefined>(
            done => setTimeout(done, SAVED_WEATHER_TIMEOUT_MS)),
      ]);
      if (saved?.day === today && saved.v === WEATHER_VERSION &&
          Array.isArray(saved.dates) &&
          (saved.settled === true || !beatdownsOver())) {
        return saved;
      }
    } catch (e) {
      // no saved copy to be had: fetch it as before
    }
    const fetched = await this.fetchWeather(year, today);
    if (!fetched) return null;
    const {blended, ...weather} = fetched;
    if (blended) {
      // not awaited, and allowed to fail: a guest can't save, and a man who
      // lost the race to be first is refused by the rules
      const copy: SavedWeather = {
        ...weather,
        day: today,
        settled: beatdownsOver(),
        v: WEATHER_VERSION,
      };
      void doc.set(copy).catch(() => undefined);
    }
    return weather;
  }

  /**
   * The lows come from the National Blend of Models, which follows the
   * valley's cold mornings closely; the reanalysis archive runs several
   * degrees warm on them (23°F for a morning the airport measured at 16),
   * so it is kept for rain and snow only, and for a low the blend lacks.
   */
  private async fetchWeather(year: number, today: string):
      Promise<FetchedWeather|null> {
    const end = today < `${year}-12-31` ? today : `${year}-12-31`;
    if (end < `${year}-01-01`) return null;
    const query = `?latitude=${VALLEY.lat}&longitude=${VALLEY.lng}` +
        `&start_date=${year}-01-01&end_date=${end}` +
        '&temperature_unit=fahrenheit&precipitation_unit=inch' +
        '&timezone=America%2FBoise';
    const [archive, blend] = await Promise.all([
      fetchDaily(
          'https://archive-api.open-meteo.com/v1/archive' + query +
          '&daily=temperature_2m_min,precipitation_sum,snowfall_sum'),
      fetchDaily(
          'https://historical-forecast-api.open-meteo.com/v1/forecast' +
          query + '&daily=temperature_2m_min&models=ncep_nbm_conus'),
    ]);
    if (!archive) return null;
    const blended = new Map<string, number>();
    blend?.time.forEach((date, i) => {
      const low = blend.temperature_2m_min?.[i];
      if (typeof low === 'number') blended.set(date, low);
    });
    const archiveLows = archive.temperature_2m_min ?? [];
    return {
      dates: archive.time,
      lows: archive.time.map(
          (date, i) => blended.get(date) ?? archiveLows[i] ?? null),
      precipitation: archive.precipitation_sum ?? [],
      snowfall: archive.snowfall_sum ?? [],
      blended: blended.size > 0,
    };
  }
}

/** Open-Meteo's `daily` block: parallel arrays, one entry per date. */
interface OpenMeteoDaily {
  time: string[];
  temperature_2m_min?: Array<number|null>;
  precipitation_sum?: Array<number|null>;
  snowfall_sum?: Array<number|null>;
}

/** A year's weather, and whether its lows are the blend's. */
interface FetchedWeather extends DailyWeather {
  blended: boolean;
}

/** Resolves null when it can't be had in time. */
async function fetchDaily(url: string): Promise<OpenMeteoDaily|null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), WEATHER_TIMEOUT_MS);
  try {
    // fetch, not HttpService: a weather hiccup is not the stats server down
    const response = await fetch(url, {signal: abort.signal});
    if (!response.ok) return null;
    const daily = (await response.json())?.daily;
    return Array.isArray(daily?.time) ? daily : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether it is past the morning's beatdowns in Boise right now. */
function beatdownsOver(): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Boise',
    hour: 'numeric',
    hourCycle: 'h23',
  }).format(new Date()));
  return hour >= BEATDOWNS_OVER_HOUR;
}

function localDate(date: Date): string {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${date.getFullYear()}-${month < 10 ? '0' : ''}${month}-${
      day < 10 ? '0' : ''}${day}`;
}
