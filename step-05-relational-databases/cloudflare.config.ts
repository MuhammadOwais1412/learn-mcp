import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-05",
    entrypoint,
    compatibilityDate: "2026-12-22",
    env: {
      // Sign-in data stays in D1. Sales data lives in Neon Postgres, reached
      // through the DATABASE_URL secret (see src/env.d.ts).
      AUTH_DB: bindings.d1({
        id: "1bd4b710-232b-48e2-a685-48c61dfb0918",
        name: "learn-mcp-step-05-auth",
      }),
    },
  },
});
