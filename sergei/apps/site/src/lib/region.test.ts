// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RegionConfigError, loadRegion, parseRegion } from "./region";

const siteDir = fileURLToPath(new URL("../../", import.meta.url));

const valid = {
  slug: "test-town",
  name: "Test Town",
  timeZone: "Europe/London",
  locale: "en-GB",
  country: "GB",
};

/** Calls `fn`, expects a RegionConfigError, and returns it. */
function regionError(fn: () => unknown): RegionConfigError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(RegionConfigError);
  return caught as RegionConfigError;
}

describe("parseRegion", () => {
  it("returns the values of a complete configuration", () => {
    expect(parseRegion(valid)).toEqual(valid);
  });

  it("keeps an optional bounding box when given", () => {
    const boundingBox = { west: -0.5, south: 51.3, east: 0.3, north: 51.7 };
    expect(parseRegion({ ...valid, boundingBox })).toEqual({ ...valid, boundingBox });
  });

  it.each(["slug", "name", "timeZone", "locale", "country"])("names a missing %s", (key) => {
    const input: Record<string, unknown> = { ...valid };
    delete input[key];
    const error = regionError(() => parseRegion(input));
    expect(error.fields).toContain(key);
    expect(error.message).toContain(key);
  });

  it("rejects a blank name", () => {
    const error = regionError(() => parseRegion({ ...valid, name: "   " }));
    expect(error.fields).toContain("name");
  });

  it("rejects a time zone that is not IANA", () => {
    const error = regionError(() => parseRegion({ ...valid, timeZone: "Mars/Olympus" }));
    expect(error.fields).toContain("timeZone");
    expect(error.message).toContain("timeZone");
  });

  it.each(["Europe/London", "Pacific/Auckland"])("accepts the time zone %s", (timeZone) => {
    expect(parseRegion({ ...valid, timeZone }).timeZone).toBe(timeZone);
  });

  it.each(["gb", "GBR", "G"])("rejects the country %s", (country) => {
    const error = regionError(() => parseRegion({ ...valid, country }));
    expect(error.fields).toContain("country");
    expect(error.message).toContain("country");
  });

  it("rejects a slug with spaces and capitals", () => {
    const error = regionError(() => parseRegion({ ...valid, slug: "River Bend" }));
    expect(error.fields).toContain("slug");
    expect(error.message).toContain("slug");
  });

  it("rejects a locale that is not BCP 47", () => {
    const error = regionError(() => parseRegion({ ...valid, locale: "not a locale" }));
    expect(error.fields).toContain("locale");
    expect(error.message).toContain("locale");
  });

  it("names every wrong field at once", () => {
    const error = regionError(() => parseRegion({ ...valid, timeZone: "Mars/Olympus", country: "gb" }));
    expect(error.fields).toEqual(expect.arrayContaining(["timeZone", "country"]));
    expect(error.message).toContain("timeZone");
    expect(error.message).toContain("country");
  });

  it("rejects input that is not an object", () => {
    expect(() => parseRegion(null)).toThrow(RegionConfigError);
    expect(() => parseRegion("Riverbend")).toThrow(RegionConfigError);
  });
});

describe("loadRegion", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "region-test-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads the committed config/region.json by default", () => {
    const region = loadRegion({}, siteDir);
    expect(parseRegion(region)).toEqual(region);
    expect(region.name.trim()).not.toBe("");
  });

  it("reads config/region.json under the given folder when REGION_CONFIG is unset", () => {
    mkdirSync(join(dir, "config"));
    writeFileSync(join(dir, "config", "region.json"), JSON.stringify(valid));
    expect(loadRegion({}, dir)).toEqual(valid);
  });

  it("reads the absolute file named by REGION_CONFIG", () => {
    const file = join(dir, "other.json");
    const other = { ...valid, slug: "elsewhere", name: "Elsewhere", timeZone: "Pacific/Auckland", locale: "en-NZ", country: "NZ" };
    writeFileSync(file, JSON.stringify(other));
    expect(loadRegion({ REGION_CONFIG: file }, siteDir)).toEqual(other);
  });

  it("resolves a relative REGION_CONFIG against the given folder", () => {
    mkdirSync(join(dir, "regions"));
    writeFileSync(join(dir, "regions", "demo.json"), JSON.stringify(valid));
    expect(loadRegion({ REGION_CONFIG: "regions/demo.json" }, dir)).toEqual(valid);
  });

  it("names the path when the file is missing", () => {
    const file = join(dir, "missing.json");
    const error = regionError(() => loadRegion({ REGION_CONFIG: file }, dir));
    expect(error.message).toContain(file);
  });

  it("throws a RegionConfigError for invalid JSON", () => {
    const file = join(dir, "broken.json");
    writeFileSync(file, "{ not json");
    expect(() => loadRegion({ REGION_CONFIG: file }, dir)).toThrow(RegionConfigError);
  });

  it("throws a RegionConfigError naming the field when the file content is invalid", () => {
    const file = join(dir, "bad.json");
    writeFileSync(file, JSON.stringify({ ...valid, country: "gb" }));
    const error = regionError(() => loadRegion({ REGION_CONFIG: file }, dir));
    expect(error.fields).toContain("country");
  });
});
