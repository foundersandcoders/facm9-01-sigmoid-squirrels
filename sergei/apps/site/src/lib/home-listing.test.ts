// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { EventRow } from "./events";
import { buildHomeListing, type CmsEntry } from "./home-listing";
import type { NewsListItem } from "./news";
import { parseRegion } from "./region";

type HomeRegion = { timeZone: string; locale: string; home: { eventCount: number; newsCount: number } };

const fiveAndFive = { eventCount: 5, newsCount: 5 };
const london: HomeRegion = { timeZone: "Europe/London", locale: "en-GB", home: fiveAndFive };
const newYork: HomeRegion = { timeZone: "America/New_York", locale: "en-US", home: fiveAndFive };
const auckland: HomeRegion = { timeZone: "Pacific/Auckland", locale: "en-NZ", home: fiveAndFive };

function withCounts(eventCount: number, newsCount: number, base: HomeRegion = london): HomeRegion {
  return { ...base, home: { eventCount, newsCount } };
}

/** The validated region carries `home` with its defaults applied; the region module guarantees it. */
function asHomeRegion(region: { timeZone: string; locale: string }): HomeRegion {
  return region as HomeRegion;
}

/** A region configuration with no `home`, through the region module, so the defaults apply. */
const defaultRegion = asHomeRegion(
  parseRegion({
    slug: "test-town",
    name: "Test Town",
    timeZone: "Europe/London",
    locale: "en-GB",
    country: "GB",
  }),
);

const defaultNow = new Date("2027-01-01T00:00:00Z");

/** An event in EmDash's shape. Slug and database id differ, so a test fails if the wrong one is used. */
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

/** A news article in EmDash's shape. */
function art(slug: string, data: Record<string, unknown> = {}): CmsEntry {
  return {
    id: slug,
    data: {
      id: `db-${slug}`,
      slug,
      status: "published",
      title: `News ${slug}`,
      ...data,
    },
  };
}

function home(
  options: { events?: CmsEntry[]; news?: CmsEntry[]; region?: HomeRegion; now?: Date | string } = {},
) {
  const now = options.now ?? defaultNow;
  return buildHomeListing({
    events: options.events ?? [],
    news: options.news ?? [],
    region: options.region ?? london,
    now: typeof now === "string" ? new Date(now) : now,
  });
}

function eventSlugs(options: Parameters<typeof home>[0] = {}): string[] {
  return home(options).events.items.map((item: EventRow) => item.slug);
}

function newsSlugs(options: Parameters<typeof home>[0] = {}): string[] {
  return home(options).news.items.map((item: NewsListItem) => item.slug);
}

/** Seven upcoming events given out of order; soonest first they are e1 … e7. */
const sevenEvents = [
  ev("e4", { starts_at: "2027-04-01T10:00:00Z" }),
  ev("e1", { starts_at: "2027-01-10T10:00:00Z" }),
  ev("e7", { starts_at: "2027-07-01T10:00:00Z" }),
  ev("e2", { starts_at: "2027-02-01T10:00:00Z" }),
  ev("e6", { starts_at: "2027-06-01T10:00:00Z" }),
  ev("e3", { starts_at: "2027-03-01T10:00:00Z" }),
  ev("e5", { starts_at: "2027-05-01T10:00:00Z" }),
];

/** Seven articles given out of order; newest first they are n1 … n7. */
const sevenArticles = [
  art("n5", { happened_at: "2026-03-01T10:00:00Z" }),
  art("n2", { happened_at: "2026-06-01T10:00:00Z" }),
  art("n7", { happened_at: "2026-01-01T10:00:00Z" }),
  art("n1", { happened_at: "2026-07-01T10:00:00Z" }),
  art("n4", { happened_at: "2026-04-01T10:00:00Z" }),
  art("n6", { happened_at: "2026-02-01T10:00:00Z" }),
  art("n3", { happened_at: "2026-05-01T10:00:00Z" }),
];

