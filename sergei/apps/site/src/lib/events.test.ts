// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CmsEntry } from "./entry-values";
import {
  buildEventPage,
  buildEventsPage,
  type EventRow,
  type FilterLink,
  type SourceView,
  type TermRef,
  type TermsByEntry,
} from "./events";

const london = { timeZone: "Europe/London", locale: "en-GB" };
const newYork = { timeZone: "America/New_York", locale: "en-US" };
const auckland = { timeZone: "Pacific/Auckland", locale: "en-NZ" };
const kolkata = { timeZone: "Asia/Kolkata", locale: "en-IN" };

type RegionFormat = { timeZone: string; locale: string };

const early = new Date("2027-01-01T00:00:00Z");

/** Slug and database id differ, so a test fails if the wrong one is used. */
function ev(slug: string, data: Record<string, unknown> = {}): CmsEntry {
  return {
    id: slug,
    data: {
      id: `db-${slug}`,
      slug,
      status: "published",
      title: `Event ${slug}`,
      starts_at: "2027-06-01T10:00:00Z",
      ...data,
    },
  };
}

const noTerms = { category: new Map() as TermsByEntry, tag: new Map() as TermsByEntry };

function list(
  entries: CmsEntry[],
  options: {
    now?: Date;
    region?: RegionFormat;
    query?: string;
    terms?: { category: TermsByEntry; tag: TermsByEntry };
  } = {},
) {
  return buildEventsPage({
    entries,
    terms: options.terms ?? noTerms,
    region: options.region ?? london,
    query: new URLSearchParams(options.query ?? ""),
    now: options.now ?? early,
  });
}

function slugs(entries: CmsEntry[], options: Parameters<typeof list>[1] = {}): string[] {
  return list(entries, options).rows.map((r: EventRow) => r.slug);
}

function listedAt(entry: CmsEntry, now: string, region: RegionFormat = london): boolean {
  return slugs([entry], { now: new Date(now), region }).includes(entry.id);
}

function page(
  data: Record<string, unknown> = {},
  options: {
    now?: Date;
    region?: RegionFormat;
    terms?: { category: readonly TermRef[]; tag: readonly TermRef[] };
    entry?: CmsEntry;
  } = {},
) {
  return buildEventPage({
    entry: options.entry ?? ev("the-event", data),
    terms: options.terms ?? { category: [], tag: [] },
    region: options.region ?? london,
    now: options.now ?? early,
  });
}

