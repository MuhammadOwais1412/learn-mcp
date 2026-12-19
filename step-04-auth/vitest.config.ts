import { defineConfig } from "vitest/config";
import { cloudflarePool } from "@cloudflare/vitest-plugin";

export default defineConfig({
  test: {
    // Use Cloudflare Workers pool for running tests in Workers runtime
    pool: cloudflarePool({
      wrangler: {
        configPath: "./wrangler.toml",
      },
    }),
  },
});
