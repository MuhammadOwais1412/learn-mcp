import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { env, createExecutionContext, waitOnExecutionContext, applyD1Migrations } from "cloudflare:test";
import worker from "../src/index";
import { createAccessToken } from "../src/simple-auth";
import migrationSql from "../migrations/0001_initial_auth_schema.sql?raw";

// The test run supplies its own secrets so it never depends on .dev.vars.
const TEST_SECRET = "test-secret-that-is-at-least-32-characters-long";
const TEST_URL = "https://learn-mcp-step-04.test";

const testEnv: Env = {
  ...env,
  BETTER_AUTH_SECRET: TEST_SECRET,
  BETTER_AUTH_URL: TEST_URL,
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
};

const migrations = [
  {
    name: "0001_initial_auth_schema.sql",
    queries: migrationSql
      .split(";")
      .map((q) => q.replace(/--.*$/gm, "").trim())
      .filter(Boolean),
  },
];

// Two companies: Alice is admin of org_alice; Bob is admin of org_bob;
// Carol is a member of org_alice.
const ALICE = { userId: "github_1", orgId: "org_github_1" };
const BOB = { userId: "github_2", orgId: "org_github_2" };
const CAROL = { userId: "github_3", orgId: "org_github_1" };

async function seedUsers() {
  const now = Date.now();
  const users = [
    { ...ALICE, name: "Alice", email: "alice@example.com", role: "admin", memberId: "member_1", orgName: "Alice's Workspace" },
    { ...BOB, name: "Bob", email: "bob@example.com", role: "admin", memberId: "member_2", orgName: "Bob's Workspace" },
    { ...CAROL, name: "Carol", email: "carol@example.com", role: "member", memberId: "member_3", orgName: "Alice's Workspace" },
  ];

  const statements = [];
  for (const u of users) {
    statements.push(
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)"
      ).bind(u.userId, u.name, u.email, now, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
      ).bind(u.orgId, u.orgName, u.userId, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
      ).bind(u.memberId, u.orgId, u.userId, u.role, now)
    );
  }
  await env.AUTH_DB.batch(statements);
}

