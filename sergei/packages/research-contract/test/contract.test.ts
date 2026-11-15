// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, parseResearchBatch, parseResearchBrief, parseResearchItem } from "../src/index";
import {
  KIND_MESSAGE,
  TIME_MESSAGE,
  URL_MESSAGE,
  batch,
  brief,
  eventItem,
  newsItem,
  set,
  unset,
  type Obj,
} from "./helpers";

function refused(path: string, message: string) {
  return { ok: false, issues: [{ path, message }] };
}

describe("SCHEMA_VERSION", () => {
  it("is 1", () => {
    expect(SCHEMA_VERSION).toBe(1);
  });
});

describe("parseResearchItem: common fields (C4)", () => {
  const required = [
    "externalId",
    "title",
    "summary",
    "body",
    "regionSlug",
    "categories",
    "tags",
    "sources",
    "confidence",
    "researchedAt",
    "agent",
    "agent.name",
    "agent.model",
  ];

  it("accepts the valid event and news items as they are", () => {
    expect(parseResearchItem(eventItem()).ok).toBe(true);
    expect(parseResearchItem(newsItem()).ok).toBe(true);
  });

  it.each(required)("refuses an event item without %s with Required at that path", (path) => {
    expect(parseResearchItem(unset(eventItem(), path))).toEqual(refused(path, "Required"));
  });

  it.each(required)("refuses a news item without %s with Required at that path", (path) => {
    expect(parseResearchItem(unset(newsItem(), path))).toEqual(refused(path, "Required"));
  });

  it("refuses an item without schemaVersion with Required", () => {
    expect(parseResearchItem(unset(eventItem(), "schemaVersion"))).toEqual({
      ok: false,
      issues: [{ path: "schemaVersion", message: "Required" }],
    });
  });

  it("refuses an item with schemaVersion 2 with Must be 1", () => {
    expect(parseResearchItem(set(eventItem(), "schemaVersion", 2))).toEqual(refused("schemaVersion", "Must be 1"));
  });

  it("accepts an item without images", () => {
    expect(parseResearchItem(unset(eventItem(), "images")).ok).toBe(true);
    expect(parseResearchItem(unset(newsItem(), "images")).ok).toBe(true);
  });

  it("treats agent.runId as optional", () => {
    expect(parseResearchItem(unset(eventItem(), "agent.runId")).ok).toBe(true);
    expect(parseResearchItem(set(eventItem(), "agent.runId", "run-7")).ok).toBe(true);
  });

  it("refuses an empty title with Must not be empty", () => {
    expect(parseResearchItem(set(eventItem(), "title", ""))).toEqual(refused("title", "Must not be empty"));
  });

  it("refuses a title that is not a string with Expected string", () => {
    expect(parseResearchItem(set(eventItem(), "title", 7))).toEqual(refused("title", "Expected string"));
  });

  it("refuses a regionSlug that is not a slug", () => {
    expect(parseResearchItem(set(eventItem(), "regionSlug", "Demo Town"))).toEqual(
      refused("regionSlug", "Must be lower-case letters, digits and hyphens"),
    );
  });
});

describe("parseResearchItem: limits (C5)", () => {
  it.each([
    { path: "title", limit: 140 },
    { path: "summary", limit: 300 },
    { path: "sources.0.excerpt", limit: 500 },
  ])("accepts $path at $limit characters and refuses one more", ({ path, limit }) => {
    expect(parseResearchItem(set(eventItem(), path, "a".repeat(limit))).ok).toBe(true);
    expect(parseResearchItem(set(eventItem(), path, "a".repeat(limit + 1)))).toEqual(
      refused(path, `Must be at most ${limit} characters`),
    );
  });

  it.each([0, 1, 0.5])("accepts confidence %d", (confidence) => {
    expect(parseResearchItem(set(eventItem(), "confidence", confidence)).ok).toBe(true);
  });

  it("refuses confidence below 0", () => {
    expect(parseResearchItem(set(eventItem(), "confidence", -0.01))).toEqual(refused("confidence", "Must be at least 0"));
  });

  it("refuses confidence above 1", () => {
    expect(parseResearchItem(set(eventItem(), "confidence", 1.01))).toEqual(refused("confidence", "Must be at most 1"));
  });
});

