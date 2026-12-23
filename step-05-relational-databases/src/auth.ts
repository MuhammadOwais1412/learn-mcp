import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";

// One auth instance per Worker environment, so the isolate reuses its
// signing keys and caches. Tests pass their own env and get their own instance.
const authByEnv = new WeakMap<Env, Auth>();

export type Auth = ReturnType<typeof createAuth>;

export function createAuth(env: Env) {
  return betterAuth({
    appName: "Stockroom MCP",
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    // D1 holds sign-in data only. Better Auth detects the D1 binding and uses
    // its D1 SQLite dialect, so no database driver is added here.
    database: env.AUTH_DB,
    socialProviders: {
      github: {
        clientId: env.GITHUB_CLIENT_ID,
        clientSecret: env.GITHUB_CLIENT_SECRET,
      },
    },
    // The JWT plugin's /token route hands out session JWTs to the browser.
    // MCP clients get their tokens from the OAuth provider instead, and both
    // kinds are signed with the same key, so the route is removed.
    disabledPaths: ["/token"],
    plugins: [
      // Companies (tenants). The first member of a company is its admin, so a
      // personal company created on first sign-in gives the user the admin
      // role the tools check.
      organization({ creatorRole: "admin" }),
      // Signing keys for MCP access tokens and the /jwks route.
      jwt({ disableSettingJwtHeader: true }),
      // The OAuth 2.1 authorization server for MCP clients, and the RFC 9728
      // protected-resource metadata they discover first.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: mcpResource(env),
        // Dynamic Client Registration stays on as the fallback for clients
        // that do not use Client ID Metadata Documents yet. "infer" lets
        // native clients register with a localhost or custom-scheme callback.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        // Consent is recorded per company, and the company id is written into
        // the access token as org_id so every request knows its tenant.
        postLogin: {
          page: "/sign-in",
          shouldRedirect: () => false,
          consentReferenceId: ({ session }) =>
            typeof session.activeOrganizationId === "string"
              ? session.activeOrganizationId
              : undefined,
        },
        customAccessTokenClaims: ({ referenceId }) =>
          referenceId ? { org_id: referenceId } : {},
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          // Every new user gets a personal company so they can use the server
          // straight away. userId makes this a server-side call with no session.
          after: async (user) => {
            await getAuth(env).api.createOrganization({
              body: {
                name: `${user.name}'s Workspace`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
              },
            });
          },
        },
      },
      session: {
        create: {
          // A session starts in the user's first company. Step 07 adds a way
          // for people in several companies to pick one.
          before: async (session) => {
            const membership = await env.AUTH_DB.prepare(
              "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1"
            )
              .bind(session.userId)
              .first<{ organizationId: string }>();
            if (!membership) return;
            return {
              data: { ...session, activeOrganizationId: membership.organizationId },
            };
          },
        },
      },
    },
  });
}

export function mcpResource(env: Env): string {
  return `${env.BETTER_AUTH_URL}/mcp`;
}

export function getAuth(env: Env): Auth {
  let auth = authByEnv.get(env);
  if (!auth) {
    auth = createAuth(env);
    authByEnv.set(env, auth);
  }
  return auth;
}