describe("buildEventsPage: what is listed", () => {
  it("orders rows by start, earliest first, keeping input order for ties", () => {
    const entries = [
      ev("late", { starts_at: "2027-09-01T10:00:00Z" }),
      ev("tie-first", { starts_at: "2027-07-01T10:00:00Z" }),
      ev("soon", { starts_at: "2027-03-01T10:00:00Z" }),
      ev("tie-second", { starts_at: "2027-07-01T10:00:00Z" }),
    ];
    expect(slugs(entries)).toEqual(["soon", "tie-first", "tie-second", "late"]);
  });

  it("lists only published entries", () => {
    const draftInData = ev("draft-data", { status: "draft" });
    const draftTop: CmsEntry = { ...ev("draft-top"), status: "draft" };
    const pub = ev("pub");
    expect(slugs([draftInData, draftTop, pub])).toEqual(["pub"]);
  });

  it("drops an event once its timed end has passed, and keeps an ongoing one", () => {
    const now = new Date("2027-06-25T12:00:00Z");
    const endedJustNow = ev("ended", { starts_at: "2027-06-25T10:00:00Z", ends_at: "2027-06-25T11:59:00Z" });
    const ongoing = ev("ongoing", { starts_at: "2027-06-25T10:00:00Z", ends_at: "2027-06-25T12:01:00Z" });
    const endsNow = ev("ends-now", { starts_at: "2027-06-25T10:00:00Z", ends_at: "2027-06-25T12:00:00Z" });
    expect(slugs([endedJustNow, ongoing, endsNow], { now })).toEqual(["ongoing"]);
  });

  it("drops unusable entries without throwing and keeps the rest", () => {
    const noStart = ev("no-start");
    delete noStart.data.starts_at;
    const badStart = ev("bad-start", { starts_at: "not a date" });
    const noTitle = ev("no-title");
    delete noTitle.data.title;
    const future = ev("future", { starts_at: "2027-06-01T10:00:00Z" });
    expect(slugs([noStart, badStart, noTitle, future])).toEqual(["future"]);
  });

  it("keeps an event with no end until the end of its local day", () => {
    const e = ev("e", { starts_at: "2027-06-25T10:00:00Z" });
    expect(listedAt(e, "2027-06-25T22:59:00Z")).toBe(true);
    expect(listedAt(e, "2027-06-25T23:00:00Z")).toBe(false);
  });

  it("uses the local day, not the UTC day", () => {
    const e = ev("e", { starts_at: "2027-06-25T23:30:00Z" });
    expect(listedAt(e, "2027-06-26T22:30:00Z")).toBe(true);
    expect(listedAt(e, "2027-06-26T23:00:00Z")).toBe(false);
  });

  it("keeps an all-day event through the local day of its end", () => {
    const multi = ev("multi", { starts_at: "2027-07-10T00:00:00Z", ends_at: "2027-07-12T00:00:00Z", all_day: true });
    expect(listedAt(multi, "2027-07-12T21:00:00Z")).toBe(true);
    expect(listedAt(multi, "2027-07-12T23:30:00Z")).toBe(false);
  });

  it("keeps an all-day event with no end through its start day", () => {
    const single = ev("single", { starts_at: "2027-07-10T00:00:00Z", all_day: true });
    expect(listedAt(single, "2027-07-10T22:00:00Z")).toBe(true);
    expect(listedAt(single, "2027-07-10T23:30:00Z")).toBe(false);
  });

  it("follows the local day across the autumn clock change", () => {
    const e = ev("e", { starts_at: "2027-10-31T09:00:00Z" });
    expect(listedAt(e, "2027-10-31T23:30:00Z")).toBe(true);
    expect(listedAt(e, "2027-11-01T00:00:00Z")).toBe(false);
  });

  it("follows the local day across the spring clock change", () => {
    const e = ev("e", { starts_at: "2027-03-28T12:00:00Z" });
    expect(listedAt(e, "2027-03-28T22:30:00Z")).toBe(true);
    expect(listedAt(e, "2027-03-28T23:00:00Z")).toBe(false);
  });

  it("handles a zone not on whole hours", () => {
    const e = ev("e", { starts_at: "2027-06-25T10:00:00Z" });
    expect(listedAt(e, "2027-06-25T18:29:00Z", kolkata)).toBe(true);
    expect(listedAt(e, "2027-06-25T18:30:00Z", kolkata)).toBe(false);
  });

  it("handles a zone far ahead of UTC", () => {
    const e = ev("e", { starts_at: "2027-06-25T20:00:00Z" });
    expect(listedAt(e, "2027-06-26T11:30:00Z", auckland)).toBe(true);
    expect(listedAt(e, "2027-06-26T12:00:00Z", auckland)).toBe(false);
  });

  it("ignores an end earlier than the start", () => {
    const e = ev("e", { starts_at: "2027-06-25T10:00:00Z", ends_at: "2027-06-25T09:00:00Z" });
    expect(listedAt(e, "2027-06-25T12:00:00Z")).toBe(true);
    expect(listedAt(e, "2027-06-25T23:00:00Z")).toBe(false);
  });

  it("treats all_day 1 as all-day", () => {
    const [row] = list([ev("e", { starts_at: "2027-07-10T00:00:00Z", all_day: 1 })]).rows;
    expect(row?.allDay).toBe(true);
    expect(row?.startsAtText).toContain("10");
    expect(row?.startsAtText).not.toContain(":");
  });
});