describe("parseResearchItem: kinds (C6)", () => {
  it("refuses an event item without event with Required", () => {
    expect(parseResearchItem(unset(eventItem(), "event"))).toEqual(refused("event", "Required"));
  });

  it("refuses a news item without news with Required", () => {
    expect(parseResearchItem(unset(newsItem(), "news"))).toEqual(refused("news", "Required"));
  });

  it("refuses an unknown kind at kind", () => {
    expect(parseResearchItem(set(eventItem(), "kind", "sport"))).toEqual(refused("kind", KIND_MESSAGE));
  });

  it("refuses a missing kind at kind", () => {
    expect(parseResearchItem(unset(eventItem(), "kind"))).toEqual(refused("kind", KIND_MESSAGE));
  });

  it("refuses an event item that also carries news", () => {
    const item = set(eventItem(), "news", { happenedAt: "2030-05-02T08:00:00Z" });
    expect(parseResearchItem(item)).toEqual(refused("news", "Unknown field"));
  });

  it("accepts an event with every optional field absent", () => {
    const item = eventItem();
    for (const path of ["event.endsAt", "event.price", "event.bookingUrl", "event.organiser"]) unset(item, path);
    for (const path of ["event.venue.address", "event.venue.lat", "event.venue.lng"]) unset(item, path);
    expect(parseResearchItem(item).ok).toBe(true);
  });

  it("accepts an event with every optional field present", () => {
    const item = eventItem();
    set(item, "event.startsAt", "2030-05-01T18:00:00Z");
    set(item, "event.endsAt", "2030-05-01T21:00:00Z");
    set(item, "event.price", { min: 5, max: 12.5, currency: "EUR" });
    set(item, "event.bookingUrl", "https://venue.example/book");
    set(item, "event.organiser", "Lantern Society");
    set(item, "event.venue.address", "1 Example Row");
    set(item, "event.venue.lat", 10.5);
    set(item, "event.venue.lng", -20.25);
    expect(parseResearchItem(item).ok).toBe(true);
  });

  it("accepts a news item with every optional field absent", () => {
    const item = newsItem();
    for (const path of ["news.location", "news.people", "news.organisations"]) unset(item, path);
    expect(parseResearchItem(item).ok).toBe(true);
  });

  it("accepts a news item with every optional field present", () => {
    const item = newsItem();
    set(item, "news.location", "The old quay");
    set(item, "news.people", ["Ada Fenwick"]);
    set(item, "news.organisations", ["Quay Trust"]);
    expect(parseResearchItem(item).ok).toBe(true);
  });

  it("accepts a free price and a price object", () => {
    expect(parseResearchItem(set(eventItem(), "event.price", "free")).ok).toBe(true);
    expect(parseResearchItem(set(eventItem(), "event.price", { min: 0, max: 0, currency: "GBP" })).ok).toBe(true);
  });

  it("refuses a price that is neither free nor an object", () => {
    expect(parseResearchItem(set(eventItem(), "event.price", "cheap"))).toEqual(
      refused("event.price", 'Must be "free" or { min, max, currency }'),
    );
  });

  it("refuses a price whose max is below its min, at event.price.max", () => {
    expect(parseResearchItem(set(eventItem(), "event.price", { min: 10, max: 5, currency: "GBP" }))).toEqual(
      refused("event.price.max", "Must not be less than min"),
    );
  });

  it("refuses a price with a bad currency", () => {
    expect(parseResearchItem(set(eventItem(), "event.price", { min: 1, max: 2, currency: "gbp" }))).toEqual(
      refused("event.price.currency", "Must be three upper-case letters"),
    );
  });

  it("refuses a negative min price", () => {
    expect(parseResearchItem(set(eventItem(), "event.price", { min: -1, max: 2, currency: "GBP" }))).toEqual(
      refused("event.price.min", "Must be at least 0"),
    );
  });

  it("refuses lat without lng, at event.venue.lng", () => {
    const item = unset(unset(eventItem(), "event.venue.lat"), "event.venue.lng");
    set(item, "event.venue.lat", 10);
    expect(parseResearchItem(item)).toEqual(refused("event.venue.lng", "lat and lng must be given together"));
  });

  it("refuses lng without lat, at event.venue.lat", () => {
    const item = unset(unset(eventItem(), "event.venue.lat"), "event.venue.lng");
    set(item, "event.venue.lng", 10);
    expect(parseResearchItem(item)).toEqual(refused("event.venue.lat", "lat and lng must be given together"));
  });

  it("refuses an out-of-range lat", () => {
    const item = set(set(eventItem(), "event.venue.lat", 91), "event.venue.lng", 0);
    expect(parseResearchItem(item)).toEqual(refused("event.venue.lat", "Must be at most 90"));
  });

  it("refuses allDay that is not a boolean", () => {
    expect(parseResearchItem(set(eventItem(), "event.allDay", "yes"))).toEqual(
      refused("event.allDay", "Expected boolean"),
    );
  });
});

