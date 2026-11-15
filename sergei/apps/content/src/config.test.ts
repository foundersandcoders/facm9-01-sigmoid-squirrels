// @vitest-environment node
// Loading the slot configuration and the region's time zone (C47), with temporary files.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { loadSlotConfig, loadTimeZone } from "./config";
import { DEFAULT_SLOT_CONFIG, SlotConfigError } from "./slot-calendar";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "content-config-"));
  dirs.push(dir);
  return dir;
}

function write(dir: string, relative: string, content: string): string {
  const path = join(dir, relative);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
}

async function failure(fn: () => unknown): Promise<Error> {
  try {
    await fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a failure");
}

const VALID = { news: { times: ["07:30", "18:00"], capacity: 2 }, events: { latestDaysBeforeStart: 2 } };

describe("loadSlotConfig", () => {
  it("gives the defaults when the slots file is missing", async () => {
    const dir = tempDir();
    expect(await loadSlotConfig({}, dir)).toEqual(DEFAULT_SLOT_CONFIG);
  });

  it("reads the default path under the working directory", async () => {
    const dir = tempDir();
    write(dir, "apps/content/config/slots.json", JSON.stringify(VALID));
    expect(await loadSlotConfig({}, dir)).toEqual(VALID);
  });

  it("reads the file CONTENT_SLOTS names, relative to the working directory", async () => {
    const dir = tempDir();
    write(dir, "elsewhere/my-slots.json", JSON.stringify(VALID));
    expect(await loadSlotConfig({ CONTENT_SLOTS: "elsewhere/my-slots.json" }, dir)).toEqual(VALID);
  });

  it("refuses a file that is not JSON, naming the path", async () => {
    const dir = tempDir();
    write(dir, "apps/content/config/slots.json", "{ news: ");
    const error = await failure(() => loadSlotConfig({}, dir));
    expect(error).toBeInstanceOf(SlotConfigError);
    expect(error.message).toContain("slots.json");
  });

  it("refuses an invalid configuration, naming the path and the field", async () => {
    const dir = tempDir();
    write(dir, "apps/content/config/slots.json", JSON.stringify({ ...VALID, news: { times: ["8:00"], capacity: 1 } }));
    const error = await failure(() => loadSlotConfig({}, dir));
    expect(error).toBeInstanceOf(SlotConfigError);
    expect(error.message).toContain("slots.json");
    expect(error.message).toContain("news.times");
  });

  it("the committed slots.json is the default configuration", async () => {
    const committed = JSON.parse(readFileSync(join(REPO_ROOT, "apps/content/config/slots.json"), "utf8"));
    expect(committed).toEqual(DEFAULT_SLOT_CONFIG);
    expect(await loadSlotConfig({}, REPO_ROOT)).toEqual(DEFAULT_SLOT_CONFIG);
  });
});

describe("loadTimeZone", () => {
  it("reads the zone from the region file REGION_CONFIG names", async () => {
    const dir = tempDir();
    write(dir, "region.json", JSON.stringify({ slug: "x", timeZone: "America/New_York" }));
    expect(await loadTimeZone({ REGION_CONFIG: "region.json" }, dir)).toBe("America/New_York");
  });

  it("reads the site's region file by default", async () => {
    expect(await loadTimeZone({}, REPO_ROOT)).toBe("Europe/London");
  });

  it("refuses a zone that does not exist", async () => {
    const dir = tempDir();
    write(dir, "region.json", JSON.stringify({ timeZone: "Mars/Olympus_Mons" }));
    const error = await failure(() => loadTimeZone({ REGION_CONFIG: "region.json" }, dir));
    expect(error.message).toContain("Mars/Olympus_Mons");
  });

  it("refuses a region file with no zone", async () => {
    const dir = tempDir();
    write(dir, "region.json", JSON.stringify({ slug: "x" }));
    expect(await failure(() => loadTimeZone({ REGION_CONFIG: "region.json" }, dir))).toBeInstanceOf(Error);
  });
});
