import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { env, applyD1Migrations } from "cloudflare:test";
import worker from "../src/index";
import { getAuth } from "../src/auth";
import migrationSql from "../migrations/0001_better_auth_schema.sql?raw";

// The test run supplies its own values so it never depends on .dev.vars.
const TEST_SECRET = "test-secret-that-is-at-least-32-characters-long";
const TEST_URL = "https://learn-mcp-step-05.test";
const RESOURCE = `${TEST_URL}/mcp`;
// Better Auth mounts under /api/auth, and its issuer (and so the tokens it
// signs) includes that base path.
const ISSUER = `${TEST_URL}/api/auth`;

const testEnv: Env = {
  ...env,
  BETTER_AUTH_SECRET: TEST_SECRET,
  BETTER_AUTH_URL: TEST_URL,
  GITHUB_CLIENT_ID: "test-client-id",
  GITHUB_CLIENT_SECRET: "test-client-secret",
};

const migrations = [
  {
    name: "0001_better_auth_schema.sql",
    queries: migrationSql
      .split(";")
      .map((q) => q.trim())
      .filter(Boolean),
  },
];

// Two companies: Alice is admin of her own company, Bob of his, and Carol is
// a member of Alice's company.
const ALICE = { userId: "github_1", orgId: "org_alice" };
const BOB = { userId: "github_2", orgId: "org_bob" };
const CAROL = { userId: "github_3", orgId: "org_alice" };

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
      ).bind(u.orgId, u.orgName, `org-${u.orgId}`, now),
      env.AUTH_DB.prepare(
        "INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
      ).bind(u.memberId, u.orgId, u.userId, u.role, now)
    );
  }
  await env.AUTH_DB.batch(statements);
}

async function fetchWorker(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch(new Request(`${TEST_URL}${path}`, init), testEnv);
}

interface McpToolCallResponse {
  jsonrpc: "2.0";
  id: string | null;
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

// MCP 2026-07-28 names the protocol version in each request's _meta envelope
// and in standard headers, instead of an initialize handshake.
const PROTOCOL_VERSION = "2026-07-28";

interface McpRequestPayload {
  jsonrpc: "2.0";
  id: string;
  method: string;
  params?: Record<string, unknown>;
}

async function postMcp(token: string | null, payload: McpRequestPayload): Promise<Response> {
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
  if (response.status !== 200) {
    throw new Error(`Tool ${name} returned ${response.status}: ${await response.text()}`);
  }
  return parseMcpResponse(response.headers.get("content-type") ?? "", await response.text());
}

interface AccessTokenOptions {
  sub: string;
  orgId?: string;
  /** Pass null to leave the azp claim out. */
  azp?: string | null;
  audience?: string;
  expiresAt?: number;
  issuer?: string;
}

/**
 * Mint an access token with the JWT plugin's signing key, standing in for one
 * the OAuth provider would issue: same key, issuer and audience, so everything
 * except the token exchange itself is the real verification path.
 */
async function mintAccessToken(options: AccessTokenOptions): Promise<string> {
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

async function tokenFor(user: { userId: string; orgId: string }): Promise<string> {
  return mintAccessToken({ sub: user.userId, orgId: user.orgId });
}

/**
 * Make a browser session for a user and return its signed cookie header, so
 * the tests can open the OAuth pages as a signed-in person without GitHub.
 */
async function sessionCookieFor(userId: string): Promise<string> {
  const ctx = await getAuth(testEnv).$context;
  const session = await ctx.internalAdapter.createSession(userId, false);

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(TEST_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(session.token));
  const signed = `${session.token}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`;
  return `__Secure-better-auth.session_token=${encodeURIComponent(signed)}`;
}

interface RegisteredClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: string;
}

async function registerClient(name: string): Promise<RegisteredClient> {
  const response = await fetchWorker("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: ["http://localhost:4321/callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as RegisteredClient;
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function pkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const segment = token.split(".")[1];
  const base64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, migrations);
});

beforeEach(async () => {
  await seedUsers();
});

