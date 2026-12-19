import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-04",
    entrypoint,
    compatibilityDate: "2026-12-12",
    compatibilityFlags: ["nodejs_compat"],
    env: {
      NOTES: bindings.kv({
        id: "329a976893294be9ae0f2213cc2c5688",
      }),
      AUTH_DB: bindings.d1({
        id: "a28c2cf7-882f-4398-87c8-889045762126",
        name: "learn-mcp-step-04-auth",
      }),
    },
  },
});
