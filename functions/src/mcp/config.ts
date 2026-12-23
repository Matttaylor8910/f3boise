import type {Request} from "firebase-functions/v1/https";

/**
 * Where the MCP endpoint and its OAuth routes live. Hosting rewrites
 * /api/mcp/** and /.well-known/oauth-* to the `mcp` function (see
 * firebase.json), so they sit on f3boise.com next to the app. The page at
 * /mcp is the app's own: the how-to for connecting.
 */
export const MCP_PATH = "/api/mcp";
export const OAUTH_PATH = `${MCP_PATH}/oauth`;

export const SCOPES = ["read", "write"];

export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const AUTH_CODE_TTL_MS = 10 * 60 * 1000;
/**
 * A refresh token keeps working this long after it has been exchanged, so a
 * client that refreshes twice at once, or retries a lost answer, is not told
 * to sign in again while its other copy still works.
 */
export const REFRESH_REUSE_GRACE_MS = 2 * 60 * 1000;

/**
 * The web config the consent page signs a man in with. The key is a public
 * identifier: it ships in the app's own bundle.
 */
export const FIREBASE_WEB_CONFIG = {
  apiKey: "AIzaSyDsne6grJrGz_gvEPxsY9WKgBetH4bnaHY",
  authDomain: "f3-boise.firebaseapp.com",
  projectId: "f3-boise",
  appId: "1:443035715318:web:e6880bca9859eb26380ed7",
};

export const SITE_ORIGIN = "https://f3boise.com";
/** Hosts this function answers to; anything else is treated as the site. */
const OWN_HOSTS = new Set([
  "f3boise.com", "www.f3boise.com", "f3-boise.web.app",
  "f3-boise.firebaseapp.com",
]);

/**
 * The origin the client reached us on. Only our own hosts are believed, so
 * a forged Host header can't point the OAuth metadata somewhere else.
 * @param {Request} req The request
 * @return {string} An origin with no trailing slash
 */
export function publicBase(req: Request): string {
  const forwarded = req.get("x-forwarded-host") || req.get("host") || "";
  const host = forwarded.split(",")[0].trim().toLowerCase();
  return OWN_HOSTS.has(host) ? `https://${host}` : SITE_ORIGIN;
}
