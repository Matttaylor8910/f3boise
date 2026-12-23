/**
 * Whether this year's Beatdown Breakdown is out to the men. While false, the
 * banner stays hidden and this year's page says it isn't ready yet, in every
 * build, local ones included; past years still open. Set to true to work on
 * it locally or to roll it out.
 */
export const BEATDOWN_BREAKDOWN_LIVE = false;

/**
 * The first year told as a story you tap through. Years before it open the
 * original Beatdown Breakdown, kept as it was.
 */
export const BREAKDOWN_STORY_SINCE = 2026;

/**
 * Whether a year's Breakdown is out to every man: any year gone by, and
 * this year from December 20th once it is live. (The story page also lets
 * in the men its feature flag is on for, before that.)
 */
export function breakdownOpen(year: number): boolean {
  const now = new Date();
  const currentYear = now.getFullYear();
  if (year < currentYear) return true;
  if (year > currentYear) return false;
  return BEATDOWN_BREAKDOWN_LIVE && now.getMonth() === 11 &&
      now.getDate() >= 20;
}