describe("OAuth discovery", () => {
  it("answers an unauthenticated /mcp call with a 401 that points to the resource metadata", async () => {
    const response = await postMcp(null, {
      jsonrpc: "2.0",
      id: "no-auth",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });

    expect(response.status).toBe(401);
    const challenge = response.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource");
    const body = (await response.json()) as McpToolCallResponse;
    expect(body.error?.message).toBeTruthy();
  });

  it("publishes protected-resource metadata naming this server and its issuer", async () => {
    const response = await fetchWorker("/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);

    const metadata = (await response.json()) as {
      resource: string;
      authorization_servers: string[];
      bearer_methods_supported: string[];
    };
    expect(metadata.resource).toBe(RESOURCE);
    expect(metadata.authorization_servers).toEqual([ISSUER]);
    expect(metadata.bearer_methods_supported).toContain("header");
  });

  it("publishes authorization-server metadata with dynamic registration enabled", async () => {
    // RFC 8414 puts the issuer's path before the well-known suffix when the
    // issuer has a path (/api/auth).
    const response = await fetchWorker("/.well-known/oauth-authorization-server/api/auth");
    expect(response.status).toBe(200);

    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata.issuer).toBe(ISSUER);
    expect(metadata.registration_endpoint).toBe(`${ISSUER}/oauth2/register`);
    expect(metadata.authorization_endpoint).toBe(`${ISSUER}/oauth2/authorize`);
    expect(metadata.token_endpoint).toBe(`${ISSUER}/oauth2/token`);
    expect(metadata.jwks_uri).toBe(`${ISSUER}/jwks`);
  });

  it("registers a public MCP client through Dynamic Client Registration", async () => {
    const client = await registerClient("Test MCP client");
    expect(client.client_id).toBeTruthy();
    expect(client.client_name).toBe("Test MCP client");
    expect(client.redirect_uris).toEqual(["http://localhost:4321/callback"]);
    expect(client.token_endpoint_auth_method).toBe("none");
  });
});

