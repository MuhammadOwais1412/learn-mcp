// Used only by the Better Auth CLI to generate migrations/0001_better_auth_schema.sql:
//
//   npx auth@1.7.31 generate --config scripts/auth-schema.ts \
//     --output migrations/0001_better_auth_schema.sql \
//     --adapter kysely --dialect sqlite --yes
//
// The CLI loads this file, reads the plugins and config, and writes the SQL.
// The values below are placeholders: the CLI never connects to a database.
// Re-run the command above after changing a plugin or its options.
import { createAuth } from "../src/auth";

// Better Auth detects D1 by prepare/batch/exec and reads the existing tables
// through them to diff the schema. This stub answers every query with no rows,
// so the CLI writes the full schema. The CLI never changes a real database.
const emptyStatement = {
  bind: () => emptyStatement,
  all: async () => ({ results: [], success: true, meta: {} }),
};

const placeholderEnv = {
  BETTER_AUTH_SECRET: "schema-generation-secret-at-least-32-characters",
  BETTER_AUTH_URL: "http://localhost:8787",
  GITHUB_CLIENT_ID: "schema-generation-client-id",
  GITHUB_CLIENT_SECRET: "schema-generation-client-secret",
  AUTH_DB: {
    prepare: () => emptyStatement,
    batch: async () => [],
    exec: async () => ({ count: 0 }),
  } as unknown as D1Database,
  DATABASE_URL: "postgresql://placeholder",
} satisfies Env;

export const auth = createAuth(placeholderEnv);
