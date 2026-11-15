/**
 * Entry point: `pnpm content:server` (or `tsx apps/content/src/main.ts`).
 *
 * Environment: CONTENT_PORT, CONTENT_DB, CONTENT_URL_TIMEOUT_MS; EMDASH_URL (default the local site)
 * and EMDASH_TOKEN (no default; without it draft runs and the publication cycle answer 503).
 * The publication cycle: CONTENT_SLOTS (slot configuration file, default apps/content/config/slots.json;
 * a missing file gives the default slots), REGION_CONFIG (the region file whose timeZone the slots use,
 * default apps/site/config/region.json) and CONTENT_CYCLE_INTERVAL_MS (a cycle run every so many ms,
 * default 60000; 0 turns the timer off). Relative paths are from the working directory.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadSlotConfig, loadTimeZone } from "./config";
import { DEFAULT_EMDASH_URL } from "./emdash-publisher";
import { DEFAULT_CYCLE_INTERVAL_MS, DEFAULT_DB, DEFAULT_PORT, startServer } from "./server";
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

const rawInterval = process.env.CONTENT_CYCLE_INTERVAL_MS ?? String(DEFAULT_CYCLE_INTERVAL_MS);
const intervalMs = /^\d+$/.test(rawInterval) ? Number(rawInterval) : Number.NaN;
if (!Number.isSafeInteger(intervalMs) || intervalMs < 0) {
  console.error(`CONTENT_CYCLE_INTERVAL_MS must be a whole number of 0 or more (got "${rawInterval}")`);
  process.exit(1);
}

let slots;
let timeZone;
try {
  slots = await loadSlotConfig(process.env, process.cwd());
  timeZone = await loadTimeZone(process.env, process.cwd());
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const server = await startServer({
  port,
  dbPath,
  urlTimeoutMs,
  ...(emdash ? { emdash } : {}),
  slots,
  timeZone,
  cycle: { intervalMs },
});
console.log(`content server on http://127.0.0.1:${server.port} (db: ${dbPath})`);
console.log(emdash ? `EmDash publisher: ${emdashUrl}` : "EmDash publisher: not configured (set EMDASH_TOKEN)");
console.log(
  emdash && intervalMs > 0
    ? `Publication cycle: every ${intervalMs} ms in ${timeZone}`
    : "Publication cycle: timer off (needs EMDASH_TOKEN and CONTENT_CYCLE_INTERVAL_MS above 0)",
);
