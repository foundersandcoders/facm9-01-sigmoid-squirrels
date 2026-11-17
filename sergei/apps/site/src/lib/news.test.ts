// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CmsEntry } from "./cms-entry";
import { buildArticleView, buildNewsListing, newsEntryIds, readNewsFilter, type NewsListItem, type NewsTerms, type Term, type TermLink } from "./news";

const london = { timeZone: "Europe/London", locale: "en-GB" };
const newYork = { timeZone: "America/New_York", locale: "en-US" };

/** An entry in the shape EmDash returns: `id` is the slug, `data.id` the database id. */
function article(slug: string, data: Record<string, unknown> = {}, status: string | undefined = "published"): CmsEntry {
  return {
    id: slug,
    slug,
    ...(status === undefined ? {} : { status }),
    data: {
      id: `db-${slug}`,
      slug,
      ...(status === undefined ? {} : { status }),
      title: `Title ${slug}`,
      ...data,
    },
  };
}

const noTerms: NewsTerms = { categories: new Map(), tags: new Map() };

const transport: Term = { slug: "transport", label: "Transport" };
const community: Term = { slug: "community", label: "Community" };
const politics: Term = { slug: "politics", label: "Politics" };
const family: Term = { slug: "family", label: "Family" };
const free: Term = { slug: "free", label: "Free" };
const secret: Term = { slug: "secret", label: "Secret" };

// bus: transport + family; library: community + free; fair: transport + free; draft: politics + secret
const bus = article("bus", { happened_at: "2027-05-20T08:00:00Z", summary: "Bus summary" });
const library = article("library", { happened_at: "2027-04-12T09:30:00Z", summary: "Library summary" });
const fair = article("fair", { happened_at: "2027-06-01T10:00:00Z", summary: "Fair summary" });
const draft = article("draft", { happened_at: "2027-07-01T10:00:00Z" }, "draft");

const terms: NewsTerms = {
  categories: new Map<string, Term[]>([
    ["db-bus", [transport]],
    ["db-library", [community]],
    ["db-fair", [transport]],
    ["db-draft", [politics]],
  ]),
  tags: new Map<string, Term[]>([
    ["db-bus", [family]],
    ["db-library", [free]],
    ["db-fair", [free]],
    ["db-draft", [secret]],
  ]),
};

const all = [library, bus, draft, fair];

function slugs(entries: CmsEntry[], filter?: { category: string | null; tag: string | null }, t: NewsTerms = terms) {
  return buildNewsListing({ entries, terms: t }, london, filter).items.map((i: NewsListItem) => i.slug);
}

describe("readNewsFilter", () => {
  it("reads nothing from an empty query", () => {
    expect(readNewsFilter(new URLSearchParams(""))).toEqual({ category: null, tag: null });
  });

  it("reads category and tag", () => {
    expect(readNewsFilter(new URLSearchParams("category=transport&tag=family"))).toEqual({
      category: "transport",
      tag: "family",
    });
  });

  it("treats blank values as absent", () => {
    expect(readNewsFilter(new URLSearchParams("category=&tag=%20"))).toEqual({ category: null, tag: null });
  });

  it("takes the first value, trims it and ignores unknown parameters", () => {
    expect(readNewsFilter(new URLSearchParams("category=a&category=b&page=2&tag=%20free%20"))).toEqual({
      category: "a",
      tag: "free",
    });
  });
});

