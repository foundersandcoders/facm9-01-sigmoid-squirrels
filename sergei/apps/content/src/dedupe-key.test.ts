// @vitest-environment node
// The dedupe key: which research items count as the same story or event.
import { describe, expect, it } from "vitest";
import type { ResearchItem } from "../../../packages/research-contract/src/index";
import { validBatches } from "../../../packages/research-contract/fixtures/index";
import { dedupeKey } from "./dedupe-key";

type Obj = Record<string, unknown>;

function mixedItem(kind: "event" | "news"): Obj {
  const mixed = validBatches().find((fixture) => fixture.name === "mixed");
  const item = mixed?.batch.items.find((candidate) => candidate.kind === kind);
  if (!item) throw new Error(`the mixed fixture has no ${kind} item`);
  return structuredClone(item) as Obj;
}

/** The first event of the mixed batch with a change applied to a copy. */
function event(change: (item: Obj & { event: Obj & { venue: Obj } }) => void = () => {}): ResearchItem {
  const item = mixedItem("event") as Obj & { event: Obj & { venue: Obj } };
  change(item);
  return item as unknown as ResearchItem;
}

/** The first news item of the mixed batch with a change applied to a copy. */
function news(change: (item: Obj & { sources: Obj[] }) => void = () => {}): ResearchItem {
  const item = mixedItem("news") as Obj & { sources: Obj[] };
  change(item);
  return item as unknown as ResearchItem;
}

const STORED_URL = "https://news.example/transport/ferry-evening-crossings";

function newsAt(url: string): ResearchItem {
  return news((item) => {
    (item.sources[0] as Obj).url = url;
  });
}

describe("dedupeKey for events", () => {
  it("resolves the research contract from the content member", () => {
    expect(typeof dedupeKey(event())).toBe("string");
  });

  it.each<[string, (item: Obj & { event: Obj & { venue: Obj } }) => void]>([
    ["title in upper case", (item) => (item.title = "LANTERN EVENING ON THE QUAY")],
    ["title with extra spaces", (item) => (item.title = "  Lantern  evening on   the quay ")],
    ["title with punctuation", (item) => (item.title = '"Lantern evening," on the quay!')],
    ["title with a hyphen for a space", (item) => (item.title = "Lantern-evening on the quay")],
    ["title with an accent", (item) => (item.title = "Lantérn evening on the quay")],
    ["venue in upper case", (item) => (item.event.venue.name = "THE OLD QUAY")],
    ["venue with extra spaces", (item) => (item.event.venue.name = " The  old quay  ")],
    ["venue with punctuation", (item) => (item.event.venue.name = '"The old quay!"')],
    ["venue with a hyphen for a space", (item) => (item.event.venue.name = "The old-quay")],
    ["venue with an accent", (item) => (item.event.venue.name = "The öld quay")],
    ["start at another time of the same written date", (item) => (item.event.startsAt = "2030-05-10T09:15:00+01:00")],
  ])("gives the same key for the %s", (_name, change) => {
    expect(dedupeKey(event(change))).toBe(dedupeKey(event()));
  });

  it.each<[string, (item: Obj & { event: Obj & { venue: Obj } }) => void]>([
    ["one title word changed", (item) => (item.title = "Lantern morning on the quay")],
    ["start on the next written date", (item) => (item.event.startsAt = "2030-05-11T18:00:00+01:00")],
    ["a different venue", (item) => (item.event.venue.name = "The new quay")],
  ])("gives a different key for %s", (_name, change) => {
    expect(dedupeKey(event(change))).not.toBe(dedupeKey(event()));
  });

  it.each<[string, (item: Obj & { event: Obj & { venue: Obj } }) => void]>([
    ["summary", (item) => (item.summary = "Something else entirely.")],
    ["body", (item) => (item.body = "A different body.")],
    ["sources", (item) => ((item.sources as Obj[])[0] = { ...(item.sources as Obj[])[0], url: "https://other.example/x" })],
    ["externalId", (item) => (item.externalId = "another-id")],
    ["venue address", (item) => (item.event.venue.address = "Somewhere else")],
  ])("ignores the %s", (_name, change) => {
    expect(dedupeKey(event(change))).toBe(dedupeKey(event()));
  });
});

describe("dedupeKey for news", () => {
  it.each([
    ["http for https", "http://news.example/transport/ferry-evening-crossings"],
    ["host in upper case", "https://NEWS.EXAMPLE/transport/ferry-evening-crossings"],
    ["a trailing slash", `${STORED_URL}/`],
    ["a fragment", `${STORED_URL}#section`],
    ["utm parameters", `${STORED_URL}?utm_source=a&utm_medium=b`],
    ["fbclid", `${STORED_URL}?fbclid=x`],
    ["gclid", `${STORED_URL}?gclid=x`],
    ["an explicit port 443", "https://news.example:443/transport/ferry-evening-crossings"],
  ])("gives the same key for %s", (_name, url) => {
    expect(dedupeKey(newsAt(url))).toBe(dedupeKey(news()));
  });

  it("gives the same key whatever the order of query parameters", () => {
    expect(dedupeKey(newsAt(`${STORED_URL}?b=2&a=1`))).toBe(dedupeKey(newsAt(`${STORED_URL}?a=1&b=2`)));
  });

  it("gives a different key for a different path", () => {
    expect(dedupeKey(newsAt("https://news.example/transport/ferry-morning-crossings"))).not.toBe(dedupeKey(news()));
  });

  it("gives a different key for a different meaningful query parameter", () => {
    expect(dedupeKey(newsAt(`${STORED_URL}?page=2`))).not.toBe(dedupeKey(newsAt(`${STORED_URL}?page=3`)));
  });

  it("keeps www. in the host", () => {
    expect(dedupeKey(newsAt("https://www.news.example/transport/ferry-evening-crossings"))).not.toBe(
      dedupeKey(news()),
    );
  });

  it("ignores every source after the first", () => {
    const changed = news((item) => {
      (item.sources[1] as Obj).url = "https://elsewhere.example/another-page";
    });
    expect(dedupeKey(changed)).toBe(dedupeKey(news()));
  });

  it("ignores the title", () => {
    const changed = news((item) => {
      item.title = "A completely different headline";
    });
    expect(dedupeKey(changed)).toBe(dedupeKey(news()));
  });
});

describe("dedupeKey across kinds", () => {
  it("never matches an event with a news item of the same title", () => {
    const title = "Lantern evening on the quay";
    const eventKey = dedupeKey(event((item) => (item.title = title)));
    const newsKey = dedupeKey(news((item) => (item.title = title)));
    expect(eventKey).not.toBe(newsKey);
    expect(eventKey.startsWith("event|")).toBe(true);
    expect(newsKey.startsWith("news|")).toBe(true);
  });
});
