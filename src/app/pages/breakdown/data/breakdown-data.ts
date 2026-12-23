import {REGION} from '../../../../../constants';

/**
 * Everything a man's Beatdown Breakdown shows, worked out once by
 * {@link buildBreakdown} so that every scene reads the same numbers.
 *
 * Conventions used throughout:
 * - Dates are 'YYYY-MM-DD' strings.
 * - `dayOfYear` is 0 for January 1st.
 * - `weekday` is 0 for Sunday, `month` is 0 for January.
 * - Times of day are minutes after midnight, Boise wall-clock.
 * - `name` is a man's name as the backblasts spell it (lowercase);
 *   `displayName` is how to show it.
 * - An AO's `key` is its backblast name lowercased ("dark stride"); `name`
 *   is how to show it ("Dark Stride"); `color` is its chart colour, lifted
 *   where it has to be so that it reads on the dark stage.
 */
export interface BreakdownData {
  year: number;
  /** The last day counted: today, or December 31st for a year gone by. */
  asOf: string;
  /** Days of the year so far, up to and including {@link asOf}. */
  daysElapsed: number;
  /** 365 or 366. */
  daysInYear: number;

  pax: BreakdownPerson;
  /** His very first post fell in this year. */
  isFirstYear: boolean;
  /** The date of his first post ever, or null for a man with none. */
  firstPostEver: string|null;
  /** Calendar years he has posted in, this one included. */
  yearsIn: number;
  allTimePosts: number;

  totals: BreakdownTotals;
  /** Every beatdown he posted at this year, oldest first. */
  posts: BreakdownPost[];
  /** One entry per day of the year, by dayOfYear. */
  days: BreakdownDay[];
  /** Sunday-to-Saturday weeks that touch the year, oldest first. */
  weeks: BreakdownWeek[];
  /** Always 12, January first. */
  months: BreakdownMonth[];
  /** Always 7, Sunday first. */
  weekdays: BreakdownWeekday[];
  streak: BreakdownStreak;

  /**
   * The AOs he posted at, most posts first. Never empty: the scenes are
   * only shown to a man with at least one post in the year.
   */
  aos: BreakdownAo[];
  /** The AO he posted at most. */
  home: BreakdownAo;
  aoRace: BreakdownAoRace;
  map: BreakdownMap;

  crew: BreakdownCrew;
  q: BreakdownQ;
  dawn: BreakdownDawn;
  /** Null when the weather couldn't be fetched. */
  weather: BreakdownWeather|null;
  lineage: BreakdownLineage;
  /** The biggest beatdown he was at, or null. */
  biggest: BreakdownBeatdown|null;
  /** This year against last. Null in his first year. */
  versus: BreakdownVersus|null;
  /** Every trophy there is, earned ones first. */
  trophies: BreakdownTrophy[];
}

export interface BreakdownPerson {
  name: string;
  displayName: string;
  /** His Slack photo, or null. May be small: see {@link biggerPhoto}. */
  photoUrl: string|null;
}

export interface BreakdownTotals {
  posts: number;
  /** Minutes at beatdowns, from each AO's scheduled start and end. */
  minutes: number;
  hours: number;
  qs: number;
  /** Different AOs posted at. */
  aos: number;
  /** Different men posted with. */
  paxMet: number;
  /** Days with two or more beatdowns. */
  doubleDays: number;
  /** Days with at least one post. */
  activeDays: number;
  /** Weeks with at least one post, of {@link totalWeeks}. */
  activeWeeks: number;
  /** Weeks of the year so far. */
  totalWeeks: number;
  /** 1 for the man with the most posts in the valley this year. */
  rank: number;
  /** How many men posted at all this year. */
  rankOf: number;
  /** "Top N%" of everyone who posted: 1 to 100, lower is better. */
  topPercent: number;
  /** Share of the men who posted that he out-posted, 0 to 99. */
  beat: number;
}

export interface BreakdownPost {
  id: string;
  date: string;
  dayOfYear: number;
  weekday: number;
  month: number;
  /** Index into {@link BreakdownData.weeks}. */
  week: number;
  aoKey: string;
  aoName: string;
  color: string;
  title: string|null;
  /** Men at it, him included. */
  paxCount: number;
  wasQ: boolean;
  /** When it started. */
  startMinutes: number;
  /** How long it ran. */
  durationMinutes: number;
  /** Sunrise in Boise that day. */
  sunriseMinutes: number;
  /** It started before the sun was up. */
  beforeSunrise: boolean;
  /** Boise's low that day in °F, or null without weather. */
  lowF: number|null;
}

