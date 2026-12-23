import type {Response} from "express";
import * as functionsV1 from "firebase-functions/v1";
import type {Request} from "firebase-functions/v1/https";
import {MCP_PATH, publicBase} from "./config";
import {verifyAccessToken} from "./oauth";
import {allTools, toolsFor, whyReadOnly} from "./tools";
import {Principal, ToolDef, ToolError} from "./types";

/**
 * MCP over Streamable HTTP, the stateless kind: each POST carries one
 * JSON-RPC message (or a batch), the answer is plain JSON, and there is no
 * session or event stream to keep alive. Enough for a server of tools, and
 * it suits a function that sleeps between calls.
 *
 * Spec: modelcontextprotocol.io/specification/2025-06-18/basic/transports
 */

const SERVER_NAME = "f3boise";
const SERVER_VERSION = "1.0.0";
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS = "F3 Boise is a region of F3, a free men's workout " +
"group. This server reads the same stats as f3boise.com: AOs (workout " +
"locations), PAX (the men, by F3 name), backblasts (the write-up of a " +
`beatdown) and the Q line-up (who leads which workout).
Names are F3 names, matched without regard to case or punctuation. Start ` +
"with list_workouts for the AOs, search_pax for a man, and list_backblasts " +
"for what happened. Dates are YYYY-MM-DD in Boise time. Never ask for or " +
`guess at a man's email or phone number: they are not available.
Tools that change things post to the real Slack and the real stats. Say ` +
"what you are about to do and get a yes first.";

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: {[key: string]: unknown};
}

interface RpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {code: number; message: string};
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/**
 * @param {string|number|null} id The request's id
 * @param {unknown} result The answer
 * @return {RpcResponse} A JSON-RPC success
 */
function ok(id: string | number | null, result: unknown): RpcResponse {
  return {jsonrpc: "2.0", id, result};
}

/**
 * @param {string|number|null} id The request's id
 * @param {number} code The JSON-RPC error code
 * @param {string} message What went wrong
 * @return {RpcResponse} A JSON-RPC error
 */
function fail(
  id: string | number | null, code: number, message: string): RpcResponse {
  return {jsonrpc: "2.0", id, error: {code, message}};
}

/**
 * Send the 401 that tells a client where to find the OAuth metadata.
 * @param {Request} req The request
 * @param {Response} res The response
 * @param {boolean} hadToken Whether a bad token was sent
 */
function unauthorized(req: Request, res: Response, hadToken: boolean): void {
  const metadata = `${publicBase(req)}/.well-known/oauth-protected-resource`;
  const parts = [`Bearer resource_metadata="${metadata}"`];
  if (hadToken) {
    parts.push(
      "error=\"invalid_token\"",
      "error_description=\"The access token is invalid or expired\"");
  }
  res.status(401).set("WWW-Authenticate", parts.join(", "))
    .set("Cache-Control", "no-store")
    .json({error: "unauthorized"});
}

/**
 * @param {ToolDef} tool A tool
 * @return {object} How the tool is listed
 */
function descriptor(tool: ToolDef): object {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      title: tool.name.replace(/_/g, " "),
      readOnlyHint: tool.scope === "read",
      destructiveHint: false,
      idempotentHint: tool.scope === "read",
      // Writes reach out to Slack and Nation
      openWorldHint: tool.scope === "write",
    },
  };
}

/**
 * @param {string} text What to say
 * @return {object} A tool result that is an error the model can read
 */
function toolError(text: string): object {
  return {isError: true, content: [{type: "text", text}]};
}

/**
 * @param {Principal} who Who is calling
 * @param {string} name The tool
 * @param {unknown} args Its arguments
 * @return {Promise<object>} The tool result
 */
