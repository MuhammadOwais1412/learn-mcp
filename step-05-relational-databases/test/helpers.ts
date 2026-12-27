import { env, applyD1Migrations } from "cloudflare:test";
import worker from "../src/index";
import { getAuth } from "../src/auth";
import { withDb } from "../src/db";
import type pg from "pg";
import migrationSql from "../migrations/0001_better_auth_schema.sql?raw";

export const TEST_SECRET = "test-secret-that-is-at-least-32-characters-long";
export const TEST_URL = "https://learn-mcp-step-05.test";
export const RESOURCE = `${TEST_URL}/mcp`;
export const ISSUER = `${TEST_URL}/api/auth`;
export const PROTOCOL_VERSION = "2026-07-28";

export const testEnv: Env = {
  ...env,
  BETTER_AUTH_SECRET: TEST_SECRET,
  BETTER_AUTH_URL: TEST_URL,
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
  DATABASE_URL: __TEST_DATABASE_URL__,
};

const d1Migrations = [
  {
    name: "0001_better_auth_schema.sql",
    queries: migrationSql
      .split(";")
      .map((q) => q.trim())
      .filter(Boolean),
  },
];

export async function ensureAuthSchema(): Promise<void> {
  await applyD1Migrations(env.AUTH_DB, d1Migrations);
}

export interface AuthUserSeed {
  userId: string;
  orgId: string;
  name: string;
  email: string;
  role?: string;
  orgName?: string;
}

export async function seedAuthUser(user: AuthUserSeed): Promise<void> {
  const now = Date.now();
  const role = user.role ?? "admin";
  const orgName = user.orgName ?? `${user.name}'s Workspace`;
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)"
    ).bind(user.userId, user.name, user.email, now, now),
    env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
    ).bind(user.orgId, orgName, `org-${user.orgId}`, now),
    env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
    ).bind(`member_${user.orgId}_${user.userId}`, user.orgId, user.userId, role, now),
  ]);
}

export async function fetchWorker(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch(new Request(`${TEST_URL}${path}`, init), testEnv);
}

export interface McpToolCallResponse {
  jsonrpc: "2.0";
  id: string | null;
  result?: {
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

export interface McpRequestPayload {
  jsonrpc: "2.0";
  id: string;
  method: string;
  params?: Record<string, unknown>;
}

export function parseMcpResponse(contentType: string, body: string): McpToolCallResponse {
  if (contentType.includes("text/event-stream")) {
    const data = body
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    return JSON.parse(data[data.length - 1]) as McpToolCallResponse;
  }
  return JSON.parse(body) as McpToolCallResponse;
}

export async function postMcp(token: string | null, payload: McpRequestPayload): Promise<Response> {
  const params = payload.params ?? {};
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": payload.method,
  };
  if (typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return worker.fetch(
    new Request(RESOURCE, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...payload,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
    testEnv
  );
}

export async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {}
): Promise<McpToolCallResponse> {
  const response = await postMcp(token, {
    jsonrpc: "2.0",
    id: `${name}-${Math.random()}`,
    method: "tools/call",
    params: { name, arguments: args },
  });
  if (response.status !== 200) {
    throw new Error(`Tool ${name} returned ${response.status}: ${await response.text()}`);
  }
  return parseMcpResponse(response.headers.get("content-type") ?? "", await response.text());
}

export interface AccessTokenOptions {
  sub: string;
  orgId?: string;
  azp?: string | null;
  audience?: string;
  expiresAt?: number;
  issuer?: string;
}

export async function mintAccessToken(options: AccessTokenOptions): Promise<string> {
  const auth = getAuth(testEnv);
  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        iat: Math.floor(Date.now() / 1000),
        sub: options.sub,
        iss: options.issuer ?? ISSUER,
        aud: options.audience ?? RESOURCE,
        scope: "openid",
        ...(options.azp === null ? {} : { azp: options.azp ?? "test-mcp-client" }),
        ...(options.orgId === undefined ? {} : { org_id: options.orgId }),
        ...(options.expiresAt === undefined ? {} : { exp: options.expiresAt }),
      },
    },
  });
  return token;
}

export async function tokenFor(user: { userId: string; orgId: string }): Promise<string> {
  return mintAccessToken({ sub: user.userId, orgId: user.orgId });
}

export async function withTestDb<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  return withDb(testEnv, fn);
}

/** Remove every sales row for one company (used by tests that add their own fixtures). */
export async function cleanupOrg(client: pg.Client, orgId: string): Promise<void> {
  await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM products WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM customers WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM categories WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [orgId]);
}
