import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Tests run against a real Postgres database (TEST_DATABASE_URL). The Workers
// test runtime cannot read process.env, so the value is injected as a define
// constant at test time. It is read from .dev.vars locally (never committed)
// or from the environment in CI.
const devVarsPath = resolve(import.meta.dirname, ".dev.vars");
if (existsSync(devVarsPath)) process.loadEnvFile(devVarsPath);

export default defineConfig({
  // The plugin runs tests in the Workers runtime and reads cloudflare.config.ts
  // (config: true), so tests use the same bindings as the Worker.
  plugins: [cloudflareTest({ config: true })],
  define: {
    __TEST_DATABASE_URL__: JSON.stringify(process.env.TEST_DATABASE_URL ?? ""),
  },
  test: {
    globalSetup: ["./test/global-setup.ts"],
    // Each MCP tool call opens a real connection to Neon, which takes longer
    // than an in-memory unit test.
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