describe("parseResearchItem: sources and images (C7, C8)", () => {
  const image = { url: "https://img.example/quay.jpg", alt: "The quay at dusk", credit: "A. Fenwick", licence: "CC BY 4.0" };

  it.each(["url", "title", "publisher", "retrievedAt", "excerpt"])(
    "refuses a source without %s with Required",
    (field) => {
      expect(parseResearchItem(unset(eventItem(), `sources.0.${field}`))).toEqual(
        refused(`sources.0.${field}`, "Required"),
      );
    },
  );

  it.each(["url", "alt", "credit", "licence"])("refuses an image without %s with Required", (field) => {
    const item = set(eventItem(), "images", [structuredClone(image)]);
    expect(parseResearchItem(unset(item, `images.0.${field}`))).toEqual(refused(`images.0.${field}`, "Required"));
  });

  it("accepts an item with a full image", () => {
    expect(parseResearchItem(set(eventItem(), "images", [structuredClone(image)])).ok).toBe(true);
  });

  it.each(["ftp://news.example/story", "/stories/1", "news.example/story", "not a url"])(
    "refuses the source URL %s",
    (url) => {
      expect(parseResearchItem(set(eventItem(), "sources.0.url", url))).toEqual(refused("sources.0.url", URL_MESSAGE));
    },
  );

  it("refuses a non-http image URL", () => {
    const item = set(eventItem(), "images", [{ ...image, url: "ftp://img.example/quay.jpg" }]);
    expect(parseResearchItem(item)).toEqual(refused("images.0.url", URL_MESSAGE));
  });

  it("accepts http and https source URLs", () => {
    expect(parseResearchItem(set(eventItem(), "sources.0.url", "http://news.example/a")).ok).toBe(true);
    expect(parseResearchItem(set(eventItem(), "sources.0.url", "https://news.example/a?b=c")).ok).toBe(true);
  });

  it("refuses an item with no sources, with exactly one issue", () => {
    expect(parseResearchItem(set(eventItem(), "sources", []))).toEqual({
      ok: false,
      issues: [{ path: "sources", message: "Must have at least one entry" }],
    });
  });
});