async function callTool(
  who: Principal, name: string, args: unknown): Promise<object> {
  const tool = allTools().find((t) => t.name === name);
  if (!tool) {
    return toolError(
      `Unknown tool "${name}". Call tools/list for what is available.`);
  }
  if (!toolsFor(who).includes(tool)) return toolError(whyReadOnly(who));
  const input = args && typeof args === "object" ?
    args as {[key: string]: unknown} : {};
  const startedAt = Date.now();
  try {
    const result = await tool.run(input, who);
    functionsV1.logger.info(
      `[mcp] ${who.name} ${name} ok in ${Date.now() - startedAt}ms`);
    const text = typeof result === "string" ?
      result : JSON.stringify(result, null, 2);
    const response: {[key: string]: unknown} = {
      content: [{type: "text", text}],
    };
    if (result && typeof result === "object" && !Array.isArray(result)) {
      response["structuredContent"] = result;
    }
    return response;
  } catch (e) {
    if (e instanceof ToolError) {
      functionsV1.logger.info(`[mcp] ${who.name} ${name}: ${e.message}`);
      return toolError(e.message);
    }
    functionsV1.logger.error(`[mcp] ${who.name} ${name} failed`, e);
    return toolError(`Something broke running ${name}. Try again.`);
  }
}

/**
 * @param {Principal} who Who is calling
 * @param {RpcRequest} message One JSON-RPC message
 * @return {Promise<RpcResponse|null>} The answer, or null for a notification
 */
async function handleMessage(
  who: Principal, message: RpcRequest): Promise<RpcResponse | null> {
  const id = message.id ?? null;
  const notification = message.id === undefined || message.id === null;
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return notification ? null : fail(id, INVALID_REQUEST, "Invalid request");
  }
  const params = message.params ?? {};

  switch (message.method) {
  case "initialize": {
    const asked = String(params["protocolVersion"] ?? "");
    return ok(id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ?
        asked : PROTOCOL_VERSIONS[0],
      capabilities: {tools: {listChanged: false}},
      serverInfo: {name: SERVER_NAME, version: SERVER_VERSION},
      instructions: INSTRUCTIONS,
    });
  }
  case "ping":
    return ok(id, {});
  case "tools/list":
    return ok(id, {tools: toolsFor(who).map(descriptor)});
  case "tools/call":
    if (typeof params["name"] !== "string") {
      return fail(id, INVALID_PARAMS, "tools/call needs a tool name");
    }
    return ok(id, await callTool(who, params["name"], params["arguments"]));
  default:
    if (notification || message.method.startsWith("notifications/")) {
      return null;
    }
    return fail(id, METHOD_NOT_FOUND, `Not supported: ${message.method}`);
  }
}

/**
 * POST /api/mcp
 * @param {Request} req The request
 * @param {Response} res The response
 */
export async function handleMcpPost(
  req: Request, res: Response): Promise<void> {
  const header = req.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const who = match ? await verifyAccessToken(match[1].trim()) : null;
  if (!who) {
    unauthorized(req, res, !!match);
    return;
  }

  let body: unknown = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      res.status(400).json(fail(null, PARSE_ERROR, "Not valid JSON"));
      return;
    }
  }
  if (!body || typeof body !== "object") {
    res.status(400).json(fail(null, INVALID_REQUEST, "Expected JSON-RPC"));
    return;
  }
  const batch = Array.isArray(body);
  const messages = (batch ? body : [body]) as RpcRequest[];
  if (!messages.length || messages.length > 20) {
    res.status(400).json(fail(null, INVALID_REQUEST, "Send 1 to 20 messages"));
    return;
  }

  const responses: RpcResponse[] = [];
  for (const message of messages) {
    try {
      const response = await handleMessage(who, message);
      if (response) responses.push(response);
    } catch (e) {
      functionsV1.logger.error("[mcp] unhandled", e);
      responses.push(
        fail(message?.id ?? null, INTERNAL_ERROR, "Internal error"));
    }
  }
  res.set("Cache-Control", "no-store");
  if (!responses.length) {
    res.status(202).end();
    return;
  }
  res.status(200).json(batch ? responses : responses[0]);
}

/**
 * No server-sent stream here: GET and DELETE are not part of the stateless
 * flavour.
 * @param {Request} _req The request
 * @param {Response} res The response
 */
export function handleMcpOther(_req: Request, res: Response): void {
  res.status(405).set("Allow", "POST")
    .json({error: "method_not_allowed", error_description:
      `POST JSON-RPC to ${MCP_PATH}`});
}
