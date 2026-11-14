// @ts-check
import node from "@astrojs/node";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import emdash, { local } from "emdash/astro";
import { sqlite } from "emdash/db";

// The port is not set here: scripts/start.ts passes SITE_PORT to `astro dev`.
export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [
    react(),
    emdash({
      database: sqlite({ url: "file:./data/site.db" }),
      storage: local({ directory: "./data/uploads", baseUrl: "/_emdash/api/media/file" }),
    }),
  ],
  devToolbar: { enabled: false },
  // IPv4 explicitly: "localhost" can bind only ::1, which Node clients resolving to 127.0.0.1 cannot reach.
  server: { host: "127.0.0.1" },
  vite: { server: { strictPort: true } },
});
