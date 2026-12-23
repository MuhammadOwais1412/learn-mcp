import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  // The plugin runs tests in the Workers runtime and reads cloudflare.config.ts
  // (config: true), so tests use the same bindings as the Worker.
  plugins: [cloudflareTest({ config: true })],
});