describe("parseResearchItem: event times (C9)", () => {
  function timed(startsAt: string, endsAt?: string): Obj {
    const item = set(eventItem(), "event.startsAt", startsAt);
    if (endsAt === undefined) return unset(item, "event.endsAt");
    return set(item, "event.endsAt", endsAt);
  }

  it("refuses endsAt equal to startsAt", () => {
    expect(parseResearchItem(timed("2030-05-01T10:00:00Z", "2030-05-01T10:00:00Z"))).toEqual(
      refused("event.endsAt", "Must be after startsAt"),
    );
  });

  it("refuses endsAt before startsAt", () => {
    expect(parseResearchItem(timed("2030-05-01T10:00:00Z", "2030-05-01T09:00:00Z"))).toEqual(
      refused("event.endsAt", "Must be after startsAt"),
    );
  });

  it("compares by instant, not by text: a later-looking end with an offset can be earlier", () => {
    expect(parseResearchItem(timed("2030-05-01T09:30:00Z", "2030-05-01T10:00:00+01:00"))).toEqual(
      refused("event.endsAt", "Must be after startsAt"),
    );
  });

  it("accepts an earlier-looking end that is the later instant", () => {
    expect(parseResearchItem(timed("2030-05-01T10:00:00+01:00", "2030-05-01T09:30:00Z")).ok).toBe(true);
  });

  it("accepts an event without endsAt", () => {
    expect(parseResearchItem(timed("2030-05-01T10:00:00Z")).ok).toBe(true);
  });

  it("accepts endsAt after startsAt", () => {
    expect(parseResearchItem(timed("2030-05-01T10:00:00Z", "2030-05-01T12:00:00Z")).ok).toBe(true);
  });
});

const goodTimes = [
  "2030-05-01T10:00:00Z",
  "2030-05-01T10:00:00+01:00",
  "2030-05-01T10:00:00-05:30",
  "2030-05-01T10:00:00.123Z",
];
const badTimes = ["2030-05-01T10:00:00", "2030-05-01", "not a time"];

describe("parseResearchItem: times carry an offset (C10)", () => {
  // Each builder sets one time field and keeps the other times consistent with it.
  const fields: Array<[string, () => Obj]> = [
    ["researchedAt", eventItem],
    ["sources.0.retrievedAt", eventItem],
    ["event.startsAt", () => unset(eventItem(), "event.endsAt")],
    ["event.endsAt", () => set(eventItem(), "event.startsAt", "2030-04-01T00:00:00Z")],
    ["news.happenedAt", newsItem],
  ];
  const accepted = fields.flatMap(([path, build]) => goodTimes.map((value) => ({ path, build, value })));
  const rejected = fields.flatMap(([path, build]) => badTimes.map((value) => ({ path, build, value })));

  it.each(accepted)("accepts $path = $value", ({ path, build, value }) => {
    expect(parseResearchItem(set(build(), path, value)).ok).toBe(true);
  });

  it.each(rejected)("refuses $path = $value", ({ path, build, value }) => {
    expect(parseResearchItem(set(build(), path, value))).toEqual(refused(path, TIME_MESSAGE));
  });
});

describe("parseResearchItem: failures (C13)", () => {
  it("lists every independent fault", () => {
    const item = eventItem();
    set(item, "title", "a".repeat(141));
    set(item, "sources", []);
    set(item, "researchedAt", "2030-05-01T10:00:00");
    const result = parseResearchItem(item);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(3);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        { path: "title", message: "Must be at most 140 characters" },
        { path: "sources", message: "Must have at least one entry" },
        { path: "researchedAt", message: TIME_MESSAGE },
      ]),
    );
  });

  it.each([
    { input: null },
    { input: undefined },
    { input: "text" },
    { input: 42 },
    { input: [] },
    { input: true },
  ])("does not throw on $input and reports an issue about the whole input", ({ input }) => {
    let result: ReturnType<typeof parseResearchItem> | undefined;
    expect(() => {
      result = parseResearchItem(input);
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    if (!result || result.ok) return;
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues[0]?.path).toBe("");
  });

  it("reports a misspelt optional key as an unknown field", () => {
    const item = eventItem();
    item.imagez = item.images ?? [];
    delete item.images;
    expect(parseResearchItem(item)).toEqual(refused("imagez", "Unknown field"));
  });

  it("reports each unknown key separately", () => {
    const item = set(set(eventItem(), "colour", "red"), "event.mood", "calm");
    const result = parseResearchItem(item);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toHaveLength(2);
    expect(result.issues).toEqual(
      expect.arrayContaining([
        { path: "colour", message: "Unknown field" },
        { path: "event.mood", message: "Unknown field" },
      ]),
    );
  });

  it("returns the parsed value on success", () => {
    const item = eventItem();
    expect(parseResearchItem(item)).toEqual({ ok: true, value: item });
  });
});