export interface BreakdownDay {
  date: string;
  dayOfYear: number;
  weekday: number;
  month: number;
  /** Beatdowns he posted at that day: usually 0 or 1. */
  posts: number;
  /** He Q'd that day. */
  q: boolean;
  /** The AO (the first, on a day with two), or null with no post. */
  aoKey: string|null;
  color: string|null;
  /** Past {@link BreakdownData.asOf}: hasn't happened yet. */
  future: boolean;
}

export interface BreakdownWeek {
  /** The Sunday it starts on, which can be in the previous December. */
  start: string;
  /** The first day of the week that is inside the year. */
  firstDayOfYear: number;
  posts: number;
  future: boolean;
}

export interface BreakdownMonth {
  /** "Jan" */
  label: string;
  /** "January" */
  name: string;
  index: number;
  posts: number;
  qs: number;
  /** It was his best month (the first, when several tie). */
  best: boolean;
  future: boolean;
}

export interface BreakdownWeekday {
  /** "Sun" */
  label: string;
  /** "Sunday" */
  name: string;
  index: number;
  posts: number;
  /** Share of his posts, 0 to 100. */
  share: number;
  best: boolean;
}

export interface BreakdownStreak {
  /**
   * His longest run of weeks in a row with a post that touches this year.
   * It can reach back into last year, so it can be longer than the year.
   */
  weeks: number;
  start: string;
  end: string;
  /** The part of that run inside the year, for drawing it. */
  startDayOfYear: number;
  endDayOfYear: number;
  /** Weeks in a row he is on right now, as of {@link BreakdownData.asOf}. */
  current: number;
  /** The most he posted in one week, and the Sunday it started. */
  bestWeekPosts: number;
  bestWeekStart: string;
  /** The longest he went between posts in the year, in days. */
  longestGapDays: number;
}

export interface BreakdownAo {
  key: string;
  name: string;
  color: string;
  posts: number;
  qs: number;
  /** Share of his posts, 0 to 100. */
  share: number;
  /** His first and last post there this year. */
  firstDate: string;
  lastDate: string;
  region?: REGION;
  regionLabel?: string;
  /** Where it meets, when we know. */
  coords?: {lat: number, lng: number};
}

/** His top AOs' running totals through the year, for a bar chart race. */
export interface BreakdownAoRace {
  /** One frame per week so far; the Sunday each starts on. */
  weekStarts: string[];
  /** Up to 6 AOs, the final leader first. */
  series: Array<{
    key: string,
    name: string,
    color: string,
    /** Posts there through the end of each week: same length as weekStarts. */
    cumulative: number[],
  }>;
}

export interface BreakdownMap {
  /** Every AO in the valley with a known location that met this year. */
  aos: Array<{
    key: string,
    name: string,
    color: string,
    coords: {lat: number, lng: number},
    region?: REGION,
    visited: boolean,
    posts: number,
  }>;
  /**
   * The AOs he posted at in the order he first got to each, including ones
   * with no location (Black Ops moves around).
   */
  route: Array<{key: string, name: string, color: string, date: string}>;
  /** AOs that met at all this year, located or not. */
  totalAos: number;
  regionsVisited: Array<{region: REGION, label: string, posts: number}>;
  /** Miles between the two AOs of his that are farthest apart, or 0. */
  spanMiles: number;
}

export interface BreakdownCrewMate extends BreakdownPerson {
  /** Beatdowns together this year. */
  together: number;
  /** Share of his posts this man was at, 0 to 100. */
  share: number;
  /** Their first beatdown together this year. */
  firstTogether: string;
  /** They had never posted together before this year. */
  isNew: boolean;
  /** dayOfYear of each beatdown together, oldest first. */
  days: number[];
}

export interface BreakdownCrew {
  /** Different men he posted with. */
  totalMet: number;
  /** Of those, men he had never posted with before this year. */
  newFaces: number;
  /** The men he posted with most: up to 30, most first. */
  top: BreakdownCrewMate[];
  /** The one he posted with most, or null for a man who posted alone. */
  bestie: BreakdownCrewMate|null;
  /**
   * There is one clear bestie: a man he posted with at least twice, and
   * more than anyone else. False on a tie for first, when naming one of
   * them would be a coin toss; the bestie scene is left out then.
   */
  bestieClear: boolean;
  /**
   * Three to guess the bestie from, in a shuffled order that stays the same
   * for the same man and year. Empty when he has fewer than three.
   */
  guess: BreakdownCrewMate[];
}

export interface BreakdownBeatdown {
  id: string;
  date: string;
  aoKey: string;
  aoName: string;
  color: string;
  title: string|null;
  paxCount: number;
}

export interface BreakdownRank {
  /** 1, 2 or 3. */
  rank: number;
  /** "the valley", "City of Trees", "Bleach" */
  where: string;
  kind: 'valley'|'region'|'ao';
  /** His Qs there. */
  qs: number;
}

