/** Starts the factory API. Env: FACTORY_DB (default data/factory.duckdb), FACTORY_ARTIFACTS (default artifacts), API_PORT (default 8787). */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app";
import { FactoryDb } from "./db";

const dbPath = process.env.FACTORY_DB ?? "data/factory.duckdb";
const artifactDir = process.env.FACTORY_ARTIFACTS ?? "artifacts";
const port = Number(process.env.API_PORT ?? 8787);

if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
const db = await FactoryDb.open(dbPath);
const app = createApp(db);
app.use("/artifacts/*", serveStatic({ root: artifactDir, rewriteRequestPath: (p) => p.replace(/^\/artifacts/, "") }));

// Loopback only: the API has no auth of its own; reach it through the Vite proxy.
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => console.log(`factory API on http://127.0.0.1:${port} (db: ${dbPath}, artifacts: ${artifactDir})`));