describe("buildHomeListing: which events are listed", () => {
  it("lists upcoming events soonest first whatever the input order", () => {
    const slugs = eventSlugs({
      events: [
        ev("late", { starts_at: "2027-09-01T10:00:00Z" }),
        ev("early", { starts_at: "2027-03-01T10:00:00Z" }),
        ev("middle", { starts_at: new Date("2027-06-01T10:00:00Z") }),
      ],
    });
    expect(slugs).toEqual(["early", "middle", "late"]);
  });

  it("keeps input order for events that start at the same time", () => {
    const slugs = eventSlugs({
      events: [ev("b", { starts_at: "2027-06-01T10:00:00Z" }), ev("a", { starts_at: "2027-06-01T10:00:00Z" })],
    });
    expect(slugs).toEqual(["b", "a"]);
  });

  it("leaves out an event whose end has passed and lists it while it is in progress", () => {
    const event = ev("talk", { starts_at: "2027-06-25T18:00:00Z", ends_at: "2027-06-25T20:00:00Z" });
    expect(eventSlugs({ events: [event], now: "2027-06-25T19:59:00Z" })).toEqual(["talk"]);
    expect(eventSlugs({ events: [event], now: "2027-06-25T20:01:00Z" })).toEqual([]);
  });

  it("leaves out an event with no end once its local day is over, even while the UTC day is not", () => {
    // 22:00 on 25 June in Auckland (UTC+12).
    const event = ev("late-show", { starts_at: "2027-06-25T10:00:00Z" });
    expect(eventSlugs({ events: [event], region: auckland, now: "2027-06-25T11:59:00Z" })).toEqual(["late-show"]);
    // 00:00 on 26 June in Auckland, still 25 June in UTC.
    expect(eventSlugs({ events: [event], region: auckland, now: "2027-06-25T12:00:00Z" })).toEqual([]);
  });

  it("lists an event with no end that starts before midnight UTC on the next local day only until that day ends", () => {
    // 00:30 on 26 June in London (BST).
    const event = ev("lantern-walk", { starts_at: "2027-06-25T23:30:00Z" });
    expect(eventSlugs({ events: [event], now: "2027-06-26T22:59:00Z" })).toEqual(["lantern-walk"]);
    expect(eventSlugs({ events: [event], now: "2027-06-26T23:00:00Z" })).toEqual([]);
  });

  it("lists an all-day event on its last local day and not the day after", () => {
    const event = ev("fair", {
      starts_at: "2027-07-10T09:00:00Z",
      ends_at: "2027-07-12T09:00:00Z",
      all_day: true,
    });
    // 23:30 on 12 July in London.
    expect(eventSlugs({ events: [event], now: "2027-07-12T22:30:00Z" })).toEqual(["fair"]);
    // 00:30 on 13 July in London.
    expect(eventSlugs({ events: [event], now: "2027-07-12T23:30:00Z" })).toEqual([]);
  });

  it("leaves out drafts, whether the status is on the entry or in its data", () => {
    const slugs = eventSlugs({
      events: [
        { ...ev("draft-top", { starts_at: "2027-06-01T10:00:00Z" }), status: "draft" },
        ev("draft-data", { starts_at: "2027-06-02T10:00:00Z", status: "draft" }),
        ev("published", { starts_at: "2027-06-03T10:00:00Z" }),
      ],
    });
    expect(slugs).toEqual(["published"]);
  });

  it("leaves out entries with no title, no start or an unparsable start, without throwing", () => {
    const events: CmsEntry[] = [
      ev("no-title", { title: undefined }),
      ev("blank-title", { title: "   " }),
      ev("no-start", { starts_at: undefined }),
      ev("bad-start", { starts_at: "not a date" }),
      ev("good", { starts_at: "2027-06-01T10:00:00Z" }),
    ];
    expect(() => home({ events })).not.toThrow();
    expect(eventSlugs({ events })).toEqual(["good"]);
  });
});

describe("buildHomeListing: event fields and links", () => {
  it("gives each event its slug, title, summary, venue, all-day flag, start and link", () => {
    const [item] = home({
      events: [
        ev("jazz", {
          title: "Jazz on the green",
          summary: "An evening of jazz.",
          venue_name: "The Bandstand",
          starts_at: "2027-06-25T18:00:00Z",
        }),
      ],
    }).events.items;
    expect(item).toMatchObject({
      slug: "jazz",
      href: "/events/jazz",
      title: "Jazz on the green",
      summary: "An evening of jazz.",
      venueName: "The Bandstand",
      allDay: false,
      startsAt: "2027-06-25T18:00:00.000Z",
    });
  });

  it("turns a blank summary or venue into null", () => {
    const [item] = home({ events: [ev("e", { summary: "   ", venue_name: "\t" })] }).events.items;
    expect(item?.summary).toBeNull();
    expect(item?.venueName).toBeNull();
  });

  it("URL-encodes a slug that needs it in the link", () => {
    const [item] = home({ events: [ev("café night")] }).events.items;
    expect(item?.href).toBe("/events/caf%C3%A9%20night");
  });

  it("formats the start in the region's time zone and locale", () => {
    const event = ev("e", { starts_at: "2027-06-25T23:30:00Z" });
    const [inLondon] = home({ events: [event] }).events.items;
    expect(inLondon?.startsAtText).toContain("26");
    expect(inLondon?.startsAtText).toContain("June");
    expect(inLondon?.startsAtText).toContain("00:30");
    expect(inLondon?.startsAtText).not.toContain("23:30");
    const [inNewYork] = home({ events: [event], region: newYork }).events.items;
    expect(inNewYork?.startsAtText).toContain("25");
    expect(inNewYork?.startsAtText).toContain("7:30");
  });

  it("shows only the date for an all-day event, with all_day given as true or as 1", () => {
    const { items } = home({
      events: [
        ev("bool", { starts_at: "2027-07-10T11:00:00Z", all_day: true }),
        ev("one", { starts_at: "2027-07-11T11:00:00Z", all_day: 1 }),
      ],
    }).events;
    expect(items.map((item: EventRow) => item.allDay)).toEqual([true, true]);
    expect(items[0]?.startsAtText).toContain("10");
    expect(items[0]?.startsAtText).toContain("July");
    expect(items[0]?.startsAtText).not.toContain(":");
    expect(items[1]?.startsAtText).toContain("11");
    expect(items[1]?.startsAtText).not.toContain(":");
  });
});