describe("buildEventsPage: rows", () => {
  it("builds a row from the slug, with title, summary and venue", () => {
    const [row] = list([ev("lantern-walk", { title: "Lantern walk", summary: "By the river", venue_name: "Quay" })]).rows;
    expect(row).toMatchObject({
      slug: "lantern-walk",
      href: "/events/lantern-walk",
      title: "Lantern walk",
      summary: "By the river",
      venueName: "Quay",
      allDay: false,
    });
  });

  it("gives null summary and venue when missing or blank", () => {
    const rows = list([ev("a"), ev("b", { summary: "  ", venue_name: "" })]).rows;
    for (const row of rows) {
      expect(row.summary).toBeNull();
      expect(row.venueName).toBeNull();
    }
  });

  it("formats the start in the region's time zone and locale", () => {
    const e = ev("e", { starts_at: "2027-06-25T23:30:00Z" });
    const [gb] = list([e]).rows;
    expect(gb?.startsAt).toBe("2027-06-25T23:30:00.000Z");
    expect(gb?.startsAtText).toContain("26");
    expect(gb?.startsAtText).toContain("June");
    expect(gb?.startsAtText).toContain("00:30");
    const [us] = list([e], { region: newYork }).rows;
    expect(us?.startsAtText).toContain("25");
    expect(us?.startsAtText).toContain("7:30");
  });

  it("shows the date only for an all-day row", () => {
    const [row] = list([ev("e", { starts_at: "2027-07-10T00:00:00Z", all_day: true })]).rows;
    expect(row?.startsAtText).toContain("July");
    expect(row?.startsAtText).not.toContain(":");
  });

  it("encodes a slug that needs it in the href", () => {
    const [row] = list([ev("a b")]).rows;
    expect(row?.href).toBe("/events/a%20b");
  });
});

describe("buildEventsPage: filter", () => {
  const music = { slug: "music", label: "Music" };
  const community = { slug: "community", label: "Community" };
  const theatre = { slug: "theatre", label: "Theatre" };
  const dance = { slug: "dance", label: "Dance" };
  const outdoors = { slug: "outdoors", label: "Outdoors" };
  const free = { slug: "free", label: "Free" };
  const family = { slug: "family", label: "Family" };
  const past = { slug: "past", label: "Past" };

  const a = ev("a", { starts_at: "2027-06-01T10:00:00Z" });
  const b = ev("b", { starts_at: "2027-06-02T10:00:00Z" });
  const c = ev("c", { starts_at: "2027-06-03T10:00:00Z" });
  const ended = ev("ended", { starts_at: "2026-06-01T10:00:00Z", ends_at: "2026-06-01T12:00:00Z" });
  const draft = ev("draft", { status: "draft" });
  const entries = [c, a, ended, draft, b];

  const terms = {
    category: new Map<string, TermRef[]>([
      ["db-a", [music]],
      ["db-b", [community]],
      ["db-c", [community]],
      ["db-ended", [theatre]],
      ["db-draft", [dance]],
    ]) as TermsByEntry,
    tag: new Map<string, TermRef[]>([
      ["db-a", [outdoors]],
      ["db-b", [free, outdoors]],
      ["db-c", [family]],
      ["db-ended", [past]],
    ]) as TermsByEntry,
  };

  const filtered = (query: string) => slugs(entries, { query, terms });
  const filteredPage = (query: string) => list(entries, { query, terms });

  it("filters by category, by tag, and by both", () => {
    expect(filtered("")).toEqual(["a", "b", "c"]);
    expect(filtered("category=music")).toEqual(["a"]);
    expect(filtered("tag=outdoors")).toEqual(["a", "b"]);
    expect(filtered("category=community&tag=outdoors")).toEqual(["b"]);
    expect(filtered("category=music&tag=family")).toEqual([]);
  });

  it("gives no rows and a sentence for an unknown term", () => {
    const result = filteredPage("category=nope");
    expect(result.rows).toEqual([]);
    expect(typeof result.emptyText).toBe("string");
    expect(result.emptyText?.trim().length).toBeGreaterThan(0);
  });

  it("treats a blank value as no filter and ignores other parameters", () => {
    expect(filtered("category=")).toEqual(["a", "b", "c"]);
    expect(filtered("category=%20")).toEqual(["a", "b", "c"]);
    expect(filtered("page=2")).toEqual(["a", "b", "c"]);
    expect(filteredPage("category=").clearHref).toBeNull();
  });

  it("gives a different empty sentence when nothing is upcoming and no filter is active", () => {
    const none = list([ended], { terms });
    expect(none.rows).toEqual([]);
    expect(none.emptyText?.trim().length).toBeGreaterThan(0);
    const noMatch = filteredPage("category=music&tag=family");
    expect(noMatch.emptyText?.trim().length).toBeGreaterThan(0);
    expect(none.emptyText).not.toBe(noMatch.emptyText);
    expect(filteredPage("").emptyText).toBeNull();
    expect(filteredPage("category=music").emptyText).toBeNull();
  });

  it("lists filter links from upcoming events only, once each, sorted by label", () => {
    for (const query of ["", "category=music", "tag=outdoors"]) {
      const result = filteredPage(query);
      expect(result.categories.map((l: FilterLink) => l.label)).toEqual(["Community", "Music"]);
      expect(result.categories.map((l: FilterLink) => l.slug)).toEqual(["community", "music"]);
      expect(result.tags.map((l: FilterLink) => l.label)).toEqual(["Family", "Free", "Outdoors"]);
    }
  });

  it("marks exactly the active term", () => {
    const result = filteredPage("category=music");
    const isActive = (l: FilterLink) => l.active;
    const slugOf = (l: FilterLink) => l.slug;
    expect(result.categories.filter(isActive).map(slugOf)).toEqual(["music"]);
    expect(result.tags.some(isActive)).toBe(false);
    const byTag = filteredPage("tag=free");
    expect(byTag.tags.filter(isActive).map(slugOf)).toEqual(["free"]);
    const unknown = filteredPage("category=nope");
    expect(unknown.categories.some(isActive)).toBe(false);
    expect(unknown.tags.some(isActive)).toBe(false);
    expect(filteredPage("").categories.some(isActive)).toBe(false);
  });

  it("builds filter hrefs that keep the other taxonomy's value", () => {
    const hrefOf = (links: { slug: string; href: string }[], slug: string) => links.find((l) => l.slug === slug)?.href;
    expect(hrefOf(filteredPage("").categories, "music")).toBe("/events?category=music");
    expect(hrefOf(filteredPage("").tags, "outdoors")).toBe("/events?tag=outdoors");
    expect(hrefOf(filteredPage("tag=outdoors").categories, "music")).toBe("/events?category=music&tag=outdoors");
    expect(hrefOf(filteredPage("category=music").tags, "outdoors")).toBe("/events?category=music&tag=outdoors");
    expect(hrefOf(filteredPage("category=music").categories, "community")).toBe("/events?category=community");
  });

  it("offers a clear link only when a filter is active", () => {
    expect(filteredPage("").clearHref).toBeNull();
    expect(filteredPage("category=music").clearHref).toBe("/events");
    expect(filteredPage("tag=family").clearHref).toBe("/events");
    expect(filteredPage("category=nope").clearHref).toBe("/events");
  });

  it("lists an entry with no terms only when no filter is active", () => {
    const loose = ev("loose", { starts_at: "2027-06-04T10:00:00Z" });
    const withLoose = [...entries, loose];
    expect(slugs(withLoose, { terms })).toContain("loose");
    expect(slugs(withLoose, { terms, query: "category=community" })).not.toContain("loose");
    expect(slugs(withLoose, { terms, query: "tag=family" })).not.toContain("loose");
  });
});

