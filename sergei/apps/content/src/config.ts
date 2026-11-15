/**
 * The content server's configuration files: the slot configuration (`CONTENT_SLOTS`) and the
 * region's time zone, read from the region file the site reads (`REGION_CONFIG`). Relative paths are
 * taken from `cwd`. The content server reads one field of the region file and none of the site's code.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DEFAULT_SLOT_CONFIG, isTimeZone, parseSlotConfig, SlotConfigError, type SlotConfig } from "./slot-calendar";

export const DEFAULT_SLOTS_PATH = "apps/content/config/slots.json";
export const DEFAULT_REGION_PATH = "apps/site/config/region.json";

type Env = Record<string, string | undefined>;

export const DEFAULT_PORT = 8788;

/** The content server's port: CONTENT_PORT when set (a whole number 0..65535), otherwise 8788. */
export function contentPort(env: Env): number {
  const raw = env.CONTENT_PORT ?? String(DEFAULT_PORT);
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`CONTENT_PORT must be a whole number from 0 to 65535 (got "${raw}")`);
  }
  return port;
}

const isMissing =(error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

/** The slot configuration; the defaults when the file is missing. Anything else wrong throws `SlotConfigError`. */
export async function loadSlotConfig(env: Env, cwd: string): Promise<SlotConfig> {
  const path = resolve(cwd, env.CONTENT_SLOTS || DEFAULT_SLOTS_PATH);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return structuredClone(DEFAULT_SLOT_CONFIG);
    throw new SlotConfigError(`Cannot read ${path}: ${(error as Error).message}`, { cause: error });
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    throw new SlotConfigError(`${path} is not JSON`, { cause: error });
  }
  try {
    return parseSlotConfig(input);
  } catch (error) {
    throw new SlotConfigError(`${path}: ${(error as Error).message}`, { cause: error });
  }
}

/** The region's time zone, checked with `Intl`. */
export async function loadTimeZone(env: Env, cwd: string): Promise<string> {
  const path = resolve(cwd, env.REGION_CONFIG || DEFAULT_REGION_PATH);
  let input: unknown;
  try {
    input = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read the region configuration ${path}: ${(error as Error).message}`, { cause: error });
  }
  const zone = input !== null && typeof input === "object" ? (input as Record<string, unknown>).timeZone : undefined;
  if (typeof zone !== "string") throw new Error(`${path}: timeZone is missing`);
  if (!isTimeZone(zone)) throw new Error(`${path}: timeZone "${zone}" is not a time zone`);
  return zone;
}