describe("buildHomeListing: how many events", () => {
  it("lists only the 3 soonest of 7 upcoming events when the count is 3", () => {
    expect(eventSlugs({ events: sevenEvents, region: withCounts(3, 5) })).toEqual(["e1", "e2", "e3"]);
  });

  it("lists the 5 soonest of 7 upcoming events with the default region configuration", () => {
    expect(eventSlugs({ events: sevenEvents, region: defaultRegion })).toEqual(["e1", "e2", "e3", "e4", "e5"]);
  });

  it("lists both of 2 upcoming events when the count is 5", () => {
    const events = [ev("b", { starts_at: "2027-03-01T10:00:00Z" }), ev("a", { starts_at: "2027-02-01T10:00:00Z" })];
    expect(eventSlugs({ events, region: withCounts(5, 5) })).toEqual(["a", "b"]);
  });

  it("does not let ended events or drafts take a place in the count", () => {
    const events = [
      ev("ended-1", { starts_at: "2026-12-01T10:00:00Z", ends_at: "2026-12-01T12:00:00Z" }),
      ev("ended-2", { starts_at: "2026-12-02T10:00:00Z" }),
      ev("ended-3", { starts_at: "2026-12-03T10:00:00Z", all_day: true }),
      ev("draft-1", { starts_at: "2027-01-05T10:00:00Z", status: "draft" }),
      { ...ev("draft-2", { starts_at: "2027-01-06T10:00:00Z" }), status: "draft" },
      ev("up-4", { starts_at: "2027-05-01T10:00:00Z" }),
      ev("up-1", { starts_at: "2027-02-01T10:00:00Z" }),
      ev("up-3", { starts_at: "2027-04-01T10:00:00Z" }),
      ev("up-2", { starts_at: "2027-03-01T10:00:00Z" }),
    ];
    expect(eventSlugs({ events, region: withCounts(3, 5) })).toEqual(["up-1", "up-2", "up-3"]);
  });
});