export interface BreakdownQ {
  /** Times he Q'd this year. Zero is common: handle it. */
  count: number;
  allTime: number;
  /** Men at his Qs, added up (himself not counted). */
  paxLed: number;
  /** Average men at one of his Qs, himself not counted, rounded. */
  avgPax: number;
  /** Each one he led, oldest first. */
  led: BreakdownBeatdown[];
  /** The one with the most men at it, or null. */
  biggest: BreakdownBeatdown|null;
  /** The AO he led at most, or null. */
  favoriteAo: {key: string, name: string, color: string, count: number}|null;
  /** Always 12: Qs per month. */
  byMonth: number[];
  /** His first Q ever, or null for a man who never has. */
  firstEver: string|null;
  /** That first Q was this year. */
  vqThisYear: boolean;
  /** Where he was among the top three Qs, best first. Often empty. */
  ranks: BreakdownRank[];
  /** 1 for the man who Q'd most in the valley; 0 with no Qs. */
  valleyRank: number;
  /** How many men Q'd at all this year. */
  valleyQs: number;
}

export interface BreakdownDawn {
  /** Posts that started before sunrise, and the rest. */
  before: number;
  after: number;
  /** Share before sunrise, 0 to 100. */
  share: number;
  /** His earliest start. */
  earliestMinutes: number;
  /**
   * Beatdowns the sun came up during: started in the dark, finished in
   * daylight. Nearly everything starts before sunrise, so this, not
   * {@link before}, is the number that differs from man to man.
   */
  sunUps: number;
  /** Beatdowns that were over before the sun was up. */
  finishedInDark: number;
  /** Minutes of beatdown he put in before the sun came up. */
  darkMinutes: number;
  /** Sunrise in Boise for each day of the year, by dayOfYear. */
  sunrise: number[];
  /** The earliest and latest sunrise of the year. */
  earliestSunrise: number;
  latestSunrise: number;
}

export interface BreakdownWeather {
  /** Boise's low in °F for each day of the year; null where unknown. */
  lows: Array<number|null>;
  /** The coldest and warmest mornings he posted. */
  coldest: BreakdownWeatherPost|null;
  warmest: BreakdownWeatherPost|null;
  /** The average low across the mornings he posted, rounded. */
  averageLowF: number;
  /** Posts on a morning at or below 32°F, and below 20°F. */
  freezing: number;
  bitter: number;
  /** Posts on a day it rained or snowed at all, and one it snowed. */
  wet: number;
  snowy: number;
  /** The coldest morning of the whole year, whether he posted or not. */
  yearColdest: {date: string, dayOfYear: number, lowF: number}|null;
}

export interface BreakdownWeatherPost {
  date: string;
  dayOfYear: number;
  aoName: string;
  color: string;
  lowF: number;
  title: string|null;
}

export interface BreakdownRecruit extends BreakdownPerson {
  /** His first post ever, or null if he has none on record. */
  firstPost: string|null;
  postsThisYear: number;
  /** His first post was this year. */
  newThisYear: boolean;
}

export interface BreakdownLineage {
  /**
   * The men above him in the family tree, the oldest first, ending with the
   * man who brought him out. Empty when nobody is recorded.
   */
  ancestors: BreakdownPerson[];
  /**
   * How he got here when it wasn't through a man on the roster ("Showed up
   * at a beatdown", "Found F3 online"), or null.
   */
  origin: string|null;
  /** The men he brought out, most posts this year first. */
  recruits: BreakdownRecruit[];
  /** Everyone below him in the tree, recruits of recruits included. */
  descendants: number;
  /** Posts this year by everyone below him in the tree. */
  descendantPosts: number;
}

export interface BreakdownVersus {
  previousYear: number;
  rows: BreakdownVersusRow[];
}

export interface BreakdownVersusRow {
  key: 'posts'|'hours'|'qs'|'paxMet'|'aos'|'activeWeeks';
  /** "Posts", "Hours in the gloom" */
  label: string;
  current: number;
  previous: number;
}

export interface BreakdownTrophy {
  id: string;
  /** An ionicon name. */
  icon: string;
  title: string;
  /** What it's for, with his number in it when earned. */
  detail: string;
  earned: boolean;
  tier: 'gold'|'silver'|'bronze';
}

/**
 * A larger copy of a Slack photo. The roster hands out 72px thumbnails,
 * which are mush at any real size; Slack serves the same picture bigger.
 */
export function biggerPhoto(url: string|null|undefined, size: 192|512 = 192):
    string|null {
  if (!url) return null;
  return url.replace(/_(24|32|48|72)(\.[a-z]+)$/i, `_${size}$2`)
      // Gravatar takes the size as a parameter
      .replace(/([?&]s=)(24|32|48|72)\b/, `$1${size}`);
}
