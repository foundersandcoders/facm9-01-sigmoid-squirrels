/**
 * The site's one start command (`pnpm site:dev` at the root). Runs with the site folder as cwd,
 * through `pnpm run`, so the package binaries (`emdash`, `astro`) are on PATH.
 * All decisions live in src/lib; this file only wires them together.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RegionConfigError, loadRegion } from "../src/lib/region";
import { assertPortFree, ensureSecrets, siteDataDir, sitePort } from "../src/lib/site-env";

// SITE_DATA_DIR, default ./data. Must match the folder astro.config.mjs reads (it calls siteDataDir too).
const DATA_DIR = siteDataDir(process.env, process.cwd());
// IPv4 explicitly: with "localhost" Astro may bind only ::1, which Node's http client (127.0.0.1) cannot reach.
// Must match server.host in astro.config.mjs.
const HOST = "127.0.0.1";
const SECRET_NAMES = ["EMDASH_AUTH_SECRET", "EMDASH_PREVIEW_SECRET"] as const;

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.error) stop(`Could not run ${command}: ${result.error.message}`);
  if (result.status !== 0) stop(`${command} ${args.join(" ")} failed with exit code ${String(result.status)}`);
}

try {
  loadRegion();
} catch (error) {
  if (error instanceof RegionConfigError) stop(error.message);
  throw error;
}

async function freePort(): Promise<number> {
  try {
    const port = sitePort(process.env);
    await assertPortFree(port, HOST);
    return port;
  } catch (error) {
    return stop((error as Error).message);
  }
}

const port = await freePort();

const secrets = ensureSecrets({ names: SECRET_NAMES, env: process.env, dir: DATA_DIR });
const env: NodeJS.ProcessEnv = { ...process.env, ...secrets };

// Must match the database and uploads paths in astro.config.mjs; the CLI defaults (./data.db, ./uploads) differ.
const DATABASE = join(DATA_DIR, "site.db");
const UPLOADS_DIR = join(DATA_DIR, "uploads");
const seededMarker = join(DATA_DIR, ".seeded");
if (!existsSync(DATABASE) || !existsSync(seededMarker)) {
  run("emdash", ["init", "--database", DATABASE], env);
  run("emdash", ["seed", "--database", DATABASE, "--uploads-dir", UPLOADS_DIR], env);
  writeFileSync(seededMarker, `${new Date().toISOString()}\n`);
}

const child = spawn("astro", ["dev", "--port", String(port), "--host", HOST], { stdio: "inherit", env });
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => child.kill(signal));
}
child.on("error", (error) => stop(`Could not start astro: ${error.message}`));
child.on("exit", (code, signal) => process.exit(code ?? (signal === null ? 0 : 1)));