describe("buildHomeListing: news", () => {
  it("lists articles newest first, with an undated article last and no date", () => {
    const { items } = home({
      news: [
        art("undated"),
        art("old", { happened_at: "2026-01-01T10:00:00Z" }),
        art("new", { happened_at: "2026-05-01T10:00:00Z" }),
      ],
    }).news;
    expect(items.map((item: NewsListItem) => item.slug)).toEqual(["new", "old", "undated"]);
    expect(items[2]?.date).toBeNull();
    expect(items[2]?.dateText).toBeNull();
  });

  it("dates an article by its published time when it has no happened_at, and sorts by it", () => {
    const { items } = home({
      news: [
        art("old", { happened_at: "2026-01-01T10:00:00Z" }),
        art("published", { publishedAt: new Date("2026-03-01T10:00:00Z") }),
        art("new", { happened_at: "2026-05-01T10:00:00Z" }),
      ],
    }).news;
    expect(items.map((item: NewsListItem) => item.slug)).toEqual(["new", "published", "old"]);
    expect(items[1]?.date).toBe("2026-03-01T10:00:00.000Z");
  });

  it("gives each article its slug, title, summary, date and link", () => {
    const [item] = home({
      news: [art("bus-route", { title: "New bus route", summary: "Route 7 starts.", happened_at: "2026-05-20T08:00:00Z" })],
    }).news.items;
    expect(item).toMatchObject({
      slug: "bus-route",
      href: "/news/bus-route",
      title: "New bus route",
      summary: "Route 7 starts.",
      date: "2026-05-20T08:00:00.000Z",
    });
  });

  it("URL-encodes a slug that needs it and turns a blank summary into null", () => {
    const [item] = home({ news: [art("café news", { summary: "  " })] }).news.items;
    expect(item?.href).toBe("/news/caf%C3%A9%20news");
    expect(item?.summary).toBeNull();
  });

  it("formats the date in the region's time zone and locale", () => {
    const [item] = home({ news: [art("n", { happened_at: "2027-06-25T23:30:00Z" })] }).news.items;
    expect(item?.dateText).toContain("26");
    expect(item?.dateText).toContain("June");
    expect(item?.dateText).toContain("00:30");
  });

  it("leaves out a draft article and an article without a title, without throwing", () => {
    const news: CmsEntry[] = [
      art("draft", { status: "draft", happened_at: "2026-05-01T10:00:00Z" }),
      { ...art("draft-top", { happened_at: "2026-05-02T10:00:00Z" }), status: "draft" },
      art("no-title", { title: undefined, happened_at: "2026-05-03T10:00:00Z" }),
      art("good", { happened_at: "2026-01-01T10:00:00Z" }),
    ];
    expect(() => home({ news })).not.toThrow();
    expect(newsSlugs({ news })).toEqual(["good"]);
  });

  it("lists only the 2 newest of 7 articles when the count is 2", () => {
    expect(newsSlugs({ news: sevenArticles, region: withCounts(5, 2) })).toEqual(["n1", "n2"]);
  });

  it("lists the 5 newest of 7 articles with the default region configuration", () => {
    expect(newsSlugs({ news: sevenArticles, region: defaultRegion })).toEqual(["n1", "n2", "n3", "n4", "n5"]);
  });

  it("lists the one article there is when the count is 5", () => {
    expect(newsSlugs({ news: [art("only", { happened_at: "2026-01-01T10:00:00Z" })] })).toEqual(["only"]);
  });

  it("does not let drafts take a place in the count", () => {
    const news = [
      art("draft-1", { status: "draft", happened_at: "2026-12-01T10:00:00Z" }),
      { ...art("draft-2", { happened_at: "2026-12-02T10:00:00Z" }), status: "draft" },
      art("pub-3", { happened_at: "2026-01-01T10:00:00Z" }),
      art("pub-1", { happened_at: "2026-03-01T10:00:00Z" }),
      art("pub-2", { happened_at: "2026-02-01T10:00:00Z" }),
    ];
    expect(newsSlugs({ news, region: withCounts(5, 2) })).toEqual(["pub-1", "pub-2"]);
  });

  it("applies the event count and the news count independently", () => {
    const listing = home({
      events: sevenEvents.slice(0, 4),
      news: sevenArticles.slice(0, 4),
      region: withCounts(1, 3),
    });
    expect(listing.events.items).toHaveLength(1);
    expect(listing.news.items).toHaveLength(3);
  });
});

describe("buildHomeListing: empty sections", () => {
  it("says there are no upcoming events when there are no events at all", () => {
    const { events } = home();
    expect(events.items).toEqual([]);
    expect(events.emptyText).toBe("No upcoming events.");
  });

  it("says there are no upcoming events when there are only ended events and drafts", () => {
    const { events } = home({
      events: [
        ev("ended", { starts_at: "2026-12-01T10:00:00Z", ends_at: "2026-12-01T12:00:00Z" }),
        ev("draft", { starts_at: "2027-06-01T10:00:00Z", status: "draft" }),
      ],
    });
    expect(events.items).toEqual([]);
    expect(events.emptyText).toBe("No upcoming events.");
  });

  it("says there is no news when there are no articles, or only drafts", () => {
    const none = home().news;
    expect(none.items).toEqual([]);
    expect(none.emptyText).toBe("No news yet.");
    const onlyDrafts = home({ news: [art("draft", { status: "draft" })] }).news;
    expect(onlyDrafts.items).toEqual([]);
    expect(onlyDrafts.emptyText).toBe("No news yet.");
  });

  it("decides each section alone", () => {
    const noEvents = home({ news: [art("n")] });
    expect(noEvents.events.emptyText).toBe("No upcoming events.");
    expect(noEvents.news.emptyText).toBeNull();

    const noNews = home({ events: [ev("e")] });
    expect(noNews.events.emptyText).toBeNull();
    expect(noNews.news.emptyText).toBe("No news yet.");

    const neither = home();
    expect(neither.events.emptyText).toBe("No upcoming events.");
    expect(neither.news.emptyText).toBe("No news yet.");
  });

  it("has no empty sentence for a section with items", () => {
    const listing = home({ events: [ev("e")], news: [art("n")] });
    expect(listing.events.items).toHaveLength(1);
    expect(listing.events.emptyText).toBeNull();
    expect(listing.news.items).toHaveLength(1);
    expect(listing.news.emptyText).toBeNull();
  });
});
