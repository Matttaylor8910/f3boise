/**
 * The first year told as a story you tap through. Years before it open the
 * original Beatdown Breakdown, kept as it was.
 */
export const BREAKDOWN_STORY_SINCE = 2026;

/**
 * Whether a year's Breakdown is out to every man: any year gone by, and
 * this year from December 20th once an admin has switched it on (`live`,
 * from BreakdownLiveService). The story page also lets in the men its
 * feature flag is on for, before that.
 */
export function breakdownOpen(year: number, live: boolean): boolean {
  const now = new Date();
  const currentYear = now.getFullYear();
  if (year < currentYear) return true;
  if (year > currentYear) return false;
  return live && now.getMonth() === 11 &&
      now.getDate() >= 20;
}
