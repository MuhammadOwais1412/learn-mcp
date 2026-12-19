/**
 * Simplified OAuth implementation for Cloudflare Workers
 * Replaces Better Auth which requires a custom transport for Workers
 */

import { SignJWT, jwtVerify } from "jose";

export interface UserContext {
  userId: string;
  orgId: string;
  role: string;
}

export interface GitHubUser {
  id: number;
  login: string;
  email: string;
  name: string;
}

/**
 * Exchange GitHub OAuth code for access token
 */
export async function exchangeGitHubCode(
  code: string,
  env: Env
): Promise<string> {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
    }),
  });

  const data = await response.json<{ access_token: string; error?: string }>();

  if (data.error) {
    throw new Error(`GitHub OAuth error: ${data.error}`);
  }

  return data.access_token;
}

/**
 * Get GitHub user info
 */
export async function getGitHubUser(accessToken: string): Promise<GitHubUser> {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error("Failed to fetch GitHub user");
  }

  return response.json();
}

/**
 * Find or create user in D1
 */
export async function findOrCreateUser(
  githubUser: GitHubUser,
  env: Env
): Promise<{ userId: string; orgId: string }> {
  const userId = `github_${githubUser.id}`;
  const email = githubUser.email || `${githubUser.login}@github.com`;

  // Check if user exists
  const existing = await env.AUTH_DB.prepare(
    "SELECT id FROM user WHERE id = ?"
  ).bind(userId).first<{ id: string }>();

  if (!existing) {
    // Create user
    const now = Date.now();
    await env.AUTH_DB.prepare(
      "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)"
    ).bind(userId, githubUser.name || githubUser.login, email, now, now).run();

    // Create personal organization
    const orgId = `org_${userId}`;
    await env.AUTH_DB.prepare(
      "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
    ).bind(orgId, `${githubUser.name || githubUser.login}'s Workspace`, `${userId}-personal`, now).run();

    // Add user as admin of their organization
    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)"
    ).bind(`member_${userId}`, orgId, userId, now).run();

    return { userId, orgId };
  }

  // Get user's organization
  const membership = await env.AUTH_DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? LIMIT 1"
  ).bind(userId).first<{ organizationId: string }>();

  if (!membership) {
    throw new Error("User exists but has no organization");
  }

  return { userId, orgId: membership.organizationId };
}

/**
 * Create JWT access token for MCP
 */
export async function createAccessToken(
  userId: string,
  orgId: string,
  env: Env
): Promise<string> {
  const secret = new TextEncoder().encode(env.BETTER_AUTH_SECRET);

  return new SignJWT({
    sub: userId,
    org: orgId,
    aud: env.BETTER_AUTH_URL,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer(env.BETTER_AUTH_URL)
    .setExpirationTime("1h")
    .sign(secret);
}

/**
 * Verify and decode JWT access token
 */
export async function verifyAccessToken(
  token: string,
  env: Env
): Promise<{ userId: string; orgId: string } | null> {
  try {
    const secret = new TextEncoder().encode(env.BETTER_AUTH_SECRET);

    const { payload } = await jwtVerify(token, secret, {
      issuer: env.BETTER_AUTH_URL,
      audience: env.BETTER_AUTH_URL,
    });

    if (!payload.sub || !payload.org) {
      return null;
    }

    return {
      userId: payload.sub,
      orgId: payload.org as string,
    };
  } catch (error) {
    console.error("Token verification failed:", error);
    return null;
  }
}

/**
 * Get user's current role in their organization
 */
export async function getUserRole(
  userId: string,
  orgId: string,
  env: Env
): Promise<string> {
  const result = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE userId = ? AND organizationId = ?"
  ).bind(userId, orgId).first<{ role: string }>();

  return result?.role || "member";
}

/**
 * Validate token and return user context
 */
export async function validateToken(
  authorization: string | null,
  env: Env
): Promise<UserContext | null> {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    return null;
  }

  const token = authorization.substring(7);
  const decoded = await verifyAccessToken(token, env);

  if (!decoded) {
    return null;
  }

  // Re-check role on every request
  const role = await getUserRole(decoded.userId, decoded.orgId, env);

  return {
    userId: decoded.userId,
    orgId: decoded.orgId,
    role,
  };
}
