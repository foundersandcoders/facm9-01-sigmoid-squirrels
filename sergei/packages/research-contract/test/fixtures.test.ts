// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseResearchBatch, parseResearchBrief } from "../src/index";
import { demoBrief, demoRegion, invalidBatches, validBatches } from "../fixtures/index";
import { TIME_MESSAGE, type Obj } from "./helpers";

function allValidItems(): Obj[] {
  return validBatches().flatMap((fixture) => fixture.batch.items) as Obj[];
}

/** Every string value anywhere in a value. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

const isoTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

describe("demo region and brief (C15)", () => {
  it("demoBrief() parses", () => {
    expect(parseResearchBrief(demoBrief())).toEqual({ ok: true, value: demoBrief() });
  });

  it("the brief's region is the demo region", () => {
    expect(demoBrief().region).toEqual(demoRegion());
  });

  it("the demo region has a slug and a name", () => {
    const region = demoRegion();
    expect(region.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(region.name.length).toBeGreaterThan(0);
  });
});

describe("valid batches (C15)", () => {
  it("there are valid batches named mixed and optional-fields", () => {
    expect(validBatches().map((fixture) => fixture.name)).toEqual(
      expect.arrayContaining(["mixed", "optional-fields"]),
    );
  });

  it.each(validBatches())("$name parses to itself", ({ batch }) => {
    expect(parseResearchBatch(batch)).toEqual({ ok: true, value: batch });
  });

  it("every batch is for the demo brief and every item for the demo region", () => {
    const { briefId } = demoBrief();
    const { slug } = demoRegion();
    for (const { batch } of validBatches()) expect(batch.briefId).toBe(briefId);
    for (const item of allValidItems()) expect(item.regionSlug).toBe(slug);
  });

  it("covers both kinds, both price forms, an all-day event and both offset styles", () => {
    const items = allValidItems();
    const events = items.filter((item) => item.kind === "event").map((item) => item.event as Obj);
    expect(events.length).toBeGreaterThan(0);
    expect(items.some((item) => item.kind === "news")).toBe(true);
    expect(events.some((event) => event.price === "free")).toBe(true);
    expect(events.some((event) => typeof event.price === "object" && event.price !== null)).toBe(true);
    expect(events.some((event) => event.allDay === true)).toBe(true);

    const times = strings(validBatches()).filter((value) => isoTime.test(value));
    expect(times.some((value) => value.endsWith("Z"))).toBe(true);
    expect(times.some((value) => /[+-]\d{2}:\d{2}$/.test(value))).toBe(true);
  });

  it("every item in mixed has two sources and an image", () => {
    const mixed = validBatches().find((fixture) => fixture.name === "mixed");
    expect(mixed).toBeDefined();
    const items = (mixed?.batch.items ?? []) as Obj[];
    expect(items.map((item) => item.kind).sort()).toEqual(["event", "news"]);
    for (const item of items) {
      expect(item.sources).toHaveLength(2);
      expect((item.images as Obj[] | undefined)?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("every URL uses a reserved example domain", () => {
    const urls = [...strings(validBatches()), ...strings(demoBrief())].filter((value) => /^https?:\/\//.test(value));
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(new URL(url).hostname).toMatch(/(^|\.)(example|example\.com|example\.org|example\.net)$/);
  });
});

describe("invalid batches (C16)", () => {
  it.each(invalidBatches())("$name fails with its expected issues", ({ batch, issues }) => {
    expect(parseResearchBatch(batch)).toEqual({ ok: false, issues });
  });

  it("includes one fixture per required fault", () => {
    expect(invalidBatches().map((fixture) => fixture.name)).toEqual(
      expect.arrayContaining([
        "no-sources",
        "ends-before-start",
        "time-without-offset",
        "title-too-long",
        "unknown-kind",
        "wrong-schema-version",
        "unknown-field",
        "several-faults",
      ]),
    );
  });

  it.each([
    { name: "no-sources", path: "items.0.sources", message: "Must have at least one entry" },
    { name: "ends-before-start", path: "items.0.event.endsAt", message: "Must be after startsAt" },
    { name: "time-without-offset", path: "items.1.news.happenedAt", message: TIME_MESSAGE },
    { name: "title-too-long", path: "items.0.title", message: "Must be at most 140 characters" },
    { name: "unknown-kind", path: "items.0.kind", message: 'Must be "event" or "news"' },
    { name: "wrong-schema-version", path: "schemaVersion", message: "Must be 1" },
    { name: "unknown-field", path: "items.0.imagez", message: "Unknown field" },
  ])("$name expects the issue the spec names", ({ name, path, message }) => {
    const fixture = invalidBatches().find((candidate) => candidate.name === name);
    expect(fixture?.issues).toEqual([{ path, message }]);
  });

  it("several-faults expects three issues under items.1", () => {
    const fixture = invalidBatches().find((candidate) => candidate.name === "several-faults");
    expect(fixture?.issues).toHaveLength(3);
    expect(fixture?.issues).toEqual(
      expect.arrayContaining([
        { path: "items.1.sources", message: "Must have at least one entry" },
        { path: "items.1.summary", message: "Must be at most 300 characters" },
        { path: "items.1.confidence", message: "Must be at most 1" },
      ]),
    );
  });
});

describe("fixture functions return fresh copies", () => {
  it("validBatches()", () => {
    const first = validBatches();
    const firstBatch = first[0]?.batch as Obj;
    firstBatch.briefId = "changed";
    (firstBatch.items as Obj[]).length = 0;
    expect(validBatches()[0]?.batch.briefId).not.toBe("changed");
    expect(validBatches()[0]?.batch.items.length).toBeGreaterThan(0);
  });

  it("invalidBatches()", () => {
    const first = invalidBatches()[0] as unknown as Obj;
    (first.issues as Obj[]).length = 0;
    (first.batch as Obj).briefId = "changed";
    const next = invalidBatches()[0] as unknown as Obj;
    expect((next.issues as Obj[]).length).toBeGreaterThan(0);
    expect((next.batch as Obj).briefId).not.toBe("changed");
  });

  it("demoBrief() and demoRegion()", () => {
    const brief = demoBrief() as Obj;
    (brief.region as Obj).name = "changed";
    (brief.topics as string[]).push("changed");
    const region = demoRegion() as Obj;
    region.slug = "changed";
    expect(demoBrief().region.name).not.toBe("changed");
    expect(demoBrief().topics).not.toContain("changed");
    expect(demoRegion().slug).not.toBe("changed");
  });
});