describe("buildNewsListing: what is listed", () => {
  it("lists published entries and entries without a status, not drafts", () => {
    const noStatus = article("plain", { happened_at: "2027-01-01T10:00:00Z" }, undefined);
    const draftInDataOnly: CmsEntry = {
      id: "hidden",
      slug: "hidden",
      data: { id: "db-hidden", slug: "hidden", status: "draft", title: "Hidden" },
    };
    const listing = buildNewsListing({ entries: [bus, noStatus, draft, draftInDataOnly], terms: noTerms }, london);
    expect(listing.items.map((i: NewsListItem) => i.slug)).toEqual(["bus", "plain"]);
    expect(listing.items[0]).toMatchObject({
      slug: "bus",
      href: "/news/bus",
      title: "Title bus",
      summary: "Bus summary",
    });
  });

  it("drops entries without a title, blanks a whitespace summary, and survives broken input", () => {
    const untitled = article("untitled", { title: "   " });
    const blankSummary = article("blank", { summary: "   ", happened_at: "2027-01-01T10:00:00Z" });
    const broken = article("broken", {
      title: 42,
      summary: { nope: true },
      happened_at: "not a date",
      publishedAt: "never",
    });
    const brokenTitled = article("weird", { summary: ["x"], happened_at: 12, publishedAt: null });
    let listing: ReturnType<typeof buildNewsListing> | undefined;
    expect(() => {
      listing = buildNewsListing({ entries: [untitled, blankSummary, broken, brokenTitled], terms: noTerms }, london);
    }).not.toThrow();
    expect(listing?.items.map((i: NewsListItem) => i.slug)).toEqual(["blank", "weird"]);
    expect(listing?.items[0]?.summary).toBeNull();
    expect(listing?.items[1]?.summary).toBeNull();
  });

  it("takes the slug from data.slug, else from entry.id, and encodes it in href", () => {
    const fromData: CmsEntry = { id: "db-1", data: { id: "db-1", slug: "from-data", title: "A", happened_at: "2027-03-01T10:00:00Z" } };
    const fromId: CmsEntry = { id: "from-id", data: { id: "db-2", title: "B", happened_at: "2027-02-01T10:00:00Z" } };
    const needsEncoding: CmsEntry = {
      id: "x",
      data: { id: "db-3", slug: "café news", title: "C", happened_at: "2027-01-01T10:00:00Z" },
    };
    const items = buildNewsListing({ entries: [fromData, fromId, needsEncoding], terms: noTerms }, london).items;
    expect(items.map((i: NewsListItem) => i.slug)).toEqual(["from-data", "from-id", "café news"]);
    expect(items.map((i: NewsListItem) => i.href)).toEqual(["/news/from-data", "/news/from-id", "/news/caf%C3%A9%20news"]);
  });
});

describe("buildNewsListing: order and dates", () => {
  it("lists the latest first whatever the input order, undated entries last", () => {
    const undated = article("undated");
    const items = buildNewsListing({ entries: [undated, library, fair, bus], terms: noTerms }, london).items;
    expect(items.map((i: NewsListItem) => i.slug)).toEqual(["fair", "bus", "library", "undated"]);
    expect(items[3]?.date).toBeNull();
    expect(items[3]?.dateText).toBeNull();
  });

  it("falls back to the published time when happened_at is missing", () => {
    const publishedOnly = article("published-only", { publishedAt: new Date("2027-05-01T12:00:00Z") });
    const items = buildNewsListing({ entries: [library, publishedOnly, bus], terms: noTerms }, london).items;
    expect(items.map((i: NewsListItem) => i.slug)).toEqual(["bus", "published-only", "library"]);
    expect(items[1]?.date).toBe("2027-05-01T12:00:00.000Z");
  });

  it("prefers happened_at over the published time", () => {
    const both = article("both", {
      happened_at: "2027-01-01T10:00:00Z",
      publishedAt: new Date("2027-09-01T10:00:00Z"),
    });
    const [item] = buildNewsListing({ entries: [both], terms: noTerms }, london).items;
    expect(item?.date).toBe("2027-01-01T10:00:00.000Z");
  });

  it("formats the date in the region's time zone (London)", () => {
    const late = article("late", { happened_at: "2027-06-25T23:30:00Z" });
    const [item] = buildNewsListing({ entries: [late], terms: noTerms }, london).items;
    expect(item?.date).toBe("2027-06-25T23:30:00.000Z");
    expect(item?.dateText).toContain("26");
    expect(item?.dateText).toContain("June");
    expect(item?.dateText).toContain("00:30");
    expect(item?.dateText).not.toContain("25");
  });

  it("formats the date in the region's time zone and locale (New York)", () => {
    const late = article("late", { happened_at: "2027-06-25T23:30:00Z" });
    const [item] = buildNewsListing({ entries: [late], terms: noTerms }, newYork).items;
    expect(item?.dateText).toContain("25");
    expect(item?.dateText).toContain("7:30");
    expect(item?.dateText).not.toContain("26");
  });
});

