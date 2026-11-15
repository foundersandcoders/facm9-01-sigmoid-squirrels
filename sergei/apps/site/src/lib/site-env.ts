import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve as resolvePath } from "node:path";

const DEFAULT_PORT = 4321;

/** The site's port: SITE_PORT when set (an integer 1..65535), otherwise 4321. */
export function sitePort(env: Record<string, string | undefined>): number {
  const value = env.SITE_PORT;
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`SITE_PORT must be an integer from 1 to 65535, got "${value}"`);
  }
  return port;
}

function readStored(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${file} must hold a JSON object`);
  }
  const stored: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === "string" && value !== "") stored[name] = value;
  }
  return stored;
}

/**
 * Returns a value for each secret name: the environment value when set, otherwise one stored in
 * `<dir>/secrets.json`, generated on first use. The file is private (mode 0600). Never logs.
 */
export function ensureSecrets(opts: {
  names: readonly string[];
  env: Record<string, string | undefined>;
  dir: string;
}): Record<string, string> {
  const file = join(opts.dir, "secrets.json");
  const stored = readStored(file);
  const result: Record<string, string> = {};
  let changed = false;
  for (const name of opts.names) {
    const fromEnv = opts.env[name];
    if (fromEnv !== undefined && fromEnv !== "") {
      result[name] = fromEnv;
      continue;
    }
    let value = stored[name];
    if (value === undefined) {
      value = randomBytes(32).toString("hex");
      stored[name] = value;
      changed = true;
    }
    result[name] = value;
  }
  if (changed) {
    mkdirSync(opts.dir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  return result;
}

/** The site's data folder (database, uploads, secrets): SITE_DATA_DIR when set, otherwise `data`, absolute from `cwd`. */
export function siteDataDir(env: Record<string, string | undefined>, cwd: string): string {
  return resolvePath(cwd, env.SITE_DATA_DIR || "data");
}

/** Rejects with an error naming the port, and the variable that sets it, when something already listens on it. */
export function assertPortFree(port: number, host = "localhost", variable = "SITE_PORT"): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (error: Error) => {
      const reason = (error as NodeJS.ErrnoException).code === "EADDRINUSE" ? "is already in use" : `cannot be opened (${error.message})`;
      reject(new Error(`Port ${port} on ${host} ${reason}; set ${variable} to a free port`));
    });
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve());
    });
  });
}
