// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface SeedField {
  slug: string;
  type: string;
  required?: boolean;
}
interface SeedCollection {
  slug: string;
  fields: SeedField[];
}
interface SeedTaxonomy {
  name: string;
  collections: string[];
  terms: { slug: string }[];
}
interface SeedEntry {
  id?: string;
  slug?: string;
  status?: string;
  data: Record<string, unknown>;
  taxonomies?: Record<string, string[]>;
}
interface Seed {
  collections: SeedCollection[];
  taxonomies: SeedTaxonomy[];
  content: Record<string, SeedEntry[]>;
}

const seed = JSON.parse(readFileSync(fileURLToPath(new URL("../../seed/seed.json", import.meta.url)), "utf8")) as Seed;
const region = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../config/region.json", import.meta.url)), "utf8"),
) as { timeZone: string };

function collection(slug: string): SeedCollection {
  const found = seed.collections.find((c) => c.slug === slug);
  if (!found) throw new Error(`collection ${slug} is not in the seed`);
  return found;
}

function field(collectionSlug: string, slug: string): SeedField {
  const found = collection(collectionSlug).fields.find((f) => f.slug === slug);
  if (!found) throw new Error(`field ${collectionSlug}.${slug} is not in the seed`);
  return found;
}

function entries(collectionSlug: string): SeedEntry[] {
  return seed.content[collectionSlug] ?? [];
}

function published(collectionSlug: string): SeedEntry[] {
  return entries(collectionSlug).filter((e) => e.status === "published");
}

function nonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

const allEntries = (): SeedEntry[] => Object.values(seed.content).flat();

describe("seed: events collection", () => {
  it("has every field", () => {
    const slugs = collection("events").fields.map((f) => f.slug);
    expect(slugs).toEqual(
      expect.arrayContaining([
        "title",
        "summary",
        "body",
        "starts_at",
        "ends_at",
        "all_day",
        "venue_name",
        "venue_address",
        "price",
        "booking_url",
        "sources",
      ]),
    );
  });

  it("requires title and start, and types dates and all-day", () => {
    expect(field("events", "title").required).toBe(true);
    expect(field("events", "starts_at").required).toBe(true);
    expect(field("events", "starts_at").type).toBe("datetime");
    expect(field("events", "ends_at").type).toBe("datetime");
    expect(field("events", "all_day").type).toBe("boolean");
  });
});

describe("seed: news collection", () => {
  it("has every field, with a required title and a datetime happened_at", () => {
    const slugs = collection("news").fields.map((f) => f.slug);
    expect(slugs).toEqual(expect.arrayContaining(["title", "summary", "body", "happened_at", "sources"]));
    expect(field("news", "title").required).toBe(true);
    expect(field("news", "happened_at").type).toBe("datetime");
  });
});

describe("seed: sources", () => {
  it.each(["events", "news"])("%s.sources is a repeater or json field", (slug) => {
    expect(["repeater", "json"]).toContain(field(slug, "sources").type);
  });

  it("every source of every sample entry is complete and has a valid URL", () => {
    const withSources = [...entries("events"), ...entries("news")].filter((e) => e.data.sources !== undefined);
    expect(withSources.length).toBeGreaterThan(0);
    for (const entry of withSources) {
      const sources = entry.data.sources as Record<string, unknown>[];
      expect(Array.isArray(sources)).toBe(true);
      for (const source of sources) {
        for (const key of ["url", "title", "publisher", "retrieved_at", "excerpt"]) {
          expect(nonEmptyString(source[key]), `${entry.id ?? "entry"} source ${key}`).toBe(true);
        }
        expect(() => new URL(String(source.url))).not.toThrow();
      }
    }
  });

  it("every published event and news entry has at least one source", () => {
    for (const entry of [...published("events"), ...published("news")]) {
      const sources = entry.data.sources;
      expect(Array.isArray(sources) && sources.length > 0, `${entry.id ?? "entry"} sources`).toBe(true);
    }
  });
});