describe("buildNewsListing: filter", () => {
  it("filters by category, still latest first", () => {
    expect(slugs(all, { category: "transport", tag: null })).toEqual(["fair", "bus"]);
  });

  it("filters by tag", () => {
    expect(slugs(all, { category: null, tag: "free" })).toEqual(["fair", "library"]);
  });

  it("combines category and tag", () => {
    expect(slugs(all, { category: "transport", tag: "free" })).toEqual(["fair"]);
  });

  it("an unknown slug matches nothing and offers a way back", () => {
    const listing = buildNewsListing({ entries: all, terms }, london, { category: "music", tag: null });
    expect(listing.items).toEqual([]);
    expect(listing.empty).toBe("no-match");
    expect(listing.filtered).toBe(true);
    expect(listing.clearHref).toBe("/news");
    expect(listing.filter).toEqual({ category: "music", tag: null });
  });

  it("says there is no news when nothing is listed at all", () => {
    expect(buildNewsListing({ entries: [], terms: noTerms }, london).empty).toBe("none");
    expect(buildNewsListing({ entries: [draft], terms }, london).empty).toBe("none");
    expect(buildNewsListing({ entries: [draft], terms }, london, { category: "politics", tag: null }).empty).toBe(
      "none",
    );
  });

  it("is not empty nor filtered with entries and no filter", () => {
    const listing = buildNewsListing({ entries: all, terms }, london);
    expect(listing.empty).toBeNull();
    expect(listing.filtered).toBe(false);
    expect(listing.filter).toEqual({ category: null, tag: null });
    expect(listing.clearHref).toBe("/news");
  });

  it("an entry missing from the term maps has no terms", () => {
    const orphan = article("orphan", { happened_at: "2027-08-01T10:00:00Z" });
    const noId: CmsEntry = { id: "no-id", data: { title: "No id", happened_at: "2027-08-02T10:00:00Z" } };
    expect(slugs([orphan, noId, bus])).toEqual(["no-id", "orphan", "bus"]);
    expect(slugs([orphan, noId, bus], { category: "transport", tag: null })).toEqual(["bus"]);
    expect(slugs([orphan, noId, bus], { category: null, tag: "family" })).toEqual(["bus"]);
  });
});

describe("buildNewsListing: filter options", () => {
  it("offers each term used by a listed entry once, not terms used only by drafts", () => {
    const listing = buildNewsListing({ entries: all, terms }, london);
    expect(listing.categories.map((c: TermLink) => c.slug)).toEqual(["community", "transport"]);
    expect(listing.categories.map((c: TermLink) => c.label)).toEqual(["Community", "Transport"]);
    expect(listing.tags.map((t: TermLink) => t.slug)).toEqual(["family", "free"]);
  });

  it("sorts options by label, not by slug", () => {
    const a = article("a", { happened_at: "2027-01-01T10:00:00Z" });
    const b = article("b", { happened_at: "2027-01-02T10:00:00Z" });
    const t: NewsTerms = {
      categories: new Map<string, Term[]>([
        ["db-a", [{ slug: "aaa", label: "Zebra" }]],
        ["db-b", [{ slug: "zzz", label: "Apple" }]],
      ]),
      tags: new Map(),
    };
    expect(buildNewsListing({ entries: [a, b], terms: t }, london).categories.map((c: TermLink) => c.slug)).toEqual([
      "zzz",
      "aaa",
    ]);
  });

  it("marks the active option and keeps the same options while filtering", () => {
    const plain = buildNewsListing({ entries: all, terms }, london);
    const filtered = buildNewsListing({ entries: all, terms }, london, { category: "transport", tag: null });
    expect(filtered.categories.map((c: TermLink) => [c.slug, c.active])).toEqual([
      ["community", false],
      ["transport", true],
    ]);
    expect(filtered.tags.every((t: TermLink) => !t.active)).toBe(true);
    expect(filtered.categories.map((c: TermLink) => c.slug)).toEqual(plain.categories.map((c: TermLink) => c.slug));
    expect(filtered.tags.map((t: TermLink) => t.slug)).toEqual(plain.tags.map((t: TermLink) => t.slug));
    expect(plain.categories.every((c: TermLink) => !c.active)).toBe(true);
  });

  it("builds option links that keep the other dimension", () => {
    const hrefs = (filter?: { category: string | null; tag: string | null }) => {
      const listing = buildNewsListing({ entries: all, terms }, london, filter);
      return {
        categories: Object.fromEntries(listing.categories.map((c: TermLink) => [c.slug, c.href])),
        tags: Object.fromEntries(listing.tags.map((t: TermLink) => [t.slug, t.href])),
      };
    };

    const none = hrefs();
    expect(none.categories.transport).toBe("/news?category=transport");
    expect(none.tags.family).toBe("/news?tag=family");

    const byCategory = hrefs({ category: "transport", tag: null });
    expect(byCategory.tags.family).toBe("/news?category=transport&tag=family");
    expect(byCategory.categories.community).toBe("/news?category=community");

    const byTag = hrefs({ category: null, tag: "free" });
    expect(byTag.categories.transport).toBe("/news?category=transport&tag=free");
  });

  it("URL-encodes option values", () => {
    const a = article("a", { happened_at: "2027-01-01T10:00:00Z" });
    const t: NewsTerms = {
      categories: new Map<string, Term[]>([["db-a", [{ slug: "arts & crafts", label: "Arts" }]]]),
      tags: new Map(),
    };
    const [option] = buildNewsListing({ entries: [a], terms: t }, london).categories;
    expect(option?.href).toBe("/news?category=arts+%26+crafts");
  });
});

