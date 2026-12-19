import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [cloudflare()],
  resolve: {
    alias: {
      // Alias zod/v4 to zod to prevent duplicate Zod instances in the bundle.
      // This fixes "ZodLazy is not a constructor" errors that occur when
      // some packages import from "zod" while others import from "zod/v4",
      // creating two separate Zod instances. ZodLazy's prototype chain breaks
      // when it's constructed from one instance but tries to extend from another.
      "zod/v4": "zod",
    },
  },
});