describe("parseResearchBrief (C2)", () => {
  const required = ["briefId", "region", "kinds", "topics", "window", "window.from", "window.to", "maxItems", "language", "issuedAt"];

  it("accepts the demo brief", () => {
    expect(parseResearchBrief(brief()).ok).toBe(true);
  });

  it.each(required)("refuses a brief without %s with Required", (path) => {
    expect(parseResearchBrief(unset(brief(), path))).toEqual(refused(path, "Required"));
  });

  it("accepts a brief without excludeUrls and with excludeUrls", () => {
    expect(parseResearchBrief(unset(brief(), "excludeUrls")).ok).toBe(true);
    expect(parseResearchBrief(set(brief(), "excludeUrls", ["https://news.example/old"])).ok).toBe(true);
  });

  it("refuses a non-http excludeUrls entry", () => {
    expect(parseResearchBrief(set(brief(), "excludeUrls", ["ftp://news.example/old"]))).toEqual(
      refused("excludeUrls.0", URL_MESSAGE),
    );
  });

  it("accepts empty topics", () => {
    expect(parseResearchBrief(set(brief(), "topics", [])).ok).toBe(true);
  });

  it("refuses empty kinds", () => {
    expect(parseResearchBrief(set(brief(), "kinds", []))).toEqual(refused("kinds", "Must have at least one entry"));
  });

  it("refuses a repeated kind at kinds", () => {
    expect(parseResearchBrief(set(brief(), "kinds", ["event", "event"]))).toEqual(
      refused("kinds", "Must not repeat a kind"),
    );
  });

  it("refuses an unknown kind at kinds.0", () => {
    expect(parseResearchBrief(set(brief(), "kinds", ["sport"]))).toEqual(refused("kinds.0", KIND_MESSAGE));
  });

  it("accepts both kinds", () => {
    expect(parseResearchBrief(set(brief(), "kinds", ["news", "event"])).ok).toBe(true);
  });

  it.each([
    { maxItems: 0, message: "Must be at least 1" },
    { maxItems: -1, message: "Must be at least 1" },
    { maxItems: 1.5, message: "Must be a whole number" },
  ])("refuses maxItems $maxItems", ({ maxItems, message }) => {
    expect(parseResearchBrief(set(brief(), "maxItems", maxItems))).toEqual(refused("maxItems", message));
  });

  it("accepts maxItems 1", () => {
    expect(parseResearchBrief(set(brief(), "maxItems", 1)).ok).toBe(true);
  });

  it("refuses window.to equal to window.from", () => {
    const input = set(set(brief(), "window.from", "2030-05-01T00:00:00Z"), "window.to", "2030-05-01T00:00:00Z");
    expect(parseResearchBrief(input)).toEqual(refused("window.to", "Must be after window.from"));
  });

  it("refuses window.to before window.from, comparing by instant", () => {
    const input = set(set(brief(), "window.from", "2030-05-01T00:30:00Z"), "window.to", "2030-05-01T01:00:00+01:00");
    expect(parseResearchBrief(input)).toEqual(refused("window.to", "Must be after window.from"));
  });

  it("refuses an unknown key on the brief", () => {
    expect(parseResearchBrief(set(brief(), "schemaVersion", 1))).toEqual(refused("schemaVersion", "Unknown field"));
  });
});

