import * as crypto from "crypto";
import type {Response} from "express";
import * as admin from "firebase-admin";
import * as functionsV1 from "firebase-functions/v1";
import type {Request} from "firebase-functions/v1/https";
import {BOOTSTRAP_ADMIN, nameKey, rolesOf} from "../invites";
import {
  ACCESS_TOKEN_TTL_MS, AUTH_CODE_TTL_MS, MCP_PATH, OAUTH_PATH, publicBase,
  REFRESH_REUSE_GRACE_MS, REFRESH_TOKEN_TTL_MS, SCOPES,
} from "./config";
import {renderConsentPage, renderMessagePage} from "./consent-page";
import {roster} from "./stinger";
import {Principal} from "./types";

/**
 * A small OAuth 2.1 server, so Claude, ChatGPT, Cursor and any other MCP
 * client can connect as one particular man.
 *
 *  - Clients register themselves (RFC 7591): public clients only, PKCE S256
 *    required.
 *  - The consent page signs him in with Firebase Auth, the way the app does:
 *    a text code to his phone. It posts the ID token back, we verify it, work
 *    out who he is, and mint a short-lived code.
 *  - Tokens are random strings kept by SHA-256 hash in Firestore, so reading
 *    the database never yields a usable token, and revoking is a delete.
 *    Access tokens last an hour, refresh tokens 30 days and rotate on use.
 *
 * Collections (server only: firestore.rules denies clients by default):
 *   mcpOAuthClients/{clientId}
 *   mcpOAuthCodes/{sha256(code)}
 *   mcpOAuthTokens/{sha256(token)}
 */

const CLIENTS = "mcpOAuthClients";
const CODES = "mcpOAuthCodes";
const TOKENS = "mcpOAuthTokens";

interface ClientDoc {
  clientName: string;
  redirectUris: string[];
  createdAtMillis: number;
}

interface CodeDoc {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  uid: string;
  scope: string;
  resource: string;
  expiresAtMillis: number;
}

interface TokenDoc {
  kind: "access" | "refresh";
  clientId: string;
  uid: string;
  scope: string;
  expiresAtMillis: number;
  createdAtMillis: number;
  /** Ties an access token to the refresh token that produced it. */
  familyId: string;
}

type Body = {[key: string]: unknown};

/** @return {FirebaseFirestore.Firestore} The database */
function db(): FirebaseFirestore.Firestore {
  return admin.firestore();
}

/**
 * @param {string} value Anything
 * @return {string} Its SHA-256, in hex
 */
function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/**
 * @param {string} prefix What the token starts with
 * @return {string} A new unguessable token
 */
function randomToken(prefix: string): string {
  return prefix + crypto.randomBytes(32).toString("base64url");
}

/**
 * @param {unknown} value Anything
 * @return {string} The value if it is a string, else ""
 */
function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * @param {Response} res The response
 * @param {number} status The HTTP status
 * @param {string} error The OAuth error code
 * @param {string} description What to tell the client
 */
function oauthError(
  res: Response, status: number, error: string, description: string): void {
  res.status(status).set("Cache-Control", "no-store")
    .json({error, error_description: description});
}

/**
 * @param {string} uri A redirect URI a client wants to register
 * @return {boolean} True for https, or http on this machine
 */
function isAllowedRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol === "https:") return true;
    // Local tools (the inspector, CLI clients) register loopback addresses
    return parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- identity

interface Who {
  email: string;
  name: string;
  isAdmin: boolean;
}

const WHO_TTL_MS = 60 * 1000;
const whoCache = new Map<string, {at: number; who: Who | null}>();

/**
 * Who a Firebase account is, as far as this server cares: a man who is in.
 * That is a man with the `member` claim an invite gives, or one whose
 * confirmed email is on the Slack roster. A phone that signed in and was
 * tied to nobody is not in, and can connect nothing.
 *
 * Admin is recomputed every minute from the roles on his profile, so taking
 * the role away takes the write tools away.
 * @param {string} uid The account
 * @return {Promise<Who|null>} The man, or null when he isn't in
 */
