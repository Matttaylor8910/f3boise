import {aoCoords} from 'src/app/config/ao-coords';
import {aoColor} from 'src/app/util/ao-colors';
import {milesBetween} from 'src/app/util/geo';
import {Backblast, Parent, Pax, PaxOrigin, WorkoutDates} from 'types';

import {REGION, REGION_AGNOSTIC_AOS, REGION_LABELS, regionOfAo} from '../../../../../constants';

import {BreakdownAo, BreakdownBeatdown, BreakdownCrewMate, BreakdownData, BreakdownDay, BreakdownLineage, BreakdownMonth, BreakdownPerson, BreakdownPost, BreakdownQ, BreakdownRank, BreakdownRecruit, BreakdownStreak, BreakdownTrophy, BreakdownVersus, BreakdownVersusRow, BreakdownWeather, BreakdownWeatherPost, BreakdownWeek, BreakdownWeekday} from './breakdown-data';
import {isLeap, sunriseMinutes} from './sun';

/** Boise's weather by day, as fetched: parallel arrays, one per date. */
export interface DailyWeather {
  dates: string[];
  /** °F */
  lows: Array<number|null>;
  /** Inches of rain and melted snow. */
  precipitation: Array<number|null>;
  /** Inches of snow. */
  snowfall: Array<number|null>;
}

export interface BreakdownInputs {
  year: number;
  /** Today, 'YYYY-MM-DD', on the device's clock. */
  today: string;
  /** Whose breakdown, as the backblasts spell him. */
  paxName: string;
  /** Every backblast, everyone's, every year; `ao` already made readable. */
  backblasts: Backblast[];
  roster: Pax[];
  /** Who brought each man out, by his lowercase name. */
  parents: Map<string, Parent>;
  /** The men each man brought out, both lowercase. */
  children: Map<string, string[]>;
  /** When each AO meets, by its key. */
  schedules: Map<string, WorkoutDates>;
  weather: DailyWeather|null;
  /** How to show a man's name. */
  displayName(name: string): string;
}

const DAY_MS = 86_400_000;
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'
];
const WEEKDAYS = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
];
const SCHEDULE_DAYS: Array<keyof WorkoutDates> =
    ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** A weekday beatdown with no schedule on file: 5:15, for 45 minutes. */
const WEEKDAY_START = 5 * 60 + 15;
const WEEKDAY_MINUTES = 45;
/** And a weekend one: 6:00, for an hour. */
const WEEKEND_START = 6 * 60;
const WEEKEND_MINUTES = 60;

const RACE_AOS = 6;
const CREW_SIZE = 30;