describe("seed: taxonomies", () => {
  const taxonomyPatterns: [string, RegExp][] = [
    ["categories", /^categor(y|ies)$/],
    ["tags", /^tags?$/],
  ];
  it.each(taxonomyPatterns)("has %s attached to events and news, with terms", (_label, pattern) => {
    const taxonomy = seed.taxonomies.find((t) => pattern.test(t.name));
    expect(taxonomy).toBeDefined();
    expect(taxonomy?.collections).toEqual(expect.arrayContaining(["events", "news"]));
    expect(taxonomy?.terms.length ?? 0).toBeGreaterThanOrEqual(1);
  });

  it("every term an entry uses is defined in its taxonomy", () => {
    for (const entry of allEntries()) {
      for (const [name, terms] of Object.entries(entry.taxonomies ?? {})) {
        const taxonomy = seed.taxonomies.find((t) => t.name === name);
        expect(taxonomy, `taxonomy ${name}`).toBeDefined();
        const defined = taxonomy?.terms.map((t) => t.slug) ?? [];
        for (const term of terms) expect(defined, `${name} term ${term}`).toContain(term);
      }
    }
  });
});

describe("seed: sample content", () => {
  it("has at least two complete published events", () => {
    const events = published("events");
    expect(events.length).toBeGreaterThanOrEqual(2);
    for (const entry of events) {
      expect(nonEmptyString(entry.data.title)).toBe(true);
      expect(nonEmptyString(entry.data.summary)).toBe(true);
      expect(nonEmptyString(entry.data.venue_name)).toBe(true);
      expect(Number.isNaN(new Date(String(entry.data.starts_at)).getTime())).toBe(false);
    }
  });

  it("has at least two published news entries with title and summary", () => {
    const items = published("news");
    expect(items.length).toBeGreaterThanOrEqual(2);
    for (const entry of items) {
      expect(nonEmptyString(entry.data.title)).toBe(true);
      expect(nonEmptyString(entry.data.summary)).toBe(true);
    }
  });

  it("has at least one entry that is not published", () => {
    expect(allEntries().some((e) => e.status !== "published")).toBe(true);
  });

  it("has a published event whose local date differs from its UTC date", () => {
    const dateIn = (timeZone: string, date: Date) =>
      new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
    const crossesMidnight = published("events").some((entry) => {
      const date = new Date(String(entry.data.starts_at));
      return dateIn("UTC", date) !== dateIn(region.timeZone, date);
    });
    expect(crossesMidnight).toBe(true);
  });
});

describe("seed: news pages", () => {
  const terms = (entry: SeedEntry, name: string): string[] => entry.taxonomies?.[name] ?? [];

  it("every published news entry has a slug, a Portable Text body, a category and a tag", () => {
    for (const entry of published("news")) {
      const label = entry.id ?? "entry";
      expect(nonEmptyString(entry.slug), `${label} slug`).toBe(true);
      const body = entry.data.body;
      expect(Array.isArray(body) && body.length > 0, `${label} body`).toBe(true);
      for (const block of body as Record<string, unknown>[]) {
        expect(block._type, `${label} block type`).toBe("block");
        const children = block.children;
        expect(Array.isArray(children), `${label} block children`).toBe(true);
        expect(
          (children as Record<string, unknown>[]).some((child) => nonEmptyString(child.text)),
          `${label} block text`,
        ).toBe(true);
      }
      expect(terms(entry, "category").length, `${label} category`).toBeGreaterThanOrEqual(1);
      expect(terms(entry, "tag").length, `${label} tag`).toBeGreaterThanOrEqual(1);
    }
  });

  it("published news slugs are unique", () => {
    const slugs = published("news").map((e) => e.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("the transport and free samples are different articles, with different dates", () => {
    const news = published("news");
    const inTransport = news.filter((e) => terms(e, "category").includes("transport"));
    const taggedFree = news.filter((e) => terms(e, "tag").includes("free"));
    expect(inTransport.length).toBeGreaterThanOrEqual(1);
    expect(taggedFree.length).toBeGreaterThanOrEqual(1);
    for (const entry of inTransport) expect(terms(entry, "tag")).not.toContain("free");
    for (const entry of taggedFree) expect(terms(entry, "category")).not.toContain("transport");
    const dates = new Set(news.map((e) => e.data.happened_at).filter((d) => d !== undefined));
    expect(dates.size).toBeGreaterThanOrEqual(2);
  });

  it("has a draft news entry with a slug", () => {
    expect(entries("news").some((e) => e.status === "draft" && nonEmptyString(e.slug))).toBe(true);
  });
});