describe("parseResearchBrief: region (C3)", () => {
  it.each(["slug", "name", "timeZone", "locale", "country"])("refuses a region without %s with Required", (field) => {
    expect(parseResearchBrief(unset(brief(), `region.${field}`))).toEqual(refused(`region.${field}`, "Required"));
  });

  it.each(["gb", "GBR", "G1", ""])("refuses country %j", (country) => {
    expect(parseResearchBrief(set(brief(), "region.country", country))).toEqual(
      refused("region.country", "Must be two upper-case letters"),
    );
  });

  it.each(["ZZ", "QX"])("accepts country %s", (country) => {
    expect(parseResearchBrief(set(brief(), "region.country", country)).ok).toBe(true);
  });

  it("refuses a region slug that is not a slug", () => {
    expect(parseResearchBrief(set(brief(), "region.slug", "-bad-"))).toEqual(
      refused("region.slug", "Must be lower-case letters, digits and hyphens"),
    );
  });

  it("accepts a region without boundingBox", () => {
    expect(parseResearchBrief(unset(brief(), "region.boundingBox")).ok).toBe(true);
  });

  it("accepts a bounding box that crosses the antimeridian", () => {
    const box = { west: 170, south: -10, east: -170, north: 10 };
    expect(parseResearchBrief(set(brief(), "region.boundingBox", box)).ok).toBe(true);
  });

  it("refuses a bounding box with north above 90", () => {
    const box = { west: -1, south: 50, east: 1, north: 91 };
    expect(parseResearchBrief(set(brief(), "region.boundingBox", box))).toEqual(
      refused("region.boundingBox.north", "Must be at most 90"),
    );
  });

  it("refuses a bounding box with west below -180", () => {
    const box = { west: -181, south: 50, east: 1, north: 51 };
    expect(parseResearchBrief(set(brief(), "region.boundingBox", box))).toEqual(
      refused("region.boundingBox.west", "Must be at least -180"),
    );
  });
});

describe("parseResearchBrief: times carry an offset (C10)", () => {
  const fields: Array<[string, () => Obj]> = [
    ["window.from", () => set(brief(), "window.to", "2031-01-01T00:00:00Z")],
    ["window.to", () => set(brief(), "window.from", "2030-01-01T00:00:00Z")],
    ["issuedAt", brief],
  ];
  const accepted = fields.flatMap(([path, build]) => goodTimes.map((value) => ({ path, build, value })));
  const rejected = fields.flatMap(([path, build]) => badTimes.map((value) => ({ path, build, value })));

  it.each(accepted)("accepts $path = $value", ({ path, build, value }) => {
    expect(parseResearchBrief(set(build(), path, value)).ok).toBe(true);
  });

  it.each(rejected)("refuses $path = $value", ({ path, build, value }) => {
    expect(parseResearchBrief(set(build(), path, value))).toEqual(refused(path, TIME_MESSAGE));
  });
});

describe("parseResearchBatch (C11)", () => {
  it("accepts a batch of one event and one news item", () => {
    const input = batch();
    expect(parseResearchBatch(input)).toEqual({ ok: true, value: input });
  });

  it("accepts an empty batch", () => {
    expect(parseResearchBatch(set(batch(), "items", [])).ok).toBe(true);
  });

  it("refuses schemaVersion 2 with exactly one issue", () => {
    expect(parseResearchBatch(set(batch(), "schemaVersion", 2))).toEqual({
      ok: false,
      issues: [{ path: "schemaVersion", message: "Must be 1" }],
    });
  });

  it.each(["schemaVersion", "briefId", "items"])("refuses a batch without %s with Required", (path) => {
    expect(parseResearchBatch(unset(batch(), path))).toEqual(refused(path, "Required"));
  });

  it("reports an item fault under its index", () => {
    expect(parseResearchBatch(set(batch(), "items.1.sources", []))).toEqual(
      refused("items.1.sources", "Must have at least one entry"),
    );
  });

  it("refuses items that is not an array", () => {
    expect(parseResearchBatch(set(batch(), "items", {}))).toEqual(refused("items", "Expected array"));
  });
});
