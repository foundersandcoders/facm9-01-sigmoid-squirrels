/**
 * Starts the factory API. Env: FACTORY_DB (default data/factory.duckdb), FACTORY_ARTIFACTS (default artifacts),
 * API_PORT (default 8787), FACTORY_TEST_COMMAND (default: pnpm exec playwright test).
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app";
import { FactoryDb } from "./db";
import { TestRunner } from "./runner";

const dbPath = process.env.FACTORY_DB ?? "data/factory.duckdb";
const artifactDir = process.env.FACTORY_ARTIFACTS ?? "artifacts";
const port = Number(process.env.API_PORT ?? 8787);

if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
const db = await FactoryDb.open(dbPath);
const interrupted = await db.failInterruptedRuns();
if (interrupted > 0) console.log(`marked ${interrupted} interrupted test run(s) as errors`);
// FACTORY_TEST_COMMAND overrides the suite command (space-separated), e.g. for a fake runner in tests.
const command = process.env.FACTORY_TEST_COMMAND?.split(" ").filter(Boolean);
const runner = new TestRunner(db, { artifactRoot: artifactDir, command });
const app = createApp(db, { runner });
app.use("/artifacts/*", serveStatic({ root: artifactDir, rewriteRequestPath: (p) => p.replace(/^\/artifacts/, "") }));

// Loopback only: the API has no auth of its own; reach it through the Vite proxy.
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => console.log(`factory API on http://127.0.0.1:${port} (db: ${dbPath}, artifacts: ${artifactDir})`));
