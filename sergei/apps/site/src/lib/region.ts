import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

/** The place a site covers. Field names follow `specs/content-platform.md`. */
export interface Region {
  slug: string;
  name: string;
  timeZone: string;
  locale: string;
  country: string;
  boundingBox?: { west: number; south: number; east: number; north: number };
  /** How many items the home page lists. Always set: each defaults to 5. */
  home: { eventCount: number; newsCount: number };
}

const DEFAULT_HOME_COUNT = 5;

const homeCount = z
  .number("must be a whole number from 1 to 50")
  .int("must be a whole number from 1 to 50")
  .min(1, "must be a whole number from 1 to 50")
  .max(50, "must be a whole number from 1 to 50")
  .default(DEFAULT_HOME_COUNT);

function isTimeZone(value: string): boolean {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

function isLocale(value: string): boolean {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}

export const regionSchema: z.ZodType<Region, unknown> = z.object({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lower-case letters, digits and single hyphens"),
  name: z.string().refine((value) => value.trim() !== "", "must not be blank"),
  timeZone: z.string().refine(isTimeZone, "must be an IANA time zone"),
  locale: z.string().refine(isLocale, "must be a BCP 47 locale"),
  country: z.string().regex(/^[A-Z]{2}$/, "must be two upper-case letters (ISO 3166-1 alpha-2)"),
  boundingBox: z.object({ west: z.number(), south: z.number(), east: z.number(), north: z.number() }).optional(),
  home: z
    .object({ eventCount: homeCount, newsCount: homeCount })
    .default({ eventCount: DEFAULT_HOME_COUNT, newsCount: DEFAULT_HOME_COUNT }),
});

/** A region configuration that cannot be read or is not valid. `fields` names each wrong key. */
export class RegionConfigError extends Error {
  readonly fields: string[];

  constructor(message: string, fields: string[] = []) {
    super(message);
    this.name = "RegionConfigError";
    this.fields = fields;
  }
}

/** Validates a region configuration; throws a RegionConfigError naming every wrong field. */
export function parseRegion(input: unknown): Region {
  const result = regionSchema.safeParse(input);
  if (result.success) return result.data;
  const fields: string[] = [];
  const problems: string[] = [];
  for (const issue of result.error.issues) {
    const key = issue.path.map(String).join(".");
    if (key === "") {
      problems.push(`region configuration: ${issue.message}`);
      continue;
    }
    const top = String(issue.path[0]);
    if (!fields.includes(top)) fields.push(top);
    problems.push(`${key}: ${issue.message}`);
  }
  throw new RegionConfigError(`Invalid region configuration (${problems.join("; ")})`, fields);
}

/**
 * Reads the region configuration from the file named by REGION_CONFIG (relative paths resolve
 * against `cwd`), or from `config/region.json` under `cwd`.
 */
export function loadRegion(
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): Region {
  const configured = env.REGION_CONFIG;
  const path = resolve(cwd, configured !== undefined && configured !== "" ? configured : "config/region.json");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new RegionConfigError(`Cannot read the region configuration at ${path}: ${(error as Error).message}`);
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (error) {
    throw new RegionConfigError(`The region configuration at ${path} is not valid JSON: ${(error as Error).message}`);
  }
  try {
    return parseRegion(input);
  } catch (error) {
    if (error instanceof RegionConfigError) {
      throw new RegionConfigError(`${error.message} in ${path}`, error.fields);
    }
    throw error;
  }
}