export async function identify(uid: string): Promise<Who | null> {
  const held = whoCache.get(uid);
  if (held && Date.now() - held.at < WHO_TTL_MS) return held.who;

  let who: Who | null = null;
  try {
    const user = await admin.auth().getUser(uid);
    const email = user.emailVerified ?
      (user.email ?? "").toLowerCase().trim() : "";
    const claims = user.customClaims ?? {};
    let name = "";
    if (claims["member"] === true && claims["pax"]) {
      name = String(claims["pax"]);
    } else if (email) {
      const man = (await roster()).find(
        (p) => (p.email ?? "").toLowerCase().trim() === email);
      name = man?.name ?? "";
    }
    if (name) {
      const isAdmin = email === BOOTSTRAP_ADMIN ||
        (await rolesOf(uid)).includes("admin");
      who = {email, name, isAdmin};
    }
  } catch (e) {
    if ((e as {code?: string}).code !== "auth/user-not-found") throw e;
  }
  whoCache.set(uid, {at: Date.now(), who});
  return who;
}

/**
 * @param {string} left One name
 * @param {string} right Another
 * @return {boolean} Whether they are the same man's name
 */
export function sameName(left: string, right: string): boolean {
  return nameKey(left) === nameKey(right);
}

// ---------------------------------------------------------------- metadata

/**
 * @param {string} base The origin clients reached us on
 * @return {object} RFC 8414 authorization server metadata
 */
