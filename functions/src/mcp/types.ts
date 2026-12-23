/**
 * Who is calling the MCP server, worked out from the bearer token on every
 * request, so a man who loses his admin role loses his write tools at once
 * rather than when his token expires.
 */
export interface Principal {
  uid: string;
  email: string;
  /** His F3 name. */
  name: string;
  isAdmin: boolean;
  /** What he allowed on the consent page: "read" and maybe "write". */
  scopes: string[];
  clientId: string;
  clientName: string;
}

export type ToolScope = "read" | "write";

export interface JsonSchema {
  type: "object";
  properties: {[key: string]: unknown};
  required?: string[];
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  /** A write tool needs the write scope, and an admin behind it. */
  scope: ToolScope;
  run(args: {[key: string]: unknown}, who: Principal): Promise<unknown>;
}

/**
 * A failure the model should read as plain words: bad input, nothing found,
 * not allowed. Anything else thrown is reported as an internal error.
 */
export class ToolError extends Error {
  /** @param {string} message What went wrong, for the model */
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}