describe("Sign-in and consent pages", () => {
  it("serves the sign-in page with a GitHub button", async () => {
    const response = await fetchWorker("/sign-in");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");

    const html = await response.text();
    expect(html).toContain("Continue with GitHub");
    expect(html).toContain("/api/auth/sign-in/social");
  });

  it("sends the browser through the OAuth flow and back to the app with a code", async () => {
    const client = await registerClient("Flow test client");
    const { verifier, challenge } = await pkcePair();
    const redirectUri = "http://localhost:4321/callback";

    const authorizeUrl = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid",
      state: "state-123",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    });

    // 1. Not signed in yet: authorize sends the browser to /sign-in with the
    //    request signed into its query string.
    const authorize = await fetchWorker(`/api/auth/oauth2/authorize?${authorizeUrl}`);
    expect(authorize.status).toBe(302);
    const signInUrl = new URL(authorize.headers.get("location") ?? "", TEST_URL);
    expect(signInUrl.pathname).toBe("/sign-in");
    const oauthQuery = signInUrl.search.replace(/^\?/, "");
    expect(oauthQuery).toContain("sig=");

    // 2. The sign-in page embeds that signed query for the button to send back.
    const signInPage = await fetchWorker(`/sign-in?${oauthQuery}`);
    expect(signInPage.status).toBe(200);
    const signInHtml = await signInPage.text();
    expect(signInHtml).toContain("Continue with GitHub");
    expect(signInHtml).toContain(oauthQuery);

    // 2b. The button's call starts GitHub sign-in and keeps the signed OAuth
    //     request for after the callback. Origin is required for the CSRF check.
    const startSignIn = await fetchWorker("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: TEST_URL },
      body: JSON.stringify({
        provider: "github",
        callbackURL: "/sign-in",
        disableRedirect: true,
        oauth_query: oauthQuery,
      }),
    });
    expect(startSignIn.status).toBe(200);
    const startSignInBody = (await startSignIn.json()) as { url: string; redirect: boolean };
    expect(startSignInBody.redirect).toBe(false);
    const githubUrl = new URL(startSignInBody.url);
    expect(githubUrl.origin + githubUrl.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(githubUrl.searchParams.get("client_id")).toBe("test-client-id");
    expect(githubUrl.searchParams.get("redirect_uri")).toBe(
      `${ISSUER}/callback/github`
    );

    // 3. The consent page refuses a query whose signature was altered.
    const [name, value] = oauthQuery.split("sig=");
    const tamperedSig = value.startsWith("A") ? `B${value.slice(1)}` : `A${value.slice(1)}`;
    const tampered = await fetchWorker(`/consent?${name}sig=${tamperedSig}`);
    expect(tampered.status).toBe(400);
    expect(await tampered.text()).toContain("not valid");

    // 4. A signed-in user sees the consent page naming the app they are authorizing.
    const cookie = await sessionCookieFor(ALICE.userId);
    const consentPage = await fetchWorker(`/consent?${oauthQuery}`, {
      headers: { Cookie: cookie },
    });
    expect(consentPage.status).toBe(200);
    const consentHtml = await consentPage.text();
    expect(consentHtml).toContain("Authorize Flow test client");
    expect(consentHtml).toContain("alice@example.com");

    // 5. Allowing the app returns a redirect to the app with an authorization code.
    // The page's fetch carries the site's Origin, which Better Auth's CSRF
    // check requires on state-changing calls.
    const consent = await fetchWorker("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: TEST_URL },
      body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
    });
    expect(consent.status).toBe(200);
    const consentResult = (await consent.json()) as { redirect: boolean; url: string };
    expect(consentResult.redirect).toBe(true);
    const callback = new URL(consentResult.url);
    expect(callback.origin + callback.pathname).toBe(redirectUri);
    expect(callback.searchParams.get("state")).toBe("state-123");
    const code = callback.searchParams.get("code");
    expect(code).toBeTruthy();

    // 6. Exchanging the code gives an access token carrying the company id,
    //    and that token opens /mcp for Alice's company.
    const tokenResponse = await fetchWorker("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code!,
        redirect_uri: redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
      }),
    });
    expect(tokenResponse.status).toBe(200);
    const tokens = (await tokenResponse.json()) as { access_token: string; token_type: string };
    expect(tokens.token_type).toMatch(/bearer/i);

    const claims = decodeJwtPayload(tokens.access_token);
    expect(claims.sub).toBe(ALICE.userId);
    expect(claims.org_id).toBe(ALICE.orgId);
    expect(claims.azp).toBeTruthy();

    const created = await callTool(tokens.access_token, "create_note", {
      title: "OAuth token note",
      content: "Written with a token from the real flow.",
    });
    expect(created.result?.isError).not.toBe(true);
  });

  it("shows the sign-out button on /sign-in for a signed-in user", async () => {
    const cookie = await sessionCookieFor(ALICE.userId);
    const response = await fetchWorker("/sign-in", { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("alice@example.com");
    expect(html).toContain("Sign out");
  });

  it("redirects /consent to /sign-in when the visitor has no session", async () => {
    const client = await registerClient("No session client");
    const { challenge } = await pkcePair();
    const authorize = await fetchWorker(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        client_id: client.client_id,
        redirect_uri: "http://localhost:4321/callback",
        response_type: "code",
        scope: "openid",
        state: "s",
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource: RESOURCE,
      })}`
    );
    const oauthQuery = new URL(authorize.headers.get("location") ?? "", TEST_URL).search.slice(1);

    const consent = await fetchWorker(`/consent?${oauthQuery}`);
    expect(consent.status).toBe(302);
    const consentRedirect = new URL(consent.headers.get("location") ?? "", TEST_URL);
    expect(consentRedirect.pathname).toBe("/sign-in");
    expect(consentRedirect.search).toBe(`?${oauthQuery}`);
  });

  it("shows an error page on /consent when the request has no signed query", async () => {
    const response = await fetchWorker("/consent");
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("not valid");
  });
});

describe("Access tokens and tenants", () => {
  it("lets a signed-in user create, list, get and delete their own notes", async () => {
    const token = await tokenFor(ALICE);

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
    const aliceToken = await tokenFor(ALICE);
    const bobToken = await tokenFor(BOB);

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

  it("refuses a token whose org_id is a company the user does not belong to", async () => {
    const token = await mintAccessToken({ sub: ALICE.userId, orgId: BOB.orgId });

    const response = await postMcp(token, {
      jsonrpc: "2.0",
      id: "wrong-org",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });

    expect(response.status).toBe(403);
    const body = (await response.json()) as McpToolCallResponse;
    expect(body.error?.message).toContain("not a member of this company");
  });

  it("checks the admin role in the handler, not in the client's tool list", async () => {
    const aliceToken = await tokenFor(ALICE);
    const carolToken = await tokenFor(CAROL);

    const denied = await callTool(carolToken, "list_company_members");
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content[0].text).toContain("Permission denied");

    const allowed = await callTool(aliceToken, "list_company_members");
    expect(allowed.result?.isError).not.toBe(true);
    expect(allowed.result?.content[0].text).toContain("Carol");
  });

  it("re-reads the member's role from the database on every request", async () => {
    const aliceToken = await tokenFor(ALICE);
    const carolToken = await tokenFor(CAROL);

    // The same token that worked a moment ago stops working after a demotion.
    const before = await callTool(aliceToken, "list_company_members");
    expect(before.result?.isError).not.toBe(true);

    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?")
      .bind(ALICE.userId)
      .run();

    const demoted = await callTool(aliceToken, "list_company_members");
    expect(demoted.result?.isError).toBe(true);
    expect(demoted.result?.content[0].text).toContain("Permission denied");

    // Removing Carol from the company revokes her access on the next call.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(CAROL.userId).run();
    const removed = await postMcp(carolToken, {
      jsonrpc: "2.0",
      id: "removed-member",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });
    expect(removed.status).toBe(403);
  });

  it("rejects a token minted for a different resource", async () => {
    const token = await mintAccessToken({
      sub: ALICE.userId,
      orgId: ALICE.orgId,
      audience: "https://someone-elses-app.example/mcp",
    });

    const response = await postMcp(token, {
      jsonrpc: "2.0",
      id: "wrong-audience",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });
    expect(response.status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const token = await mintAccessToken({
      sub: ALICE.userId,
      orgId: ALICE.orgId,
      expiresAt: Math.floor(Date.now() / 1000) - 60,
    });

    const response = await postMcp(token, {
      jsonrpc: "2.0",
      id: "expired",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });
    expect(response.status).toBe(401);
  });

  it("rejects a token without the azp claim", async () => {
    const token = await mintAccessToken({ sub: ALICE.userId, orgId: ALICE.orgId, azp: null });

    const response = await postMcp(token, {
      jsonrpc: "2.0",
      id: "no-azp",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });
    expect(response.status).toBe(401);
  });

  it("rejects a tampered token", async () => {
    const token = await tokenFor(ALICE);
    const tampered = `${token.slice(0, -4)}AAAA`;

    const response = await postMcp(tampered, {
      jsonrpc: "2.0",
      id: "tampered",
      method: "tools/call",
      params: { name: "list_notes", arguments: {} },
    });
    expect(response.status).toBe(401);
  });

  it("handles concurrent tool calls for two companies without mixing data", async () => {
    const aliceToken = await tokenFor(ALICE);
    const bobToken = await tokenFor(BOB);

    const [aliceCreated, bobCreated] = await Promise.all([
      callTool(aliceToken, "create_note", { title: "Concurrent Alice", content: "A" }),
      callTool(bobToken, "create_note", { title: "Concurrent Bob", content: "B" }),
    ]);
    expect(aliceCreated.result?.isError).not.toBe(true);
    expect(bobCreated.result?.isError).not.toBe(true);

    const [aliceList, bobList] = await Promise.all([
      callTool(aliceToken, "list_notes"),
      callTool(bobToken, "list_notes"),
    ]);
    const aliceText = aliceList.result?.content[0].text ?? "";
    const bobText = bobList.result?.content[0].text ?? "";
    expect(aliceText).toContain("Concurrent Alice");
    expect(aliceText).not.toContain("Concurrent Bob");
    expect(bobText).toContain("Concurrent Bob");
    expect(bobText).not.toContain("Concurrent Alice");
  });
});
