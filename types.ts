export enum BBType {
  BACKBLAST = 'BackBlast',
  DOUBLEDOWN = 'DoubleDown'
}

export interface Backblast {
  ao: string;
  bb_type: BBType;
  date: string;
  event_times: null;
  fngs: string[];
  id: string;
  moleskine: null|string;
  pax: string[];
  qs: string[];
  title: null|string;
}

export interface Pax {
  id: string;
  name: string;
  parent: null|Parent;
  email?: string;
  img_url?: string;
}
export interface AoPaxStats {
  name: string;
  bds: number;
  qs: number;
  qRate: number;
  bdsPerWeek: number;
  firstBdDate: string;
  lastBdDate: string;
  firstQDate?: string;
  lastQDate?: string;
  parent?: Parent|null;
  lastBdRelativeDate?: string;
}

export interface QLineUp {
  ao: string;
  date: string;
  closed: boolean;
  text: string|null;
  qs: string[]|null;

  // client only field: the AO name as the backend spells it (e.g.
  // "camels-back"), which is what it wants back when a Q is set
  key?: string;
}

export interface Workout {
  id: string;
  name: string;
  tomorrows_q: null|string;
  is_tomorrow: boolean;
  address: null|string;
  map_location_url: null|string;
  avg_pax_count: number;
  workout_type: string;
  workout_dates: WorkoutDates;

  // client only field
  schedule: string[];
  icon: string;
  closed: boolean;
}

export interface WorkoutDates {
  Sun?: string[];
  Mon?: string[];
  Tue?: string[];
  Wed?: string[];
  Thu?: string[];
  Fri?: string[];
  Sat?: string[];
}

export type Parent = PaxParent|AtBdParent|DrEhParent|MovedParent|OnlineParent;

interface PaxParent {
  type: PaxOrigin.PAX;
  name: string;
  slackId: string;
}
interface AtBdParent {
  type: PaxOrigin.AT_BD;
}
interface DrEhParent {
  type: PaxOrigin.DR_EH;
}
interface MovedParent {
  type: PaxOrigin.MOVED;
}
interface OnlineParent {
  type: PaxOrigin.ONLINE;
}

export enum PaxOrigin {
  AT_BD = 'atBd',
  DR_EH = 'drEh',
  MOVED = 'moved',
  ONLINE = 'online',
  PAX = 'pax'
}

export enum ChallengeMetric {
  BDS = 'bds',
  UNIQUE_AOS = 'uniqueAos',
  QS = 'qs',
  DOUBLE_DOWNS = 'doubleDowns'
}

export interface Challenge {
  id?: string;
  name: string;
  description: string;
  startDate: string;  // YYYY-MM-DD format
  endDate: string;    // YYYY-MM-DD format
  metrics:
      {bds: boolean; uniqueAos: boolean; qs: boolean; doubleDowns: boolean;};
  // A built-in ChallengeMetric, or the id of one of customMetrics
  sortBy: ChallengeMetric|string;
  createdBy: string;   // User email or UID
  createdAt: any;      // Firestore timestamp
  isPrivate: boolean;  // Whether the challenge is private (default: false)
  requireJoining:
      boolean;  // Whether participants must join (default: true). If false,
                // automatically include all PAX with at least one metric > 0
  goals?: {
    bds?: number;
    uniqueAos?: number;
    qs?: number;
    doubleDowns?: number;
  };  // Optional goals for each metric
  // Self-reported metrics (reps, miles, days done...) that PAX log by hand
  customMetrics?: ChallengeCustomMetric[];
  // false keeps the EMOM timer suggestion off the challenge's page. It only
  // ever shows on a challenge with customMetrics (default: true)
  emomTip?: boolean;
}

// 'total' adds up the amounts logged (reps, miles); 'days' counts the days
// that were checked off; 'done' is a one-time yes/no (picked a book), scored
// 1 once any check-in has it and never more
export type ChallengeCustomMetricType = 'total'|'days'|'done';

export interface ChallengeCustomMetric {
  id: string;  // Stable key, never one of the ChallengeMetric values
  name: string;
  type: ChallengeCustomMetricType;
  goal?: number;  // Never set for 'done': its goal is always 1
}

// One check-in: what a PAX did on a day, for one or more custom metrics. A
// PAX can check in several times a day; amounts add up.
export interface ChallengeLog {
  id?: string;
  challengeId: string;
  userId: string;  // Same id as the ChallengeParticipant
  paxName?: string;
  date: string;    // YYYY-MM-DD format, the day the work was done
  // Metric id to amount; 1 for a 'days' or 'done' metric
  values: {[metricId: string]: number};
  note?: string;
  createdBy: string;  // Who posted it: the PAX, or the challenge creator
  createdAt: any;     // Firestore timestamp
  updatedBy?: string;  // Who last edited it, when anyone has
  updatedAt?: any;     // Firestore timestamp
}

export interface ChallengeParticipant {
  id?: string;
  challengeId: string;
  userId: string;    // User email or UID
  paxName?: string;  // PAX name if available
  joinedAt: any;     // Firestore timestamp
}

export interface ChallengeLeaderboardEntry {
  userId: string;
  paxName?: string;
  bds: number;
  uniqueAos: number;
  qs: number;
  doubleDowns: number;
  // Scores on the challenge's custom metrics, by metric id
  custom?: {[metricId: string]: number};
}
/** Which of the three Fs (or service) an event is mostly about. */
export type F3EventCategory = 'fitness'|'fellowship'|'faith'|'service'|'other';

/**
 * Something on the region's calendar that isn't a regular beatdown: a
 * convergence, a CSAUP, a 2nd F lunch, a service project.
 *
 * Times are Boise wall-clock strings rather than timestamps: every event
 * happens here, and a string reads the same on a phone that's travelling.
 */
export interface F3Event {
  id?: string;
  title: string;
  description?: string;
  location?: string;
  /** 'YYYY-MM-DDTHH:mm', or just 'YYYY-MM-DD' for an all-day event. */
  start: string;
  /** Same shape as start. For all-day events this is the last day, inclusive. */
  end?: string;
  allDay?: boolean;
  category?: F3EventCategory;
  /** Sign-up page, preblast, or anywhere else with more detail. */
  link?: string;
  /**
   * Email (or uid) of the PAX who posted it; 'gcal' for imported events,
   * 'anonymous' when the poster wasn't signed in.
   */
  createdBy: string;
  /** F3 name of the PAX who posted it. */
  createdByName?: string;
  createdAt?: any;
  updatedAt?: any;
  /** Set on events brought over from the old Google Calendar. */
  source?: 'gcal';
  /**
   * The poster asked for no "new event" post in Slack's #events, usually
   * because it has been announced there already. The Monday digest still
   * lists it.
   */
  skipSlack?: boolean;
}