describe("newsEntryIds", () => {
  it("returns each entry's database id in order, skipping entries without one", () => {
    const noId: CmsEntry = { id: "no-id", data: { title: "x" } };
    const numericId: CmsEntry = { id: "num", data: { id: 7, title: "x" } };
    const blankId: CmsEntry = { id: "blank", data: { id: "", title: "x" } };
    expect(newsEntryIds([library, noId, bus, numericId, blankId, fair])).toEqual(["db-library", "db-bus", "db-fair"]);
  });
});

describe("buildArticleView", () => {
  const body = [
    {
      _type: "block",
      _key: "k1",
      style: "normal",
      markDefs: [],
      children: [{ _type: "span", _key: "s1", text: "Sample: hello", marks: [] }],
    },
  ];

  it("builds the view of a published entry, dated in the region's time zone", () => {
    const entry = article("late", { happened_at: "2027-06-25T23:30:00Z", body });
    const view = buildArticleView(entry, noTerms, london);
    expect(view).toMatchObject({ slug: "late", href: "/news/late", title: "Title late", date: "2027-06-25T23:30:00.000Z" });
    expect(view?.dateText).toContain("26");
    expect(view?.dateText).toContain("June");
    expect(view?.dateText).toContain("00:30");
    expect(view?.dateText).not.toContain("25");
    expect(view?.body).toBe(body);
  });

  it("carries the summary, trimmed, as the standfirst", () => {
    const view = buildArticleView(article("s", { summary: "  Fair summary  " }), noTerms, london);
    expect(view?.summary).toBe("Fair summary");
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["blank", "   "],
    ["an object", { nope: true }],
    ["an array", ["x"]],
    ["a number", 12],
  ])("has a null summary when the summary is %s", (_label, value) => {
    const entry = article("s", value === undefined ? {} : { summary: value });
    const view = buildArticleView(entry, noTerms, london);
    expect(view).not.toBeNull();
    expect(view?.summary).toBeNull();
  });

  it("formats the article date for New York", () => {
    const entry = article("late", { happened_at: "2027-06-25T23:30:00Z" });
    const view = buildArticleView(entry, noTerms, newYork);
    expect(view?.dateText).toContain("25");
    expect(view?.dateText).toContain("7:30");
  });

  it("returns null for a missing, unpublished or untitled entry", () => {
    expect(buildArticleView(null, noTerms, london)).toBeNull();
    expect(buildArticleView(undefined, noTerms, london)).toBeNull();
    expect(buildArticleView(draft, terms, london)).toBeNull();
    const draftInData: CmsEntry = { id: "d", slug: "d", data: { id: "db-d", slug: "d", status: "draft", title: "D" } };
    expect(buildArticleView(draftInData, noTerms, london)).toBeNull();
    expect(buildArticleView(article("untitled", { title: "" }), noTerms, london)).toBeNull();
  });

  it.each([
    ["missing", undefined],
    ["a string", "text"],
    ["empty", []],
  ])("has no body when the body is %s", (_label, value) => {
    const entry = article("a", value === undefined ? {} : { body: value });
    expect(buildArticleView(entry, noTerms, london)?.body).toBeNull();
  });

  it("links its categories and tags to the filtered news page", () => {
    const view = buildArticleView(fair, terms, london);
    expect(view?.categories).toEqual([
      { slug: "transport", label: "Transport", href: "/news?category=transport", active: false },
    ]);
    expect(view?.tags).toEqual([{ slug: "free", label: "Free", href: "/news?tag=free", active: false }]);
    const bare = buildArticleView(article("bare"), terms, london);
    expect(bare?.categories).toEqual([]);
    expect(bare?.tags).toEqual([]);
  });

  describe("sources", () => {
    const sourcesOf = (sources: unknown) => buildArticleView(article("s", { sources }), noTerms, london)?.sources;

    it("links a complete source", () => {
      expect(
        sourcesOf([{ url: "https://example.org/a", title: "Press release", publisher: "Example Transport" }]),
      ).toEqual([{ text: "Press release", href: "https://example.org/a", publisher: "Example Transport" }]);
    });

    it("uses the URL as text when there is no title", () => {
      expect(sourcesOf([{ url: "https://example.org/b" }])).toEqual([
        { text: "https://example.org/b", href: "https://example.org/b", publisher: null },
      ]);
    });

    it("never links a URL that is not http or https", () => {
      expect(sourcesOf([{ url: "javascript:alert(1)", title: "Click me" }])).toEqual([
        { text: "Click me", href: null, publisher: null },
      ]);
      expect(sourcesOf([{ url: "javascript:alert(1)" }])).toEqual([
        { text: "javascript:alert(1)", href: null, publisher: null },
      ]);
      expect(sourcesOf([{ url: "ftp://example.org/file", title: "FTP" }])?.[0]?.href).toBeNull();
      expect(sourcesOf([{ url: "/relative/path", title: "Relative" }])?.[0]?.href).toBeNull();
      expect(sourcesOf([{ url: "http://", title: "Broken" }])?.[0]?.href).toBeNull();
    });

    it.each([
      ["undefined", undefined],
      ["a string", "https://example.org"],
      ["an object", { url: "https://example.org", title: "x" }],
      ["broken items", [null, "x", 3, {}]],
    ])("has no sources when sources is %s", (_label, value) => {
      expect(sourcesOf(value)).toEqual([]);
    });

    it("drops broken items and keeps valid ones in order", () => {
      expect(
        sourcesOf([
          { title: "First", url: "https://example.org/1" },
          null,
          { publisher: "Only a publisher" },
          "x",
          { title: "Second" },
        ]),
      ).toEqual([
        { text: "First", href: "https://example.org/1", publisher: null },
        { text: "Second", href: null, publisher: null },
      ]);
    });
  });

  describe("updated note", () => {
    const viewWith = (data: Record<string, unknown>, region = london) =>
      buildArticleView(article("u", data), noTerms, region);

    it("shows when the article changed after publication, in the region's time zone", () => {
      const view = viewWith({
        publishedAt: new Date("2027-06-10T10:00:00Z"),
        updatedAt: new Date("2027-06-10T12:30:00Z"),
      });
      expect(view?.updated?.at).toBe("2027-06-10T12:30:00.000Z");
      expect(view?.updated?.text).toContain("13:30");
      expect(view?.updated?.text).toContain("10");
      expect(view?.updated?.text).not.toContain("12:30");
    });

    it.each([
      ["30 seconds after", "2027-06-10T10:00:00Z", "2027-06-10T10:00:30Z"],
      ["exactly one minute after", "2027-06-10T10:00:00Z", "2027-06-10T10:01:00Z"],
      ["before publication", "2027-06-10T10:00:00Z", "2027-06-10T09:00:00Z"],
      ["without a published time", undefined, "2027-06-10T12:00:00Z"],
      ["without an updated time", "2027-06-10T10:00:00Z", undefined],
    ])("is absent when updated %s", (_label, published, updated) => {
      const data: Record<string, unknown> = {};
      if (published !== undefined) data.publishedAt = new Date(published);
      if (updated !== undefined) data.updatedAt = new Date(updated);
      expect(viewWith(data)?.updated).toBeNull();
    });

    it("accepts ISO strings as well as Date objects", () => {
      const view = viewWith({ publishedAt: "2027-06-10T10:00:00Z", updatedAt: "2027-06-10T12:30:00Z" });
      expect(view?.updated?.at).toBe("2027-06-10T12:30:00.000Z");
      expect(view?.updated?.text).toContain("13:30");
      expect(viewWith({ publishedAt: "2027-06-10T10:00:00Z", updatedAt: "2027-06-10T10:00:30Z" })?.updated).toBeNull();
    });
  });
});