describe("buildEventPage", () => {
  it("returns null for a draft, an entry without a title, and one without a valid start", () => {
    expect(page({ status: "draft" })).toBeNull();
    expect(buildEventPage({ entry: { ...ev("x"), status: "draft" }, terms: { category: [], tag: [] }, region: london, now: early })).toBeNull();
    expect(page({ title: "  " })).toBeNull();
    const noTitle = ev("x");
    delete noTitle.data.title;
    expect(page({}, { entry: noTitle })).toBeNull();
    expect(page({ starts_at: "not a date" })).toBeNull();
    const noStart = ev("x");
    delete noStart.data.starts_at;
    expect(page({}, { entry: noStart })).toBeNull();
  });

  it("returns a page for a published event", () => {
    const result = page({ title: "Lantern walk" });
    expect(result?.title).toBe("Lantern walk");
    expect(result?.slug).toBe("the-event");
  });

  it("marks a timed event ended once its end has passed", () => {
    const data = { starts_at: "2027-06-25T18:00:00Z", ends_at: "2027-06-25T20:00:00Z" };
    expect(page(data, { now: new Date("2027-06-25T19:59:00Z") })?.ended).toBe(false);
    expect(page(data, { now: new Date("2027-06-25T20:00:00Z") })?.ended).toBe(true);
  });

  it("marks an event with no end ended after its local day", () => {
    const data = { starts_at: "2027-06-25T10:00:00Z" };
    expect(page(data, { now: new Date("2027-06-25T22:59:00Z") })?.ended).toBe(false);
    expect(page(data, { now: new Date("2027-06-25T23:00:00Z") })?.ended).toBe(true);
  });

  it("marks an all-day event ended after its local day", () => {
    const data = { starts_at: "2027-07-10T00:00:00Z", all_day: true };
    expect(page(data, { now: new Date("2027-07-10T22:59:00Z") })?.ended).toBe(false);
    expect(page(data, { now: new Date("2027-07-10T23:00:00Z") })?.ended).toBe(true);
  });

  it("still answers for an ended event", () => {
    const result = page(
      { starts_at: "2025-02-08T19:00:00Z", ends_at: "2025-02-08T21:30:00Z" },
      { now: new Date("2026-11-14T12:00:00Z") },
    );
    expect(result).not.toBeNull();
    expect(result?.ended).toBe(true);
  });

  it("shows only the end time when the end is on the same local day", () => {
    const result = page({ starts_at: "2027-06-25T23:30:00Z", ends_at: "2027-06-26T01:00:00Z" });
    expect(result?.startsAt).toBe("2027-06-25T23:30:00.000Z");
    expect(result?.startsAtText).toContain("26");
    expect(result?.startsAtText).toContain("June");
    expect(result?.startsAtText).toContain("00:30");
    expect(result?.endsAt).toBe("2027-06-26T01:00:00.000Z");
    expect(result?.endsAtText).toContain("02:00");
    expect(result?.endsAtText).not.toContain("June");
  });

  it("shows the end date and time when the end is on a later local day", () => {
    const result = page({ starts_at: "2027-08-14T18:00:00Z", ends_at: "2027-08-15T09:00:00Z" });
    expect(result?.endsAtText).toContain("15");
    expect(result?.endsAtText).toContain("August");
    expect(result?.endsAtText).toContain("10:00");
  });

  it("formats in the region's time zone and locale", () => {
    const result = page({ starts_at: "2027-06-25T23:30:00Z" }, { region: newYork });
    expect(result?.startsAtText).toContain("25");
    expect(result?.startsAtText).toContain("7:30");
  });

  it("gives no end when there is none", () => {
    const result = page({ starts_at: "2027-06-25T10:00:00Z" });
    expect(result?.endsAt).toBeNull();
    expect(result?.endsAtText).toBeNull();
  });

  it("ignores an end earlier than the start", () => {
    const result = page({ starts_at: "2027-06-25T10:00:00Z", ends_at: "2027-06-25T09:00:00Z" });
    expect(result?.endsAt).toBeNull();
    expect(result?.endsAtText).toBeNull();
  });

  it("shows an all-day event as a date, with an end only on a later day", () => {
    const noEnd = page({ starts_at: "2027-07-10T00:00:00Z", all_day: true });
    expect(noEnd?.allDay).toBe(true);
    expect(noEnd?.startsAtText).toContain("July");
    expect(noEnd?.startsAtText).not.toContain(":");
    expect(noEnd?.endsAtText).toBeNull();

    const sameDay = page({ starts_at: "2027-07-10T00:00:00Z", ends_at: "2027-07-10T20:00:00Z", all_day: true });
    expect(sameDay?.endsAtText).toBeNull();
    expect(sameDay?.startsAtText).not.toContain(":");

    const laterDay = page({ starts_at: "2027-07-10T00:00:00Z", ends_at: "2027-07-12T00:00:00Z", all_day: 1 });
    expect(laterDay?.endsAtText).toContain("12");
    expect(laterDay?.endsAtText).toContain("July");
    expect(laterDay?.endsAtText).not.toContain(":");
  });

  it.each(["Free", "free", " FREE "])("shows price %j as Free", (price) => {
    expect(page({ price })?.price).toBe("Free");
  });

  it("shows any other price as written", () => {
    expect(page({ price: "5–10 GBP" })?.price).toBe("5–10 GBP");
  });

  it.each([[""], ["  "], [undefined]])("shows no price for %j", (price) => {
    const data = price === undefined ? {} : { price };
    expect(page(data)?.price).toBeNull();
  });

  it("keeps an http or https booking link", () => {
    expect(page({ booking_url: "https://example.org/x" })?.bookingUrl).toBe("https://example.org/x");
    expect(page({ booking_url: "http://example.org/y" })?.bookingUrl).toBe("http://example.org/y");
  });

  it.each([[undefined], [""], ["javascript:alert(1)"], ["mailto:a@example.org"], ["not a url"]])(
    "drops booking link %j",
    (url) => {
      const data = url === undefined ? {} : { booking_url: url };
      expect(page(data)?.bookingUrl).toBeNull();
    },
  );

  it("shows venue name and address when present", () => {
    const both = page({ venue_name: "Sample Hall", venue_address: "1 Sample Quay" });
    expect(both?.venueName).toBe("Sample Hall");
    expect(both?.venueAddress).toBe("1 Sample Quay");
    expect(page({ venue_name: "Sample Hall" })?.venueAddress).toBeNull();
    expect(page({ venue_name: "Sample Hall", venue_address: "  " })?.venueAddress).toBeNull();
    const none = page({});
    expect(none?.venueName).toBeNull();
    expect(none?.venueAddress).toBeNull();
  });

  it("passes a non-empty body through and drops anything else", () => {
    const body = [{ _type: "block", _key: "b1", style: "normal", markDefs: [], children: [] }];
    expect(page({ body })?.body).toEqual(body);
    expect(page({})?.body).toBeNull();
    expect(page({ body: [] })?.body).toBeNull();
    expect(page({ body: "text" })?.body).toBeNull();
  });

  it("shows the summary when present", () => {
    expect(page({ summary: " By the river " })?.summary).toBe("By the river");
    expect(page({})?.summary).toBeNull();
  });

  it("lists sources as links with publisher names, in order", () => {
    const result = page({
      sources: [
        {
          url: "https://example.org/a",
          title: "Listing A",
          publisher: "Example Listings",
          retrieved_at: "2027-05-01T09:00:00Z",
          excerpt: "An excerpt.",
        },
        { url: "https://example.org/b", publisher: "Example News" },
        { url: "https://example.org/c" },
        { url: "javascript:alert(1)", title: "Script" },
        { url: "ftp://example.org/f", title: "FTP" },
      ],
    });
    expect(result?.sources).toEqual([
      { title: "Listing A", href: "https://example.org/a", publisher: "Example Listings", excerpt: "An excerpt." },
      { title: "Example News", href: "https://example.org/b", publisher: null, excerpt: null },
      { title: "example.org", href: "https://example.org/c", publisher: null, excerpt: null },
      { title: "Script", href: null, publisher: null, excerpt: null },
      { title: "FTP", href: null, publisher: null, excerpt: null },
    ]);
  });

  it("skips source items that are not objects or have nothing to show", () => {
    const result = page({
      sources: ["https://example.org/s", null, 3, ["x"], { excerpt: "only an excerpt" }, { title: "Kept" }],
    });
    expect(result?.sources.map((s: SourceView) => s.title)).toEqual(["Kept"]);
  });

  it.each([[undefined], ["sources"], [{ title: "not a list" }]])("gives no sources for %j", (sources) => {
    const data = sources === undefined ? {} : { sources };
    expect(page(data)?.sources).toEqual([]);
  });

  it("links each category and tag to the filtered list", () => {
    const result = page(
      {},
      {
        terms: {
          category: [{ slug: "music", label: "Music" }],
          tag: [
            { slug: "outdoors", label: "Outdoors" },
            { slug: "free", label: "Free" },
          ],
        },
      },
    );
    expect(result?.categories).toEqual([{ label: "Music", href: "/events?category=music" }]);
    expect(result?.tags).toEqual([
      { label: "Outdoors", href: "/events?tag=outdoors" },
      { label: "Free", href: "/events?tag=free" },
    ]);
    const none = page({});
    expect(none?.categories).toEqual([]);
    expect(none?.tags).toEqual([]);
  });

  it("takes the slug from data.slug, falling back to the entry id", () => {
    const entry: CmsEntry = { id: "db-row-id", data: { id: "db-row-id", slug: "nice-slug", status: "published", title: "T", starts_at: "2027-06-01T10:00:00Z" } };
    expect(page({}, { entry })?.slug).toBe("nice-slug");
    const noSlug: CmsEntry = { id: "entry-key", data: { id: "db-x", status: "published", title: "T", starts_at: "2027-06-01T10:00:00Z" } };
    expect(page({}, { entry: noSlug })?.slug).toBe("entry-key");
  });
});