interface McpToolCallResponse {
  jsonrpc: "2.0";
  id: string;
  result?: {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

function parseMcpResponse(contentType: string, body: string): McpToolCallResponse {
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

async function postMcp(token: string | null, payload: unknown): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const ctx = createExecutionContext();
  const response = await worker.fetch(
    new Request("https://learn-mcp-step-04.test/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    }),
    testEnv,
    ctx
  );
  await waitOnExecutionContext(ctx);
  return response;
}

async function callTool(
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
  expect(response.status).toBe(200);
  return parseMcpResponse(response.headers.get("content-type") ?? "", await response.text());
}

describe("Authenticated MCP server", () => {
  beforeAll(async () => {
    await applyD1Migrations(env.AUTH_DB, migrations);
  });

  beforeEach(async () => {
    await seedUsers();
  });

  it("refuses /mcp without a token and points to the OAuth metadata", async () => {
    const response = await postMcp(null, {
      jsonrpc: "2.0",
      id: "no-auth",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("oauth-protected-resource");
  });

  it("lets a signed-in user create, list, get and delete their own notes", async () => {
    const token = await createAccessToken(ALICE.userId, ALICE.orgId, testEnv);

    const created = await callTool(token, "create_note", {
      title: "Alice's note",
      content: "Only Alice should see this.",
    });
    expect(created.result?.isError).not.toBe(true);
    const idMatch = created.result?.content[0].text.match(/ID: ([a-z0-9-]+)/);
    expect(idMatch).toBeTruthy();
    const noteId = idMatch![1];

    const got = await callTool(token, "get_note", { noteId });
    expect(got.result?.isError).not.toBe(true);
    expect(got.result?.content[0].text).toContain("Only Alice should see this.");

    const listed = await callTool(token, "list_notes");
    expect(listed.result?.content[0].text).toContain("Alice's note");

    const deleted = await callTool(token, "delete_note", { noteId });
    expect(deleted.result?.isError).not.toBe(true);

    const missing = await callTool(token, "get_note", { noteId });
    expect(missing.result?.isError).toBe(true);
  });

  it("keeps one company's notes away from another company's user", async () => {
    const aliceToken = await createAccessToken(ALICE.userId, ALICE.orgId, testEnv);
    const bobToken = await createAccessToken(BOB.userId, BOB.orgId, testEnv);

    const created = await callTool(aliceToken, "create_note", {
      title: "Alice's private note",
      content: "Tenant A data.",
    });
    const noteId = created.result!.content[0].text.match(/ID: ([a-z0-9-]+)/)![1];

    // Bob guesses Alice's note ID but cannot read it.
    const bobGet = await callTool(bobToken, "get_note", { noteId });
    expect(bobGet.result?.isError).toBe(true);

    // Nor does it appear in Bob's list.
    const bobList = await callTool(bobToken, "list_notes");
    expect(bobList.result?.content[0].text).not.toContain("Alice's private note");
  });

  it("checks the admin role in the handler, not in the client's tool list", async () => {
    const aliceToken = await createAccessToken(ALICE.userId, ALICE.orgId, testEnv);
    const carolToken = await createAccessToken(CAROL.userId, CAROL.orgId, testEnv);

    const denied = await callTool(carolToken, "list_company_members");
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content[0].text).toContain("Permission denied");

    const allowed = await callTool(aliceToken, "list_company_members");
    expect(allowed.result?.isError).not.toBe(true);
    expect(allowed.result?.content[0].text).toContain("Carol");
  });

  it("handles 10 concurrent create_note requests without mixing data", async () => {
    const token = await createAccessToken(ALICE.userId, ALICE.orgId, testEnv);
    const notes = Array.from({ length: 10 }, (_, i) => {
      const n = String(i + 1).padStart(2, "0");
      return {
        title: `Concurrent Note ${n}`,
        content: `This is the content for note number ${n}. It should not mix with other notes.`,
      };
    });

    const responses = await Promise.all(
      notes.map((note) => callTool(token, "create_note", note))
    );

    const ids: string[] = [];
    responses.forEach((response, index) => {
      expect(response.result?.isError).not.toBe(true);
      const text = response.result!.content[0].text;
      expect(text).toContain(notes[index].title);
      notes.forEach((other, otherIndex) => {
        if (otherIndex !== index) {
          expect(text).not.toContain(other.title);
        }
      });
      const idMatch = text.match(/ID: ([a-z0-9-]+)/);
      if (idMatch) ids.push(idMatch[1]);
    });

    expect(new Set(ids).size).toBe(10);
  });

  it("handles concurrent get_note requests without mixing data", async () => {
    const token = await createAccessToken(ALICE.userId, ALICE.orgId, testEnv);

    const created = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        callTool(token, "create_note", {
          title: `Concurrent Fetch ${i + 1}`,
          content: `Content for concurrent fetch ${i + 1}`,
        })
      )
    );
    const ids = created.map((r) => r.result!.content[0].text.match(/ID: ([a-z0-9-]+)/)![1]);

    const responses = await Promise.all(ids.map((noteId) => callTool(token, "get_note", { noteId })));

    responses.forEach((response, index) => {
      expect(response.result?.isError).not.toBe(true);
      const text = response.result!.content[0].text;
      expect(text).toContain(`Concurrent Fetch ${index + 1}`);
      ids.forEach((otherId, otherIndex) => {
        if (otherIndex !== index) {
          expect(text).not.toContain(otherId);
        }
      });
    });
  });

  it("handles concurrent list_notes requests consistently", async () => {
    const token = await createAccessToken(ALICE.userId, ALICE.orgId, testEnv);
    await callTool(token, "create_note", { title: "List baseline", content: "Baseline content" });

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => callTool(token, "list_notes"))
    );

    const counts = responses.map((r) => r.result!.content[0].text.match(/(\d+) note/)?.[1]);
    expect(counts.every((c) => c !== undefined && c === counts[0])).toBe(true);
  });
});