export function authorizationServerMetadata(base: string): object {
  return {
    issuer: base,
    authorization_endpoint: `${base}${OAUTH_PATH}/authorize`,
    token_endpoint: `${base}${OAUTH_PATH}/token`,
    registration_endpoint: `${base}${OAUTH_PATH}/register`,
    revocation_endpoint: `${base}${OAUTH_PATH}/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: SCOPES,
    service_documentation: `${base}/mcp`,
  };
}

/**
 * @param {string} base The origin clients reached us on
 * @return {object} RFC 9728 protected resource metadata
 */
export function protectedResourceMetadata(base: string): object {
  return {
    resource: `${base}${MCP_PATH}`,
    authorization_servers: [base],
    scopes_supported: SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "F3 Boise MCP",
  };
}

// ------------------------------------------------------------ registration

/**
 * @param {Request} req The request
 * @param {Response} res The response
 */
export async function handleRegister(
  req: Request, res: Response): Promise<void> {
  const body: Body = req.body && typeof req.body === "object" ? req.body : {};
  const redirectUris = body["redirect_uris"];
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 ||
      redirectUris.length > 10 ||
      !redirectUris.every((u) => typeof u === "string" &&
        isAllowedRedirectUri(u))) {
    oauthError(
      res, 400, "invalid_redirect_uri",
      "redirect_uris must be a list of https (or loopback http) URLs");
    return;
  }
  const method = str(body["token_endpoint_auth_method"]) || "none";
  if (method !== "none") {
    oauthError(
      res, 400, "invalid_client_metadata",
      "Only public clients (token_endpoint_auth_method \"none\") are served");
    return;
  }
  const clientName = (str(body["client_name"]) || "MCP client").slice(0, 120);
  const clientId = randomToken("f3b_mcp_client_");
  const doc: ClientDoc = {
    clientName,
    redirectUris: redirectUris as string[],
    createdAtMillis: Date.now(),
  };
  await db().collection(CLIENTS).doc(clientId).set(doc);
  functionsV1.logger.info(`[mcp-oauth] registered "${clientName}"`);
  res.status(201).set("Cache-Control", "no-store").json({
    client_id: clientId,
    client_id_issued_at: Math.floor(doc.createdAtMillis / 1000),
    client_name: clientName,
    redirect_uris: doc.redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: SCOPES.join(" "),
  });
}

/**
 * @param {string} clientId A registered client's id
 * @return {Promise<ClientDoc|null>} The client, or null
 */
async function getClient(clientId: string): Promise<ClientDoc | null> {
  if (!clientId) return null;
  const snap = await db().collection(CLIENTS).doc(clientId).get();
  return snap.exists ? (snap.data() as ClientDoc) : null;
}

// --------------------------------------------------------------- authorize

interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  resource: string;
}

/**
 * @param {Body} source The query or the form
 * @return {AuthorizeRequest} The parts of an authorization request
 */
function readAuthorizeRequest(source: Body): AuthorizeRequest {
  return {
    clientId: str(source["client_id"]),
    redirectUri: str(source["redirect_uri"]),
    state: str(source["state"]),
    codeChallenge: str(source["code_challenge"]),
    codeChallengeMethod: str(source["code_challenge_method"]) || "plain",
    scope: str(source["scope"]),
    resource: str(source["resource"]),
  };
}

/**
 * @param {Response} res The response
 * @param {string} redirectUri Where the client wants to be sent back
 * @param {object} params What to put on its query
 */
function redirectWithParams(
  res: Response, redirectUri: string, params: {[key: string]: string}): void {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value) url.searchParams.set(key, value);
  }
  res.set("Cache-Control", "no-store").redirect(302, url.toString());
}

/**
 * Check the parts of a request that decide whether we may redirect to the
 * client at all. Writes a plain error page and returns null when not.
 * @param {AuthorizeRequest} request What the client asked for
 * @param {Response} res The response
 * @return {Promise<ClientDoc|null>} The client
 */
async function validateClient(
  request: AuthorizeRequest, res: Response): Promise<ClientDoc | null> {
  const client = await getClient(request.clientId);
  if (!client) {
    res.status(400).send(renderMessagePage(
      "Unknown app", "This app isn't registered with F3 Boise."));
    return null;
  }
  if (!client.redirectUris.includes(request.redirectUri)) {
    res.status(400).send(renderMessagePage(
      "Wrong address",
      "That address isn't the one this app registered with F3 Boise."));
    return null;
  }
  return client;
}

/**
 * The consent page.
 * @param {Request} req The request
 * @param {Response} res The response
 */
export async function handleAuthorizeGet(
  req: Request, res: Response): Promise<void> {
  const request = readAuthorizeRequest(req.query as Body);
  const client = await validateClient(request, res);
  if (!client) return;

  if (str(req.query["response_type"]) !== "code") {
    redirectWithParams(res, request.redirectUri, {
      error: "unsupported_response_type",
      error_description: "Only response_type=code is supported",
      state: request.state,
    });
    return;
  }
  if (!request.codeChallenge || request.codeChallengeMethod !== "S256") {
    redirectWithParams(res, request.redirectUri, {
      error: "invalid_request",
      error_description: "PKCE with code_challenge_method=S256 is required",
      state: request.state,
    });
    return;
  }

  const base = publicBase(req);
  res.set("Cache-Control", "no-store").type("html").send(renderConsentPage({
    clientName: client.clientName,
    clientId: request.clientId,
    redirectUri: request.redirectUri,
    state: request.state,
    codeChallenge: request.codeChallenge,
    codeChallengeMethod: request.codeChallengeMethod,
    wantsWrite: request.scope.split(/[\s+]+/).includes("write") ||
      !request.scope,
    resource: request.resource,
    postUrl: `${base}${OAUTH_PATH}/authorize`,
    whoUrl: `${base}${OAUTH_PATH}/who`,
  }));
}

/**
 * Tell the consent page who has just signed in, so it can say so and offer
 * "make changes" only to an admin. Takes the ID token, answers with a name.
 * @param {Request} req The request
 * @param {Response} res The response
 */
export async function handleWho(req: Request, res: Response): Promise<void> {
  const body: Body = req.body && typeof req.body === "object" ? req.body : {};
  res.set("Cache-Control", "no-store");
  try {
    const decoded = await admin.auth().verifyIdToken(str(body["id_token"]));
    const who = await identify(decoded.uid);
    if (!who) {
      res.json({member: false});
      return;
    }
    res.json({member: true, name: who.name, isAdmin: who.isAdmin});
  } catch {
    res.status(401).json({error: "sign_in_expired"});
  }
}

/**
 * The man said yes or no on the consent page.
 * @param {Request} req The request
 * @param {Response} res The response
 */
export async function handleAuthorizePost(
  req: Request, res: Response): Promise<void> {
  const body: Body = req.body && typeof req.body === "object" ? req.body : {};
  const request = readAuthorizeRequest(body);
  const client = await validateClient(request, res);
  if (!client) return;

  if (str(body["decision"]) !== "allow") {
    redirectWithParams(res, request.redirectUri, {
      error: "access_denied",
      error_description: "The user declined the connection",
      state: request.state,
    });
    return;
  }

  let decoded: admin.auth.DecodedIdToken;
  try {
    decoded = await admin.auth().verifyIdToken(str(body["id_token"]), true);
  } catch (e) {
    functionsV1.logger.warn("[mcp-oauth] rejected an id token", e);
    res.status(401).send(renderMessagePage(
      "Sign-in expired", "Go back and sign in again."));
    return;
  }
  whoCache.delete(decoded.uid);
  const who = await identify(decoded.uid);
  if (!who) {
    res.status(403).send(renderMessagePage(
      "You're not in yet",
      "That number isn't tied to a PAX. Ask a man who is already in the app " +
      "to add your number, then try again."));
    return;
  }

  // Writing is for admins, and only if he ticked the box
  const scopes = ["read"];
  if (body["scope_write"] === "on" && who.isAdmin) scopes.push("write");

  const code = randomToken("f3b_mcp_code_");
  const codeDoc: CodeDoc = {
    clientId: request.clientId,
    redirectUri: request.redirectUri,
    codeChallenge: request.codeChallenge,
    uid: decoded.uid,
    scope: scopes.join(" "),
    resource: request.resource,
    expiresAtMillis: Date.now() + AUTH_CODE_TTL_MS,
  };
  await db().collection(CODES).doc(sha256(code)).set(codeDoc);
  functionsV1.logger.info(
    `[mcp-oauth] ${who.name} let "${client.clientName}" in (${codeDoc.scope})`);
  redirectWithParams(res, request.redirectUri, {code, state: request.state});
}

// ------------------------------------------------------------------- token

/**
 * @param {object} source Whose tokens, and what they may do
 * @param {string} familyId The refresh lineage they belong to
 * @return {Promise<object>} The new access and refresh tokens
 */
async function issueTokens(
  source: Pick<TokenDoc, "clientId" | "uid" | "scope">, familyId: string,
): Promise<{access: string; refresh: string}> {
  const now = Date.now();
  const access = randomToken("f3b_mcp_at_");
  const refresh = randomToken("f3b_mcp_rt_");
  const base = {...source, familyId, createdAtMillis: now};
  const batch = db().batch();
  batch.set(db().collection(TOKENS).doc(sha256(access)), {
    ...base, kind: "access", expiresAtMillis: now + ACCESS_TOKEN_TTL_MS,
  } as TokenDoc);
  batch.set(db().collection(TOKENS).doc(sha256(refresh)), {
    ...base, kind: "refresh", expiresAtMillis: now + REFRESH_TOKEN_TTL_MS,
  } as TokenDoc);
  await batch.commit();
  return {access, refresh};
}

/**
 * @param {Response} res The response
 * @param {object} tokens What was issued
 * @param {string} scope What it allows
 */
function tokenResponse(
  res: Response, tokens: {access: string; refresh: string}, scope: string,
): void {
  res.set("Cache-Control", "no-store").set("Pragma", "no-cache").json({
    access_token: tokens.access,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: tokens.refresh,
    scope,
  });
}

/**
 * @param {Request} req The request
 * @param {Response} res The response
 */
export async function handleToken(
  req: Request, res: Response): Promise<void> {
  const body: Body = req.body && typeof req.body === "object" ? req.body : {};
  const grantType = str(body["grant_type"]);
  const clientId = str(body["client_id"]);

  if (grantType === "authorization_code") {
    const code = str(body["code"]);
    const verifier = str(body["code_verifier"]);
    const redirectUri = str(body["redirect_uri"]);
    if (!code || !verifier || !clientId) {
      oauthError(
        res, 400, "invalid_request",
        "code, code_verifier and client_id are required");
      return;
    }
    const codeRef = db().collection(CODES).doc(sha256(code));
    const codeSnap = await codeRef.get();
    const codeDoc = codeSnap.data() as CodeDoc | undefined;
    // Single use: gone before any other check, so a replay can never work
    if (codeSnap.exists) await codeRef.delete();
    if (!codeDoc || codeDoc.expiresAtMillis < Date.now()) {
      oauthError(
        res, 400, "invalid_grant", "Authorization code is invalid or expired");
      return;
    }
    if (codeDoc.clientId !== clientId) {
      oauthError(
        res, 400, "invalid_grant",
        "Authorization code was issued to a different client");
      return;
    }
    if (redirectUri && redirectUri !== codeDoc.redirectUri) {
      oauthError(
        res, 400, "invalid_grant",
        "redirect_uri does not match the authorization request");
      return;
    }
    const challenge = crypto.createHash("sha256").update(verifier)
      .digest("base64url");
    if (challenge !== codeDoc.codeChallenge) {
      oauthError(res, 400, "invalid_grant", "PKCE verification failed");
      return;
    }
    const tokens = await issueTokens(codeDoc, randomToken("fam_"));
    tokenResponse(res, tokens, codeDoc.scope);
    return;
  }

  if (grantType === "refresh_token") {
    const refresh = str(body["refresh_token"]);
    if (!refresh) {
      oauthError(res, 400, "invalid_request", "refresh_token is required");
      return;
    }
    const ref = db().collection(TOKENS).doc(sha256(refresh));
    const doc = (await ref.get()).data() as TokenDoc | undefined;
    if (!doc || doc.kind !== "refresh" || doc.expiresAtMillis < Date.now()) {
      oauthError(
        res, 400, "invalid_grant", "Refresh token is invalid or expired");
      return;
    }
    if (clientId && clientId !== doc.clientId) {
      oauthError(
        res, 400, "invalid_grant", "Refresh token belongs to a different app");
      return;
    }
    // He has to still be in
    if (!(await identify(doc.uid))) {
      await ref.delete();
      oauthError(res, 400, "invalid_grant", "This account is no longer in");
      return;
    }
    // Rotate: the old one stops working shortly (see REFRESH_REUSE_GRACE_MS)
    const graceEnds = Date.now() + REFRESH_REUSE_GRACE_MS;
    if (doc.expiresAtMillis > graceEnds) {
      await ref.update({expiresAtMillis: graceEnds});
    }
    const tokens = await issueTokens(doc, doc.familyId);
    tokenResponse(res, tokens, doc.scope);
    return;
  }

  oauthError(
    res, 400, "unsupported_grant_type",
    "Use authorization_code or refresh_token");
}

/**
 * Revoke a token, and with it the whole pair.
 * @param {Request} req The request
 * @param {Response} res The response
 */
export async function handleRevoke(
  req: Request, res: Response): Promise<void> {
  const body: Body = req.body && typeof req.body === "object" ? req.body : {};
  const token = str(body["token"]);
  if (token) {
    const doc = (await db().collection(TOKENS).doc(sha256(token)).get())
      .data() as TokenDoc | undefined;
    if (doc) {
      const family = await db().collection(TOKENS)
        .where("familyId", "==", doc.familyId).get();
      const batch = db().batch();
      family.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  }
  // RFC 7009: always 200, even for a token nobody knows
  res.status(200).set("Cache-Control", "no-store").end();
}

// ------------------------------------------------------------ bearer lookup

/**
 * @param {string} token A bearer token
 * @return {Promise<Principal|null>} Who it belongs to, or null when it is
 *     unknown, expired, or its man is no longer in
 */
export async function verifyAccessToken(
  token: string): Promise<Principal | null> {
  if (!token.startsWith("f3b_mcp_at_")) return null;
  const doc = (await db().collection(TOKENS).doc(sha256(token)).get())
    .data() as TokenDoc | undefined;
  if (!doc || doc.kind !== "access" || doc.expiresAtMillis < Date.now()) {
    return null;
  }
  const [who, client] = await Promise.all([
    identify(doc.uid), getClient(doc.clientId),
  ]);
  if (!who) return null;
  // Write needs both what he allowed and the role he holds right now
  const scopes = doc.scope.split(" ").filter(Boolean)
    .filter((s) => s !== "write" || who.isAdmin);
  return {
    uid: doc.uid,
    email: who.email,
    name: who.name,
    isAdmin: who.isAdmin,
    scopes,
    clientId: doc.clientId,
    clientName: client?.clientName ?? "MCP client",
  };
}

/**
 * Delete expired codes and tokens. Called now and then from the token
 * endpoint, so the collections don't grow forever without a scheduled job.
 */
export async function sweepExpired(): Promise<void> {
  const now = Date.now();
  for (const name of [CODES, TOKENS]) {
    const snap = await db().collection(name)
      .where("expiresAtMillis", "<", now).limit(200).get();
    if (snap.empty) continue;
    const batch = db().batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    functionsV1.logger.info(`[mcp-oauth] swept ${snap.size} from ${name}`);
  }
}
