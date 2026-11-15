/** Entry point: `pnpm content:server` (or `tsx apps/content/src/main.ts`). */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_DB, DEFAULT_PORT, startServer } from "./server";

const rawPort = process.env.CONTENT_PORT ?? String(DEFAULT_PORT);
const port = /^\d+$/.test(rawPort) ? Number(rawPort) : Number.NaN;
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`CONTENT_PORT must be a whole number from 0 to 65535 (got "${rawPort}")`);
  process.exit(1);
}

const dbPath = process.env.CONTENT_DB ?? DEFAULT_DB;
if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });

const server = await startServer({ port, dbPath });
console.log(`content server on http://127.0.0.1:${server.port} (db: ${dbPath})`);
