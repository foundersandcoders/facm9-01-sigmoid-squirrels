// @ts-check
import node from "@astrojs/node";
import react from "@astrojs/react";
import { defineConfig } from "astro/config";
import emdash, { local } from "emdash/astro";
import { sqlite } from "emdash/db";
import { join } from "node:path";
import { siteDataDir } from "./src/lib/site-env.ts";

// The data folder (SITE_DATA_DIR, default ./data). Must match scripts/start.ts, which calls siteDataDir too.
const dataDir = siteDataDir(process.env, process.cwd());

// The port is not set here: scripts/start.ts passes SITE_PORT to `astro dev`.
export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [
    react(),
    emdash({
      database: sqlite({ url: `file:${join(dataDir, "site.db")}` }),
      storage: local({ directory: join(dataDir, "uploads"), baseUrl: "/_emdash/api/media/file" }),
    }),
  ],
  devToolbar: { enabled: false },
  // IPv4 explicitly: "localhost" can bind only ::1, which Node clients resolving to 127.0.0.1 cannot reach.
  server: { host: "127.0.0.1" },
  vite: { server: { strictPort: true } },
});
