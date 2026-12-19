import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import { mcp, requireMcpAuth } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { jwt } from "better-auth/plugins";
import { organization } from "better-auth/plugins";

/**
 * Create Better Auth instance for the given environment.
 * This must be called per-request because env is only available in the fetch handler.
 */
export function createAuth(env: Env) {
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,

    /**
     * Drizzle adapter for D1.
     * First arg: Drizzle instance
     * Second arg: config object with provider type
     */
    database: drizzleAdapter(drizzle(env.AUTH_DB), {
      provider: "sqlite", // D1 is SQLite-based
      usePlural: false, // Tables use singular names (user, session, etc.)
    }),

    /**
     * Social providers for user sign-in.
     */
    socialProviders: {
      github: {
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
        redirectURI: `${env.BETTER_AUTH_URL}/api/auth/callback/github`,
      },
    },

    /**
     * Plugins extend Better Auth's functionality.
     */
    plugins: [
      /**
       * JWT plugin: Use JSON Web Tokens for access tokens.
       */
      jwt(),

      /**
       * Organization plugin: Companies (tenants) with members and roles.
       */
      organization(),

      /**
       * MCP plugin: Makes this server an OAuth Authorization Server.
       * This extends oauthProvider, so we don't add oauthProvider separately.
       */
      mcp({
        /**
         * The canonical protected resource identifier (RFC 8707).
         * This appears in the token's audience claim.
         */
        resource: env.BETTER_AUTH_URL,

        /**
         * Login page where users sign in.
         * Better Auth will redirect here during OAuth flow.
         */
        loginPage: "/api/auth/sign-in",

        /**
         * Consent page where users approve OAuth access.
         * For MCP, users consent when connecting the server in Claude/ChatGPT.
         */
        consentPage: "/api/auth/consent",

        /**
         * Refresh token reuse interval in seconds.
         * Allows retried refresh requests to get the same response.
         */
        refreshTokenReuseInterval: 30,
      }),

      /**
       * CIMD plugin: Client ID Metadata Document support.
       * The preferred way for clients to register (spec 2026-07-28).
       */
      cimd({
        /**
         * Function to fetch client metadata from a URL.
         * This is called when a client uses a URL as its client_id.
         */
        async fetchClientMetadataResource(input: RequestInfo | URL) {
          const response = await fetch(input, {
            headers: {
              Accept: "application/json",
            },
          });

          if (!response.ok) {
            throw new Error(`Failed to fetch client metadata: ${response.status}`);
          }

          return response.json();
        },

        /**
         * MCP metadata profile version.
         */
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
}

/**
 * User context extracted from a validated token.
 */
export interface UserContext {
  userId: string;
  orgId: string;
  role: string;
}

/**
 * Extract user context from validated access token claims.
 * Looks up the user's organization membership and current role.
 */
export async function getUserContextFromToken(
  claims: any,
  env: Env
): Promise<UserContext | null> {
  const userId = claims.sub;

  if (!userId) {
    return null;
  }

  // Look up the user's organization membership and role
  // This re-checks membership on every request so removal/demotion takes effect immediately
  const membership = await env.AUTH_DB.prepare(
    "SELECT organizationId, role FROM member WHERE userId = ? LIMIT 1"
  )
    .bind(userId)
    .first<{ organizationId: string; role: string }>();

  if (!membership) {
    // User exists but has no organization - this shouldn't happen
    // since onCreate auto-creates one, but handle it gracefully
    console.error(`User ${userId} has no organization membership`);
    return null;
  }

  return {
    userId,
    orgId: membership.organizationId,
    role: membership.role,
  };
}

/**
 * Create a protected MCP request handler using requireMcpAuth.
 * This automatically validates tokens and handles 401 responses.
 */
export function createProtectedMcpHandler(
  auth: ReturnType<typeof createAuth>,
  env: Env,
  handler: (request: Request, userContext: UserContext) => Promise<Response>
) {
  return requireMcpAuth(
    auth,
    async (request, accessTokenClaims) => {
      // Extract user context from validated token
      const userContext = await getUserContextFromToken(accessTokenClaims, env);

      if (!userContext) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32001,
              message: "User not found or has no organization",
            },
          }),
          {
            status: 403,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      // Call the actual handler with user context
      return handler(request, userContext);
    },
    {
      // The resource this handler protects
      resource: env.BETTER_AUTH_URL,

      // Expected token issuer (matches JWT plugin default)
      issuer: env.BETTER_AUTH_URL,
    }
  );
}
