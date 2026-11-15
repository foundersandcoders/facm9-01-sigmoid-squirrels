/**
 * Entry point: `pnpm content:server` (or `tsx apps/content/src/main.ts`).
 *
 * Environment: CONTENT_PORT, CONTENT_DB, CONTENT_URL_TIMEOUT_MS; EMDASH_URL (default the local site)
 * and EMDASH_TOKEN (no default; without it draft runs answer 503).
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_EMDASH_URL } from "./emdash-publisher";
import { DEFAULT_DB, DEFAULT_PORT, startServer } from "./server";
import { DEFAULT_URL_TIMEOUT_MS } from "./url-checker";

const rawPort = process.env.CONTENT_PORT ?? String(DEFAULT_PORT);
const port = /^\d+$/.test(rawPort) ? Number(rawPort) : Number.NaN;
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error(`CONTENT_PORT must be a whole number from 0 to 65535 (got "${rawPort}")`);
  process.exit(1);
}

const rawTimeout = process.env.CONTENT_URL_TIMEOUT_MS ?? String(DEFAULT_URL_TIMEOUT_MS);
const urlTimeoutMs = /^\d+$/.test(rawTimeout) ? Number(rawTimeout) : Number.NaN;
if (!Number.isSafeInteger(urlTimeoutMs) || urlTimeoutMs < 1) {
  console.error(`CONTENT_URL_TIMEOUT_MS must be a whole number above 0 (got "${rawTimeout}")`);
  process.exit(1);
}

const dbPath = process.env.CONTENT_DB ?? DEFAULT_DB;
if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });

// EMDASH_TOKEN: an API token a person creates in the EmDash admin with the Editor role. Never logged.
const emdashToken = process.env.EMDASH_TOKEN ?? "";
const emdashUrl = process.env.EMDASH_URL || DEFAULT_EMDASH_URL;
const emdash = emdashToken === "" ? undefined : { url: emdashUrl, token: emdashToken };

const server = await startServer({ port, dbPath, urlTimeoutMs, ...(emdash ? { emdash } : {}) });
console.log(`content server on http://127.0.0.1:${server.port} (db: ${dbPath})`);
console.log(emdash ? `EmDash publisher: ${emdashUrl}` : "EmDash publisher: not configured (set EMDASH_TOKEN)");
