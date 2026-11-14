// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildHomeListing, type CmsEntry } from "./home-listing";

const london = { timeZone: "Europe/London", locale: "en-GB" };
const newYork = { timeZone: "America/New_York", locale: "en-US" };

function event(id: string, data: Record<string, unknown>, status?: string): CmsEntry {
  return { id, ...(status === undefined ? {} : { status }), data: { title: `Event ${id}`, ...data } };
}

function news(id: string, data: Record<string, unknown>, status?: string): CmsEntry {
  return { id, ...(status === undefined ? {} : { status }), data: { title: `News ${id}`, ...data } };
}

function onlyEvents(events: CmsEntry[], region = london) {
  return buildHomeListing({ events, news: [] }, region).events;
}

function onlyNews(items: CmsEntry[], region = london) {
  return buildHomeListing({ events: [], news: items }, region).news;
}

describe("buildHomeListing: event times", () => {
  it("formats a late-evening UTC start as the next day in the region's time zone", () => {
    const [item] = onlyEvents([event("e1", { starts_at: "2027-06-25T23:30:00Z" })]);
    expect(item?.startsAt).toBe("2027-06-25T23:30:00.000Z");
    expect(item?.startsAtText).toContain("26");
    expect(item?.startsAtText).toContain("June");
    expect(item?.startsAtText).toContain("00:30");
    expect(item?.startsAtText).not.toContain("25");
    expect(item?.startsAtText).not.toContain("23:30");
  });

  it("takes both the time zone and the locale from the region", () => {
    const [item] = onlyEvents([event("e1", { starts_at: "2027-06-25T23:30:00Z" })], newYork);
    expect(item?.startsAtText).toContain("25");
    expect(item?.startsAtText).toContain("7:30");
    expect(item?.startsAtText).not.toContain("26");
  });

  it("shows only the local date for an all-day event", () => {
    const [item] = onlyEvents([event("e1", { starts_at: "2027-07-10T11:00:00Z", all_day: true })]);
    expect(item?.allDay).toBe(true);
    expect(item?.startsAtText).toContain("10");
    expect(item?.startsAtText).toContain("July");
    expect(item?.startsAtText).not.toContain(":");
  });

  it("shows a time for an event that is not all-day", () => {
    const [item] = onlyEvents([event("e1", { starts_at: "2027-07-10T11:00:00Z", all_day: false })]);
    expect(item?.allDay).toBe(false);
    expect(item?.startsAtText).toContain("12:00");
  });

  it("treats a missing all_day as false", () => {
    const [item] = onlyEvents([event("e1", { starts_at: "2027-07-10T11:00:00Z" })]);
    expect(item?.allDay).toBe(false);
  });

  it("gives the same item for a Date and for an ISO string", () => {
    const fromString = onlyEvents([event("e1", { starts_at: "2027-06-25T23:30:00Z", summary: "S", venue_name: "V" })]);
    const fromDate = onlyEvents([
      event("e1", { starts_at: new Date("2027-06-25T23:30:00Z"), summary: "S", venue_name: "V" }),
    ]);
    expect(fromDate).toEqual(fromString);
    expect(fromDate).toHaveLength(1);
  });
});

describe("buildHomeListing: item fields", () => {
  it("copies id, title, summary and venue name", () => {
    const [item] = onlyEvents([
      event("e1", {
        title: "Jazz on the green",
        summary: "An evening of jazz.",
        venue_name: "The Bandstand",
        starts_at: "2027-06-25T18:00:00Z",
      }),
    ]);
    expect(item).toMatchObject({
      id: "e1",
      title: "Jazz on the green",
      summary: "An evening of jazz.",
      venueName: "The Bandstand",
    });
  });

  it("turns a missing summary and venue name into null", () => {
    const [item] = onlyEvents([event("e1", { starts_at: "2027-06-25T18:00:00Z" })]);
    expect(item?.summary).toBeNull();
    expect(item?.venueName).toBeNull();
  });

  it("turns a whitespace-only summary and venue name into null", () => {
    const [item] = onlyEvents([event("e1", { starts_at: "2027-06-25T18:00:00Z", summary: "   ", venue_name: "\t\n" })]);
    expect(item?.summary).toBeNull();
    expect(item?.venueName).toBeNull();
  });

  it("turns a whitespace-only news summary into null", () => {
    const [item] = onlyNews([news("n1", { happened_at: "2027-06-01T10:00:00Z", summary: "  " })]);
    expect(item?.summary).toBeNull();
  });

  it("formats a news date in the region's time zone", () => {
    const [item] = onlyNews([news("n1", { happened_at: "2027-06-25T23:30:00Z", summary: "Something happened." })]);
    expect(item).toMatchObject({ id: "n1", title: "News n1", summary: "Something happened." });
    expect(item?.happenedAt).toBe("2027-06-25T23:30:00.000Z");
    expect(item?.happenedAtText).toContain("26");
    expect(item?.happenedAtText).toContain("June");
  });
});

