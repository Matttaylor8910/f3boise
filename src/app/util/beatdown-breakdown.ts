import {environment} from 'src/environments/environment';

/**
 * Whether this year's Beatdown Breakdown is out to the men. While false, the
 * banner stays hidden and this year's page says it isn't ready yet; past
 * years still open. A local dev build (ng serve) always shows it, so it can
 * be worked on before it ships. Set to true to roll it out.
 */
const BEATDOWN_BREAKDOWN_RELEASED = false;

export const BEATDOWN_BREAKDOWN_LIVE =
    BEATDOWN_BREAKDOWN_RELEASED || !environment.production;
