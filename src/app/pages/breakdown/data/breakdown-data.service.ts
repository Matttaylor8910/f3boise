import {Injectable} from '@angular/core';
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
   * Boise's low, rain and snow for each day of the year so far, from
   * Open-Meteo's free archive. Nothing about the man is sent: only the
   * valley's coordinates and the dates. Resolves null when it can't be had,
   * and the Breakdown simply leaves the weather out.
   */
  private loadWeather(year: number, today: string): Promise<DailyWeather|null> {
    let pending = this.weather.get(year);
    if (!pending) {
      pending = this.fetchWeather(year, today);
      this.weather.set(year, pending);
      // a miss shouldn't stick: the next man to open his gets another try
      void pending.then(found => {
        if (!found) this.weather.delete(year);
      });
    }
    return pending;
  }

  private async fetchWeather(year: number, today: string):
      Promise<DailyWeather|null> {
    const end = today < `${year}-12-31` ? today : `${year}-12-31`;
    if (end < `${year}-01-01`) return null;
    const url = 'https://archive-api.open-meteo.com/v1/archive' +
        `?latitude=${VALLEY.lat}&longitude=${VALLEY.lng}` +
        `&start_date=${year}-01-01&end_date=${end}` +
        '&daily=temperature_2m_min,precipitation_sum,snowfall_sum' +
        '&temperature_unit=fahrenheit&precipitation_unit=inch' +
        '&timezone=America%2FBoise';
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), WEATHER_TIMEOUT_MS);
    try {
      // fetch, not HttpService: a weather hiccup is not the stats server down
      const response = await fetch(url, {signal: abort.signal});
      if (!response.ok) return null;
      const daily = (await response.json())?.daily;
      if (!Array.isArray(daily?.time)) return null;
      return {
        dates: daily.time,
        lows: daily.temperature_2m_min ?? [],
        precipitation: daily.precipitation_sum ?? [],
        snowfall: daily.snowfall_sum ?? [],
      };
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

function localDate(date: Date): string {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${date.getFullYear()}-${month < 10 ? '0' : ''}${month}-${
      day < 10 ? '0' : ''}${day}`;
}