function utc(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The Sunday that starts the week a day is in. */
function weekStart(ms: number): number {
  return ms - new Date(ms).getUTCDay() * DAY_MS;
}

function clockMinutes(time: string|undefined): number|undefined {
  if (!time) return undefined;
  const [h, m] = time.split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : undefined;
}

/** A stable number from a string, for shuffles that shouldn't reshuffle. */
function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * An AO's chart colour, lifted until it reads on the Breakdown's dark
 * stage: several of them (Black Ops, Backyard, Liberty) are close to black.
 */
export function gloomColor(aoKey: string): string {
  const [h, sat, l] = toHsl(aoColor(aoKey));
  // a black or grey has no hue to lift: make it steel
  if (sat < 0.08) return `hsl(215, 14%, ${Math.round(Math.max(l, 0.78) * 100)}%)`;
  return `hsl(${Math.round(h)}, ${Math.round(Math.max(sat, 0.55) * 100)}%, ${
      Math.round(Math.max(l, 0.6) * 100)}%)`;
}

/** Hue in degrees, saturation and lightness 0 to 1, from #rrggbb or hsl(). */
function toHsl(color: string): [number, number, number] {
  const hsl = /hsl\(\s*([\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%/.exec(color);
  if (hsl) return [Number(hsl[1]), Number(hsl[2]) / 100, Number(hsl[3]) / 100];
  const hex = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!hex) return [0, 0, 0.5];
  const r = parseInt(hex[1], 16) / 255;
  const g = parseInt(hex[2], 16) / 255;
  const b = parseInt(hex[3], 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) :
      max === g ? (b - r) / d + 2 :
                  (r - g) / d + 4;
  h *= 60;
  return [h, sat, l];
}

/** What one man did in one year, for comparing two years. */
interface YearSummary {
  posts: number;
  minutes: number;
  qs: number;
  paxMet: number;
  aos: number;
  activeWeeks: number;
}

/**
 * Work out a man's whole Breakdown from the raw data. Pure: the same inputs
 * always give the same answer.
 */
export function buildBreakdown(inputs: BreakdownInputs): BreakdownData {
  const {year, backblasts, displayName} = inputs;
  const me = inputs.paxName.toLowerCase();

  const jan1 = Date.UTC(year, 0, 1);
  const jan1Weekday = new Date(jan1).getUTCDay();
  const daysInYear = isLeap(year) ? 366 : 365;
  const lastDay = jan1 + (daysInYear - 1) * DAY_MS;
  const asOfMs = Math.min(Math.max(utc(inputs.today), jan1), lastDay);
  const asOf = iso(asOfMs);
  const asOfDay = Math.round((asOfMs - jan1) / DAY_MS);
  const dayOfYear = (date: string) => Math.round((utc(date) - jan1) / DAY_MS);
  const weekOf = (day: number) => Math.floor((day + jan1Weekday) / 7);
  const yearPrefix = `${year}-`;

  const photos = new Map<string, string>();
  for (const pax of inputs.roster) {
    if (pax.img_url) photos.set(pax.name.toLowerCase(), pax.img_url);
  }
  const person = (name: string): BreakdownPerson => ({
    name,
    displayName: displayName(name),
    photoUrl: photos.get(name.toLowerCase()) ?? null,
  });

  // One pass over everything, for the numbers that compare him to the valley
  const yearPosts = new Map<string, number>();
  const firstPost = new Map<string, string>();
  const qValley = new Map<string, number>();
  const qByRegion = new Map<REGION, Map<string, number>>();
  const qByAo = new Map<string, Map<string, number>>();
  const yearAos = new Map<string, string>();
  const mine: Backblast[] = [];
  const bump = (map: Map<string, number>, key: string) =>
      map.set(key, (map.get(key) ?? 0) + 1);

  for (const bd of backblasts) {
    const inYear = bd.date.startsWith(yearPrefix);
    const aoKey = bd.ao.toLowerCase();
    if (inYear) yearAos.set(aoKey, bd.ao);
    let isMine = false;
    for (const raw of bd.pax) {
      const name = raw.toLowerCase();
      if (!name) continue;
      if (name === me) isMine = true;
      if (inYear) bump(yearPosts, name);
      const first = firstPost.get(name);
      if (!first || bd.date < first) firstPost.set(name, bd.date);
    }
    if (isMine) mine.push(bd);
    if (inYear) {
      const region = aoRegion(aoKey);
      for (const raw of bd.qs) {
        const q = raw.toLowerCase();
        if (!q) continue;
        bump(qValley, q);
        if (region) bump(mapIn(qByRegion, region), q);
        bump(mapIn(qByAo, aoKey), q);
      }
    }
  }
  mine.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

  // Sunrise, and the weather when we have it, for each day of the year
  const sunrise: number[] = [];
  for (let d = 0; d < daysInYear; d++) sunrise.push(sunriseMinutes(year, d));
  const lows: Array<number|null> = new Array(daysInYear).fill(null);
  const precipitation: Array<number|null> = new Array(daysInYear).fill(null);
  const snowfall: Array<number|null> = new Array(daysInYear).fill(null);
  if (inputs.weather) {
    inputs.weather.dates.forEach((date, i) => {
      if (!date.startsWith(yearPrefix)) return;
      const d = dayOfYear(date);
      lows[d] = inputs.weather!.lows[i] ?? null;
      precipitation[d] = inputs.weather!.precipitation[i] ?? null;
      snowfall[d] = inputs.weather!.snowfall[i] ?? null;
    });
  }

  // His posts this year
  const posts: BreakdownPost[] =
      mine.filter(bd => bd.date.startsWith(yearPrefix) && utc(bd.date) <= asOfMs)
          .map(bd => {
            const ms = utc(bd.date);
            const day = Math.round((ms - jan1) / DAY_MS);
            const weekday = new Date(ms).getUTCDay();
            const aoKey = bd.ao.toLowerCase();
            const times = inputs.schedules.get(aoKey)?.[SCHEDULE_DAYS[weekday]];
            const weekend = weekday === 0 || weekday === 6;
            const startMinutes = clockMinutes(times?.[0]) ??
                (weekend ? WEEKEND_START : WEEKDAY_START);
            const end = clockMinutes(times?.[1]);
            const durationMinutes = end && end > startMinutes ?
                end - startMinutes :
                (weekend ? WEEKEND_MINUTES : WEEKDAY_MINUTES);
            return {
              id: bd.id,
              date: bd.date,
              dayOfYear: day,
              weekday,
              month: new Date(ms).getUTCMonth(),
              week: weekOf(day),
              aoKey,
              aoName: bd.ao,
              color: gloomColor(aoKey),
              title: bd.title?.trim() || null,
              paxCount: bd.pax.filter(name => !!name).length,
              wasQ: bd.qs.some(q => q.toLowerCase() === me),
              startMinutes,
              durationMinutes,
              sunriseMinutes: sunrise[day],
              beforeSunrise: startMinutes < sunrise[day],
              lowF: lows[day],
            };
          })
          .sort((a, b) => a.dayOfYear - b.dayOfYear ||
                    a.startMinutes - b.startMinutes);

  // Days, weeks, months, weekdays
  const days: BreakdownDay[] = [];
  for (let d = 0; d < daysInYear; d++) {
    const ms = jan1 + d * DAY_MS;
    days.push({
      date: iso(ms),
      dayOfYear: d,
      weekday: new Date(ms).getUTCDay(),
      month: new Date(ms).getUTCMonth(),
      posts: 0,
      q: false,
      aoKey: null,
      color: null,
      future: d > asOfDay,
    });
  }
  const weeks: BreakdownWeek[] = [];
  for (let w = 0; w <= weekOf(daysInYear - 1); w++) {
    const start = jan1 - jan1Weekday * DAY_MS + w * 7 * DAY_MS;
    weeks.push({
      start: iso(start),
      firstDayOfYear: Math.max(0, w * 7 - jan1Weekday),
      posts: 0,
      future: start > asOfMs,
    });
  }
  const months: BreakdownMonth[] = MONTHS.map(
      (name, index) => ({
        label: name.slice(0, 3),
        name,
        index,
        posts: 0,
        qs: 0,
        best: false,
        future: Date.UTC(year, index, 1) > asOfMs,
      }));
  const weekdays: BreakdownWeekday[] = WEEKDAYS.map(
      (name, index) => ({
        label: name.slice(0, 3),
        name,
        index,
        posts: 0,
        share: 0,
        best: false,
      }));
  for (const post of posts) {
    const day = days[post.dayOfYear];
    day.posts++;
    day.q = day.q || post.wasQ;
    day.aoKey = day.aoKey ?? post.aoKey;
    day.color = day.color ?? post.color;
    weeks[post.week].posts++;
    months[post.month].posts++;
    if (post.wasQ) months[post.month].qs++;
    weekdays[post.weekday].posts++;
  }
  for (const weekday of weekdays) {
    weekday.share =
        posts.length ? Math.round(weekday.posts / posts.length * 100) : 0;
  }
  if (posts.length) {
    best(months).best = true;
    best(weekdays).best = true;
  }

  // AOs
  const aoMap = new Map<string, BreakdownAo>();
  for (const post of posts) {
    let ao = aoMap.get(post.aoKey);
    if (!ao) {
      const region = aoRegion(post.aoKey);
      ao = {
        key: post.aoKey,
        name: post.aoName,
        color: post.color,
        posts: 0,
        qs: 0,
        share: 0,
        firstDate: post.date,
        lastDate: post.date,
        region,
        regionLabel: region ? REGION_LABELS[region] : undefined,
        coords: aoCoords(post.aoKey),
      };
      aoMap.set(post.aoKey, ao);
    }
    ao.posts++;
    if (post.wasQ) ao.qs++;
    ao.lastDate = post.date;
  }
  const aos = Array.from(aoMap.values())
                  .sort((a, b) => b.posts - a.posts ||
                            (a.firstDate < b.firstDate ? -1 : 1));
  for (const ao of aos) ao.share = Math.round(ao.posts / posts.length * 100);

  const weeksSoFar = weekOf(asOfDay) + 1;
  const raceSeries = aos.slice(0, RACE_AOS).map(ao => {
    const perWeek = new Array<number>(weeksSoFar).fill(0);
    for (const post of posts) {
      if (post.aoKey === ao.key) perWeek[post.week]++;
    }
    let running = 0;
    return {
      key: ao.key,
      name: ao.name,
      color: ao.color,
      cumulative: perWeek.map(count => running += count),
    };
  });

  const mapAos = Array.from(yearAos.entries())
                     .map(([key, name]) => ({
                            key,
                            name,
                            color: gloomColor(key),
                            coords: aoCoords(key),
                            region: aoRegion(key),
                            visited: aoMap.has(key),
                            posts: aoMap.get(key)?.posts ?? 0,
                          }))
                     .filter((ao): ao is typeof ao&{
                       coords: {lat: number, lng: number}
                     } => !!ao.coords)
                     .sort((a, b) => a.name.localeCompare(b.name));
  const route = Array.from(aoMap.values())
                    .sort((a, b) => a.firstDate < b.firstDate ? -1 :
                              a.firstDate > b.firstDate ? 1 : 0)
                    .map(ao => ({
                           key: ao.key,
                           name: ao.name,
                           color: ao.color,
                           date: ao.firstDate,
                         }));
  const regionPosts = new Map<REGION, number>();
  for (const ao of aos) {
    if (ao.region) {
      regionPosts.set(ao.region, (regionPosts.get(ao.region) ?? 0) + ao.posts);
    }
  }
  const regionsVisited =
      Array.from(regionPosts.entries())
          .map(([region, count]) =>
                   ({region, label: REGION_LABELS[region], posts: count}))
          .sort((a, b) => b.posts - a.posts);
  let spanMiles = 0;
  const located = aos.filter(ao => !!ao.coords);
  for (let i = 0; i < located.length; i++) {
    for (let j = i + 1; j < located.length; j++) {
      spanMiles = Math.max(
          spanMiles, milesBetween(located[i].coords!, located[j].coords!));
    }
  }

  // The men he posted with
  const byId = new Map<string, Backblast>();
  for (const bd of mine) byId.set(bd.id, bd);
  const metBefore = new Set<string>();
  for (const bd of mine) {
    if (bd.date >= `${year}-01-01`) break;
    for (const raw of bd.pax) metBefore.add(raw.toLowerCase());
  }
  const mates = new Map<string, BreakdownCrewMate>();
  for (const post of posts) {
    const seen = new Set<string>();
    for (const raw of byId.get(post.id)?.pax ?? []) {
      const name = raw.toLowerCase();
      if (!name || name === me || seen.has(name)) continue;
      seen.add(name);
      let mate = mates.get(name);
      if (!mate) {
        mate = {
          ...person(name),
          together: 0,
          share: 0,
          firstTogether: post.date,
          isNew: !metBefore.has(name),
          days: [],
        };
        mates.set(name, mate);
      }
      mate.together++;
      mate.days.push(post.dayOfYear);
    }
  }
  const allMates =
      Array.from(mates.values())
          .sort((a, b) => b.together - a.together ||
                    a.name.localeCompare(b.name));
  for (const mate of allMates) {
    mate.share = Math.round(mate.together / posts.length * 100);
  }
  const bestie = allMates[0] ?? null;
  // Two men he posted with less than his bestie: only then is there one
  // right answer to guess
  const decoys = bestie ?
      allMates.slice(1, 8).filter(mate => mate.together < bestie.together) :
      [];
  const guess = bestie && decoys.length >= 2 ?
      [bestie, decoys[0], decoys[1]].sort(
          (a, b) => hash(`${a.name}${me}${year}`) -
              hash(`${b.name}${me}${year}`)) :
      [];

  // Leading
  const q = buildQ();

  // Before the sun
  const before = posts.filter(post => post.beforeSunrise).length;
  const sunUps = posts
                     .filter(post => post.beforeSunrise &&
                                 post.sunriseMinutes <
                                     post.startMinutes + post.durationMinutes)
                     .length;
  const darkMinutes = posts.reduce(
      (sum, post) => sum +
          Math.min(
              Math.max(post.sunriseMinutes - post.startMinutes, 0),
              post.durationMinutes),
      0);

  const weather = buildWeather();
  const lineage = buildLineage();
  const streak = buildStreak();

  const biggestPost = posts.reduce<BreakdownPost|null>(
      (top, post) => !top || post.paxCount > top.paxCount ? post : top, null);

  // The headline numbers
  const minutes = posts.reduce((sum, post) => sum + post.durationMinutes, 0);
  const myCount = posts.length;
  let ahead = 0;
  let behind = 0;
  yearPosts.forEach((count, name) => {
    if (name === me) return;
    if (count > myCount) ahead++;
    if (count < myCount) behind++;
  });
  const rankOf = Math.max(yearPosts.size, 1);
  const totals = {
    posts: myCount,
    minutes,
    hours: Math.round(minutes / 60),
    qs: q.count,
    aos: aos.length,
    paxMet: allMates.length,
    doubleDays: days.filter(day => day.posts > 1).length,
    activeDays: days.filter(day => day.posts > 0).length,
    activeWeeks: weeks.filter(week => week.posts > 0).length,
    totalWeeks: weeksSoFar,
    rank: ahead + 1,
    rankOf,
    topPercent: Math.min(100, Math.max(1, Math.ceil((ahead + 1) / rankOf * 100))),
    beat: Math.min(99, Math.floor(behind / rankOf * 100)),
  };

  const myFirst = firstPost.get(me) ?? null;
  const previous = summarize(year - 1);
  const versus: BreakdownVersus|null = previous.posts > 0 ? {
    previousYear: year - 1,
    rows: versusRows(
        {
          posts: totals.posts,
          minutes: totals.minutes,
          qs: totals.qs,
          paxMet: totals.paxMet,
          aos: totals.aos,
          activeWeeks: totals.activeWeeks,
        },
        previous),
  } :
                                                            null;

  const data: BreakdownData = {
    year,
    asOf,
    daysElapsed: asOfDay + 1,
    daysInYear,
    pax: person(me),
    isFirstYear: !!myFirst && myFirst.startsWith(yearPrefix),
    firstPostEver: myFirst,
    yearsIn: new Set(mine.filter(bd => bd.date <= asOf)
                         .map(bd => bd.date.slice(0, 4)))
                 .size,
    allTimePosts: mine.filter(bd => bd.date <= asOf).length,
    totals,
    posts,
    days,
    weeks,
    months,
    weekdays,
    streak,
    aos,
    home: aos[0],
    aoRace: {
      weekStarts: weeks.slice(0, weeksSoFar).map(week => week.start),
      series: raceSeries,
    },
    map: {
      aos: mapAos,
      route,
      totalAos: yearAos.size,
      regionsVisited,
      spanMiles: Math.round(spanMiles),
    },
    crew: {
      totalMet: allMates.length,
      newFaces: allMates.filter(mate => mate.isNew).length,
      top: allMates.slice(0, CREW_SIZE),
      bestie,
      bestieClear: !!bestie && bestie.together >= 2 &&
          (allMates.length < 2 || allMates[1].together < bestie.together),
      guess,
    },
    q,
    dawn: {
      before,
      after: posts.length - before,
      share: posts.length ? Math.round(before / posts.length * 100) : 0,
      earliestMinutes:
          posts.reduce((min, post) => Math.min(min, post.startMinutes), 1440),
      sunUps,
      finishedInDark: posts
                          .filter(post => post.startMinutes +
                                          post.durationMinutes <=
                                      post.sunriseMinutes)
                          .length,
      darkMinutes,
      sunrise,
      earliestSunrise: Math.min(...sunrise),
      latestSunrise: Math.max(...sunrise),
    },
    weather,
    lineage,
    biggest: biggestPost ? beatdown(biggestPost) : null,
    versus,
    trophies: [],
  };
  data.trophies = buildTrophies(data);
  return data;

  function aoRegion(key: string): REGION|undefined {
    return REGION_AGNOSTIC_AOS.has(key) ? undefined : regionOfAo(key);
  }

  function beatdown(post: BreakdownPost): BreakdownBeatdown {
    return {
      id: post.id,
      date: post.date,
      aoKey: post.aoKey,
      aoName: post.aoName,
      color: post.color,
      title: post.title,
      paxCount: post.paxCount,
    };
  }

  function buildQ(): BreakdownQ {
    const led = posts.filter(post => post.wasQ);
    const allQs = mine.filter(
        bd => bd.date <= asOf && bd.qs.some(name => name.toLowerCase() === me));
    const perAo = new Map<string, number>();
    for (const post of led) bump(perAo, post.aoKey);
    const favorite =
        Array.from(perAo.entries()).sort((a, b) => b[1] - a[1])[0];
    const byMonth = new Array<number>(12).fill(0);
    for (const post of led) byMonth[post.month]++;
    const paxLed = led.reduce((sum, post) => sum + post.paxCount - 1, 0);
    const biggest = led.reduce<BreakdownPost|null>(
        (top, post) => !top || post.paxCount > top.paxCount ? post : top, null);

    const ranks: BreakdownRank[] = [];
    const place = (counts: Map<string, number>|undefined) => {
      const myQs = counts?.get(me) ?? 0;
      if (!counts || !myQs) return 0;
      let more = 0;
      counts.forEach(count => {
        if (count > myQs) more++;
      });
      return more + 1;
    };
    const valleyRank = place(qValley);
    if (valleyRank && valleyRank <= 3) {
      ranks.push({
        rank: valleyRank,
        where: 'the valley',
        kind: 'valley',
        qs: qValley.get(me) ?? 0,
      });
    }
    qByRegion.forEach((counts, region) => {
      const rank = place(counts);
      if (rank && rank <= 3) {
        ranks.push({
          rank,
          where: REGION_LABELS[region],
          kind: 'region',
          qs: counts.get(me) ?? 0,
        });
      }
    });
    qByAo.forEach((counts, aoKey) => {
      const rank = place(counts);
      // one Q at an AO that barely met isn't a podium
      if (rank && rank <= 3 && (counts.get(me) ?? 0) >= 3) {
        ranks.push({
          rank,
          where: yearAos.get(aoKey) ?? aoKey,
          kind: 'ao',
          qs: counts.get(me) ?? 0,
        });
      }
    });
    const order = {valley: 0, region: 1, ao: 2};
    ranks.sort((a, b) => a.rank - b.rank || order[a.kind] - order[b.kind] ||
                   b.qs - a.qs);

    const firstEver = allQs[0]?.date ?? null;
    return {
      count: led.length,
      allTime: allQs.length,
      paxLed,
      avgPax: led.length ? Math.round(paxLed / led.length) : 0,
      led: led.map(beatdown),
      biggest: biggest ? beatdown(biggest) : null,
      favoriteAo: favorite ? {
        key: favorite[0],
        name: aoMap.get(favorite[0])?.name ?? favorite[0],
        color: gloomColor(favorite[0]),
        count: favorite[1],
      } :
                             null,
      byMonth,
      firstEver,
      vqThisYear: !!firstEver && firstEver.startsWith(yearPrefix),
      ranks,
      valleyRank,
      valleyQs: qValley.size,
    };
  }

  function buildWeather(): BreakdownWeather|null {
    const known = posts.filter(post => post.lowF !== null);
    if (!known.length) return null;
    const asPost = (post: BreakdownPost): BreakdownWeatherPost => ({
      date: post.date,
      dayOfYear: post.dayOfYear,
      aoName: post.aoName,
      color: post.color,
      lowF: Math.round(post.lowF!),
      title: post.title,
    });
    const coldest = known.reduce((a, b) => b.lowF! < a.lowF! ? b : a);
    const warmest = known.reduce((a, b) => b.lowF! > a.lowF! ? b : a);
    let yearColdest: BreakdownWeather['yearColdest'] = null;
    lows.forEach((low, d) => {
      if (low === null || d > asOfDay) return;
      if (!yearColdest || low < yearColdest.lowF) {
        yearColdest = {date: days[d].date, dayOfYear: d, lowF: Math.round(low)};
      }
    });
    return {
      lows: lows.map(low => low === null ? null : Math.round(low)),
      coldest: asPost(coldest),
      warmest: asPost(warmest),
      averageLowF: Math.round(
          known.reduce((sum, post) => sum + post.lowF!, 0) / known.length),
      freezing: known.filter(post => post.lowF! <= 32).length,
      bitter: known.filter(post => post.lowF! < 20).length,
      wet: known.filter(post => (precipitation[post.dayOfYear] ?? 0) >= 0.02)
               .length,
      snowy:
          known.filter(post => (snowfall[post.dayOfYear] ?? 0) >= 0.1).length,
      yearColdest,
    };
  }

  function buildLineage(): BreakdownLineage {
    const ancestors: BreakdownPerson[] = [];
    const seen = new Set<string>([me]);
    let parent = inputs.parents.get(me);
    const own = parent;
    while (parent?.type === PaxOrigin.PAX && parent.name) {
      const name = parent.name.toLowerCase();
      if (seen.has(name)) break;
      seen.add(name);
      ancestors.unshift(person(name));
      parent = inputs.parents.get(name);
    }
    let origin: string|null = null;
    switch (own?.type) {
      case PaxOrigin.AT_BD:
        origin = 'Headlocked at a beatdown';
        break;
      case PaxOrigin.DR_EH:
        origin = 'Headlocked by a man down range';
        break;
      case PaxOrigin.MOVED:
        origin = 'Moved here from another region';
        break;
      case PaxOrigin.ONLINE:
        origin = 'Found F3 online';
        break;
      default:
        break;
    }

    const recruits: BreakdownRecruit[] =
        (inputs.children.get(me) ?? [])
            .map(raw => {
              const name = raw.toLowerCase();
              const first = firstPost.get(name) ?? null;
              return {
                ...person(name),
                firstPost: first,
                postsThisYear: yearPosts.get(name) ?? 0,
                newThisYear: !!first && first.startsWith(yearPrefix),
              };
            })
            .sort((a, b) => b.postsThisYear - a.postsThisYear ||
                      a.name.localeCompare(b.name));

    let descendants = 0;
    let descendantPosts = 0;
    const below = new Set<string>([me]);
    const stack = [...inputs.children.get(me) ?? []];
    while (stack.length) {
      const name = stack.pop()!.toLowerCase();
      if (below.has(name)) continue;
      below.add(name);
      descendants++;
      descendantPosts += yearPosts.get(name) ?? 0;
      stack.push(...inputs.children.get(name) ?? []);
    }
    return {ancestors, origin, recruits, descendants, descendantPosts};
  }

  function buildStreak(): BreakdownStreak {
    const empty: BreakdownStreak = {
      weeks: 0,
      start: '',
      end: '',
      startDayOfYear: 0,
      endDayOfYear: 0,
      current: 0,
      bestWeekPosts: 0,
      bestWeekStart: '',
      longestGapDays: 0,
    };
    if (!posts.length) return empty;

    // Every week he has ever posted in, and the runs of them in a row
    const past = mine.filter(bd => bd.date <= asOf);
    const active =
        Array.from(new Set(past.map(bd => weekStart(utc(bd.date)))))
            .sort((a, b) => a - b);
    const runs: Array<{start: number, end: number, weeks: number}> = [];
    for (const week of active) {
      const run = runs[runs.length - 1];
      if (run && week - run.end === 7 * DAY_MS) {
        run.end = week;
        run.weeks++;
      } else {
        runs.push({start: week, end: week, weeks: 1});
      }
    }
    const yearFirstWeek = weekStart(jan1);
    const touching = runs.filter(run => run.end >= yearFirstWeek);
    const longest =
        touching.reduce((a, b) => b.weeks >= a.weeks ? b : a, touching[0]);
    const inRun = past.filter(bd => {
      const week = weekStart(utc(bd.date));
      return week >= longest.start && week <= longest.end;
    });

    // Still alive if he posted this week, or last week with this one to go
    const thisWeek = weekStart(asOfMs);
    const last = runs[runs.length - 1];
    const current = last.end >= thisWeek - 7 * DAY_MS ? last.weeks : 0;

    const bestWeek = weeks.reduce((a, b) => b.posts > a.posts ? b : a);
    let longestGapDays = 0;
    for (let i = 1; i < posts.length; i++) {
      longestGapDays = Math.max(
          longestGapDays, posts[i].dayOfYear - posts[i - 1].dayOfYear);
    }
    return {
      weeks: longest.weeks,
      start: inRun[0].date,
      end: inRun[inRun.length - 1].date,
      startDayOfYear:
          Math.max(0, Math.round((longest.start - jan1) / DAY_MS)),
      endDayOfYear: Math.min(
          asOfDay, Math.round((longest.end + 6 * DAY_MS - jan1) / DAY_MS)),
      current,
      bestWeekPosts: bestWeek.posts,
      bestWeekStart: bestWeek.start,
      longestGapDays,
    };
  }

  /** What he did in some other year, for setting this one against it. */
  function summarize(otherYear: number): YearSummary {
    const prefix = `${otherYear}-`;
    const bds = mine.filter(bd => bd.date.startsWith(prefix));
    const met = new Set<string>();
    const aoKeys = new Set<string>();
    const activeWeeks = new Set<number>();
    let total = 0;
    let qs = 0;
    for (const bd of bds) {
      const ms = utc(bd.date);
      const weekday = new Date(ms).getUTCDay();
      const aoKey = bd.ao.toLowerCase();
      const times = inputs.schedules.get(aoKey)?.[SCHEDULE_DAYS[weekday]];
      const weekend = weekday === 0 || weekday === 6;
      const start = clockMinutes(times?.[0]);
      const end = clockMinutes(times?.[1]);
      total += start !== undefined && end && end > start ?
          end - start :
          (weekend ? WEEKEND_MINUTES : WEEKDAY_MINUTES);
      if (bd.qs.some(name => name.toLowerCase() === me)) qs++;
      aoKeys.add(aoKey);
      activeWeeks.add(weekStart(ms));
      for (const raw of bd.pax) {
        const name = raw.toLowerCase();
        if (name && name !== me) met.add(name);
      }
    }
    return {
      posts: bds.length,
      minutes: total,
      qs,
      paxMet: met.size,
      aos: aoKeys.size,
      activeWeeks: activeWeeks.size,
    };
  }
}

function versusRows(current: YearSummary, previous: YearSummary):
    BreakdownVersusRow[] {
  return [
    {
      key: 'posts',
      label: 'Posts',
      current: current.posts,
      previous: previous.posts
    },
    {
      key: 'hours',
      label: 'Hours in the gloom',
      current: Math.round(current.minutes / 60),
      previous: Math.round(previous.minutes / 60),
    },
    {
      key: 'qs',
      label: 'Times as Q',
      current: current.qs,
      previous: previous.qs
    },
    {
      key: 'paxMet',
      label: 'Men posted with',
      current: current.paxMet,
      previous: previous.paxMet,
    },
    {
      key: 'aos',
      label: 'AOs visited',
      current: current.aos,
      previous: previous.aos
    },
    {
      key: 'activeWeeks',
      label: 'Weeks with a post',
      current: current.activeWeeks,
      previous: previous.activeWeeks,
    },
  ];
}

/** Every trophy, the ones he earned first and the best of those on top. */
function buildTrophies(data: BreakdownData): BreakdownTrophy[] {
  const {totals, streak, year} = data;
  const s = (count: number) => count === 1 ? '' : 's';
  const monthsSoFar = data.months.filter(month => !month.future);
  const newRecruits = data.lineage.recruits.filter(r => r.newThisYear);
  const biggest = data.biggest?.paxCount ?? 0;

  const trophies: BreakdownTrophy[] = [
    {
      id: 'centurion',
      icon: 'shield-checkmark',
      title: 'Centurion',
      earned: totals.posts >= 100,
      tier: 'gold',
      detail: totals.posts >= 100 ? `${totals.posts} posts in ${year}` :
                                    'Post 100 times in a year',
    },
    {
      id: 'fifty',
      icon: 'barbell',
      title: 'Fifty Strong',
      earned: totals.posts >= 50,
      tier: 'silver',
      detail: totals.posts >= 50 ? 'Past 50 posts, and kept going' :
                                   'Post 50 times in a year',
    },
    {
      id: 'iron-streak',
      icon: 'flame',
      title: 'Iron Streak',
      earned: streak.weeks >= 12,
      tier: streak.weeks >= 26 ? 'gold' : 'silver',
      detail: streak.weeks >= 12 ?
          `${streak.weeks} weeks in a row without a miss` :
          'Post 12 weeks in a row',
    },
    {
      id: 'every-month',
      icon: 'calendar',
      title: 'Every Month',
      earned: monthsSoFar.length >= 6 &&
          monthsSoFar.every(month => month.posts > 0),
      tier: 'gold',
      detail: monthsSoFar.length >= 6 &&
              monthsSoFar.every(month => month.posts > 0) ?
          `Posted in all ${monthsSoFar.length} months` :
          'Post in every month of the year',
    },
    {
      id: 'dawn-patrol',
      icon: 'moon',
      title: 'Dawn Patrol',
      earned: data.dawn.before >= 50,
      tier: 'silver',
      detail: data.dawn.before >= 50 ?
          `${data.dawn.before} starts before sunrise` :
          'Start 50 beatdowns before sunrise',
    },
    {
      id: 'polar-bear',
      icon: 'snow',
      title: 'Polar Bear',
      earned: (data.weather?.bitter ?? 0) > 0,
      tier: 'silver',
      detail: data.weather?.bitter && data.weather.coldest ?
          `Posted at ${data.weather.coldest.lowF}°F` :
          'Post on a morning below 20°F',
    },
    {
      id: 'road-warrior',
      icon: 'map',
      title: 'Road Warrior',
      earned: totals.aos >= 5,
      tier: totals.aos >= 10 ? 'silver' : 'bronze',
      detail: totals.aos >= 5 ? `Posted at ${totals.aos} AOs` :
                                'Post at 5 different AOs',
    },
    {
      id: 'four-corners',
      icon: 'compass',
      title: 'Four Corners',
      earned: data.map.regionsVisited.length >= 4,
      tier: 'gold',
      detail: data.map.regionsVisited.length >= 4 ?
          'Posted in all four regions' :
          'Post in all four regions',
    },
    {
      id: 'full-week',
      icon: 'fitness',
      title: 'Full Send',
      earned: streak.bestWeekPosts >= 5,
      tier: 'silver',
      detail: streak.bestWeekPosts >= 5 ?
          `${streak.bestWeekPosts} posts in a single week` :
          'Post 5 times in one week',
    },
    {
      id: 'double-down',
      icon: 'repeat',
      title: 'Double Down',
      earned: totals.doubleDays > 0,
      tier: 'bronze',
      detail: totals.doubleDays > 0 ?
          `Two beatdowns in a day, ${totals.doubleDays} time${
              s(totals.doubleDays)}` :
          'Post twice in one day',
    },
    // For leading at all this year, so a man who took his first Q years ago
    // can still fill the case. The man whose first Q ever was this year
    // gets it in gold, as his VQ.
    {
      id: 'vq',
      icon: 'ribbon',
      title: data.q.vqThisYear ? 'VQ' : 'Took the Q',
      earned: data.q.count >= 1,
      tier: data.q.vqThisYear ? 'gold' : 'silver',
      detail: data.q.vqThisYear ? 'Led your first beatdown' :
          data.q.count >= 1 ?
          `Led ${data.q.count} ${data.q.count === 1 ? 'beatdown' : 'beatdowns'}` :
          'Lead a beatdown',
    },
    {
      id: 'q-dozen',
      icon: 'megaphone',
      title: 'Dozen Qs',
      earned: data.q.count >= 12,
      tier: 'gold',
      detail: data.q.count >= 12 ? `Led ${data.q.count} beatdowns` :
                                   'Lead 12 beatdowns in a year',
    },
    {
      id: 'headlock',
      icon: 'person-add',
      title: 'Headlock',
      earned: newRecruits.length > 0,
      tier: 'gold',
      detail: newRecruits.length > 0 ?
          `Brought out ${newRecruits.length} new ${
              newRecruits.length === 1 ? 'man' : 'men'}` :
          'Bring a new man out',
    },
    {
      id: 'numbers',
      icon: 'people',
      title: 'Strength in Numbers',
      earned: biggest >= 40,
      tier: 'bronze',
      detail: biggest >= 40 ? `Stood in a circle of ${biggest}` :
                              'Post at a beatdown of 40 or more',
    },
    {
      id: 'everybody',
      icon: 'globe',
      title: 'Knows Everybody',
      earned: totals.paxMet >= 100,
      tier: 'silver',
      detail: totals.paxMet >= 100 ?
          `Posted with ${totals.paxMet} different men` :
          'Post with 100 different men',
    },
  ];
  const tierOrder = {gold: 0, silver: 1, bronze: 2};
  return trophies
      .map((trophy, index) => ({trophy, index}))
      .sort((a, b) => Number(b.trophy.earned) - Number(a.trophy.earned) ||
                tierOrder[a.trophy.tier] - tierOrder[b.trophy.tier] ||
                a.index - b.index)
      .map(entry => entry.trophy);
}

function best<T extends {posts: number}>(items: T[]): T {
  return items.reduce((a, b) => b.posts > a.posts ? b : a);
}

function mapIn<K, V>(map: Map<K, Map<string, V>>, key: K): Map<string, V> {
  let inner = map.get(key);
  if (!inner) {
    inner = new Map<string, V>();
    map.set(key, inner);
  }
  return inner;
}
