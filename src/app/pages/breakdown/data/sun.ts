/**
 * Sunrise for the Treasure Valley, worked out on the device: the Breakdown
 * sets every beatdown against it, and it isn't worth a network call.
 *
 * NOAA's general solar position equations, good to about a minute:
 * https://gml.noaa.gov/grad/solcalc/solareqns.PDF
 */

/** Roughly the middle of the valley's AOs. */
export const VALLEY = {lat: 43.615, lng: -116.35};

const RAD = Math.PI / 180;
/** Sun's centre this far below the horizon at sunrise: refraction and disc. */
const ZENITH = 90.833 * RAD;

/**
 * Sunrise in minutes after midnight, Boise wall-clock (Mountain time with
 * daylight saving).
 * @param dayOfYear 0 for January 1st
 */
export function sunriseMinutes(year: number, dayOfYear: number): number {
  const days = isLeap(year) ? 366 : 365;
  const gamma = (2 * Math.PI / days) * dayOfYear;
  const eqTime = 229.18 *
      (0.000075 + 0.001868 * Math.cos(gamma) - 0.032077 * Math.sin(gamma) -
       0.014615 * Math.cos(2 * gamma) - 0.040849 * Math.sin(2 * gamma));
  const decl = 0.006918 - 0.399912 * Math.cos(gamma) +
      0.070257 * Math.sin(gamma) - 0.006758 * Math.cos(2 * gamma) +
      0.000907 * Math.sin(2 * gamma) - 0.002697 * Math.cos(3 * gamma) +
      0.00148 * Math.sin(3 * gamma);
  const lat = VALLEY.lat * RAD;
  const hourAngle = Math.acos(
      Math.cos(ZENITH) / (Math.cos(lat) * Math.cos(decl)) -
      Math.tan(lat) * Math.tan(decl));
  const utcMinutes = 720 - 4 * (VALLEY.lng + hourAngle / RAD) - eqTime;
  const offset = isDaylightTime(year, dayOfYear) ? -360 : -420;
  return Math.round(utcMinutes + offset);
}

export function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Whether Boise is on daylight time that morning: from the second Sunday of
 * March up to the first Sunday of November. The change is at 2 AM, so the
 * morning of the change itself is already on the new time.
 */
export function isDaylightTime(year: number, dayOfYear: number): boolean {
  const start = nthSunday(year, 2, 2);
  const end = nthSunday(year, 10, 1);
  return dayOfYear >= start && dayOfYear < end;
}

/** dayOfYear of the nth Sunday of a month (0 for January). */
function nthSunday(year: number, month: number, n: number): number {
  const first = new Date(Date.UTC(year, month, 1));
  const firstSunday = 1 + (7 - first.getUTCDay()) % 7;
  const date = Date.UTC(year, month, firstSunday + 7 * (n - 1));
  return Math.round((date - Date.UTC(year, 0, 1)) / 86_400_000);
}

/** "5:15 AM" */
export function clockLabel(minutes: number): string {
  const total = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(total / 60);
  const minute = total % 60;
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${minute < 10 ? '0' : ''}${minute} ${
      hour < 12 ? 'AM' : 'PM'}`;
}