describe("buildHomeListing: order", () => {
  it("lists events earliest first whatever the input order", () => {
    const events = onlyEvents([
      event("late", { starts_at: "2027-09-01T10:00:00Z" }),
      event("early", { starts_at: "2027-03-01T10:00:00Z" }),
      event("middle", { starts_at: new Date("2027-06-01T10:00:00Z") }),
    ]);
    expect(events.map((e) => e.id)).toEqual(["early", "middle", "late"]);
  });

  it("keeps input order for events that start at the same time", () => {
    const events = onlyEvents([
      event("b", { starts_at: "2027-06-01T10:00:00Z" }),
      event("a", { starts_at: "2027-06-01T10:00:00Z" }),
    ]);
    expect(events.map((e) => e.id)).toEqual(["b", "a"]);
  });

  it("lists news latest first, with undated news last", () => {
    const items = onlyNews([
      news("undated", {}),
      news("old", { happened_at: "2027-01-01T10:00:00Z" }),
      news("new", { happened_at: "2027-05-01T10:00:00Z" }),
    ]);
    expect(items.map((n) => n.id)).toEqual(["new", "old", "undated"]);
    const undated = items[2];
    expect(undated?.happenedAt).toBeNull();
    expect(undated?.happenedAtText).toBeNull();
  });
});

describe("buildHomeListing: what is left out", () => {
  it("leaves out drafts and keeps published entries and entries without a status", () => {
    const listing = buildHomeListing(
      {
        events: [
          event("draft", { starts_at: "2027-06-01T10:00:00Z" }, "draft"),
          event("published", { starts_at: "2027-06-02T10:00:00Z" }, "published"),
          event("no-status", { starts_at: "2027-06-03T10:00:00Z" }),
        ],
        news: [
          news("draft", { happened_at: "2027-06-01T10:00:00Z" }, "draft"),
          news("published", { happened_at: "2027-06-02T10:00:00Z" }, "published"),
        ],
      },
      london,
    );
    expect(listing.events.map((e) => e.id)).toEqual(["published", "no-status"]);
    expect(listing.news.map((n) => n.id)).toEqual(["published"]);
  });

  it("drops broken entries without throwing and keeps the rest", () => {
    const run = () =>
      buildHomeListing(
        {
          events: [
            event("no-start", {}),
            event("bad-start", { starts_at: "not a date" }),
            { id: "no-title", data: { starts_at: "2027-06-01T10:00:00Z" } },
            { id: "blank-title", data: { title: "  ", starts_at: "2027-06-01T10:00:00Z" } },
            event("good", { starts_at: "2027-06-01T10:00:00Z" }),
          ],
          news: [{ id: "no-title", data: { happened_at: "2027-06-01T10:00:00Z" } }, news("good", {})],
        },
        london,
      );
    expect(run).not.toThrow();
    const listing = run();
    expect(listing.events.map((e) => e.id)).toEqual(["good"]);
    expect(listing.news.map((n) => n.id)).toEqual(["good"]);
  });

  it("returns empty lists for empty input", () => {
    expect(buildHomeListing({ events: [], news: [] }, london)).toEqual({ events: [], news: [] });
  });

  it("does not filter out past events", () => {
    const events = onlyEvents([event("past", { starts_at: "2001-01-01T10:00:00Z" })]);
    expect(events.map((e) => e.id)).toEqual(["past"]);
  });
});
