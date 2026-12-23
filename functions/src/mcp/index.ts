import type {Response} from "express";
import * as functionsV1 from "firebase-functions/v1";
import type {Request} from "firebase-functions/v1/https";
import {NATION_SECRET} from "../nation-sync";
import {STINGER_SECRET} from "../backblast-edit";
import {OAUTH_PATH, MCP_PATH, publicBase} from "./config";
import {
  authorizationServerMetadata, handleAuthorizeGet, handleAuthorizePost,
  handleRegister, handleRevoke, handleToken, handleWho,
  protectedResourceMetadata, sweepExpired,
} from "./oauth";
import {handleMcpOther, handleMcpPost} from "./protocol";

/**
 * The F3 Boise MCP server: lets a man point Claude, ChatGPT, Cursor or any
 * other MCP client at f3boise.com and ask questions of the stats, signing in
 * with his phone like he does in the app. Admins can make changes too.
 *
 * Hosting rewrites send these here (see firebase.json):
 *   /api/mcp, /api/mcp/oauth/*           the endpoint and its OAuth server
 *   /.well-known/oauth-*                 OAuth discovery, from the origin root
 * The how-to for people is the app's /mcp page.
 */

type Handler = (req: Request, res: Response) => Promise<void> | void;

/**
 * MCP clients that run in a browser (the inspector, web chat apps) need
 * CORS. Tokens go in a header, never a cookie, so any origin is safe.
 * @param {Response} res The response
 */
function cors(res: Response): void {
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Headers",
    "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id");
  res.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.set("Access-Control-Expose-Headers", "WWW-Authenticate");
}

const ROUTES: {[route: string]: Handler} = {
  [`POST ${MCP_PATH}`]: handleMcpPost,
  [`GET ${MCP_PATH}`]: handleMcpOther,
  [`DELETE ${MCP_PATH}`]: handleMcpOther,
  [`POST ${OAUTH_PATH}/register`]: handleRegister,
  [`GET ${OAUTH_PATH}/authorize`]: handleAuthorizeGet,
  [`POST ${OAUTH_PATH}/authorize`]: handleAuthorizePost,
  [`POST ${OAUTH_PATH}/who`]: handleWho,
  [`POST ${OAUTH_PATH}/token`]: async (req, res) => {
    await handleToken(req, res);
    // Now and then tidy up what has expired, without making anyone wait
    if (Math.random() < 0.05) {
      sweepExpired().catch((e) => functionsV1.logger.error("sweep failed", e));
    }
  },
  [`POST ${OAUTH_PATH}/revoke`]: handleRevoke,
};

export const mcp = functionsV1
  .runWith({
    secrets: [NATION_SECRET, STINGER_SECRET],
    timeoutSeconds: 120,
    memory: "512MB",
    maxInstances: 10,
  })
  .https.onRequest(async (req, res) => {
    const path = req.path.replace(/\/+$/, "") || "/";
    const isPage = path === `${OAUTH_PATH}/authorize` && req.method === "GET";
    if (!isPage) cors(res);
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }

    try {
      if (req.method === "GET" &&
          path.startsWith("/.well-known/oauth-authorization-server")) {
        res.set("Cache-Control", "public, max-age=300")
          .json(authorizationServerMetadata(publicBase(req)));
        return;
      }
      if (req.method === "GET" &&
          path.startsWith("/.well-known/oauth-protected-resource")) {
        res.set("Cache-Control", "public, max-age=300")
          .json(protectedResourceMetadata(publicBase(req)));
        return;
      }
      const handler = ROUTES[`${req.method} ${path}`];
      if (!handler) {
        res.status(404).json({error: "not_found"});
        return;
      }
      await handler(req, res);
    } catch (e) {
      functionsV1.logger.error("[mcp] request failed", e);
      if (!res.headersSent) res.status(500).json({error: "server_error"});
    }
  });
