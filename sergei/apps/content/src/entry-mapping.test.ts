// @vitest-environment node
// Entry mapping (C1 to C9): a research item becomes the field values of an EmDash draft entry.
// Tested only through mapItem; the Markdown converter is reached through the body.
import { describe, expect, it } from "vitest";
import type { ResearchItem } from "../../../packages/research-contract/src/index";
import { validBatches } from "../../../packages/research-contract/fixtures/index";
import { mapItem } from "./entry-mapping";

type Obj = Record<string, unknown>;
type Span = { _type: string; _key: string; text: string; marks: string[] };
type MarkDef = { _key: string; _type: string; href: string };
type Block = {
  _type: string;
  _key: string;
  style: string;
  markDefs: MarkDef[];
  children: Span[];
  listItem?: string;
  level?: number;
};

function fixtureItem(kind: "event" | "news"): Obj {
  const mixed = validBatches().find((candidate) => candidate.name === "mixed");
  if (!mixed) throw new Error("no mixed fixture");
  const item = mixed.batch.items.find((candidate) => candidate.kind === kind);
  if (!item) throw new Error(`no ${kind} item`);
  return structuredClone(item) as Obj;
}

function eventItem(changes: Obj = {}, eventChanges: Obj = {}): ResearchItem {
  const base = fixtureItem("event");
  const event = { ...(base.event as Obj), ...eventChanges };
  for (const [key, value] of Object.entries(eventChanges)) if (value === undefined) delete event[key];
  return { ...base, ...changes, event } as unknown as ResearchItem;
}

function newsItem(changes: Obj = {}): ResearchItem {
  return { ...fixtureItem("news"), ...changes } as unknown as ResearchItem;
}

function blocksOf(item: ResearchItem): Block[] {
  return mapItem(item, "item-1").data.body as Block[];
}

function textOf(block: Block): string {
  return block.children.map((span) => span.text).join("");
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

describe("an event (C1)", () => {
  it("maps to the events collection with exactly the eleven fields", () => {
    const item = eventItem({}, { price: { min: 5, max: 10, currency: "GBP" } });
    const entry = mapItem(item, "item-1");
    expect(entry.collection).toBe("events");
    expect(Object.keys(entry.data).sort()).toEqual(
      [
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
      ].sort(),
    );
    expect(entry.data).toMatchObject({
      title: "Lantern evening on the quay",
      summary: "Paper lanterns, a brass band and food stalls along the old quay for one evening.",
      starts_at: "2030-05-10T17:00:00Z",
      ends_at: "2030-05-10T22:00:00Z",
      all_day: false,
      venue_name: "The old quay",
      venue_address: "Quay Walk",
      price: "5–10 GBP",
      booking_url: "https://venue.example/lantern-society/book",
    });
    expect(entry.data.sources).toEqual([
      {
        url: "https://news.example/quay/lantern-evening",
        title: "Lantern evening returns to the quay",
        publisher: "Quayside Courier",
        retrieved_at: "2030-04-30T10:15:00Z",
        excerpt: "The lantern evening returns on 10 May with a brass band and stalls.",
      },
      {
        url: "https://venue.example/lantern-society/events",
        title: "Our events",
        publisher: "Lantern Society",
        retrieved_at: "2030-04-30T09:20:00Z",
        excerpt: "Lantern evening, 10 May, 18:00 to 23:00, free entry.",
      },
    ]);
  });

  it("writes a plain body as one normal block with the body's text", () => {
    const blocks = blocksOf(eventItem());
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ _type: "block", style: "normal" });
    expect(textOf(blocks[0] as Block)).toBe(
      "The Lantern Society holds its yearly lantern evening on the old quay, with a brass band from 19:00 and stalls until late.",
    );
  });
});

describe("a news item (C2)", () => {
  it("maps to the news collection with exactly title, summary, body, happened_at and sources", () => {
    const entry = mapItem(newsItem(), "item-2");
    expect(entry.collection).toBe("news");
    expect(Object.keys(entry.data).sort()).toEqual(["body", "happened_at", "sources", "summary", "title"]);
    expect(entry.data.title).toBe("Summer ferry timetable adds evening crossings");
    expect(entry.data.summary).toBe(
      "The Quay Trust adds two evening crossings to the summer ferry timetable from June.",
    );
    expect(entry.data.happened_at).toBe("2030-05-02T07:00:00Z");
  });
});

describe("the body as rich text (C3)", () => {
  const body =
    "## What to bring\n\nRead the [programme](https://example.org/p).\n\n- A blanket\n- A warm layer";

  it("gives a heading, a paragraph with a link and two bullet items", () => {
    const blocks = blocksOf(newsItem({ body }));
    expect(blocks).toHaveLength(4);
    for (const block of blocks) expect(block._type).toBe("block");

    const [heading, paragraph, first, second] = blocks as [Block, Block, Block, Block];
    expect(heading.style).toBe("h2");
    expect(textOf(heading)).toBe("What to bring");
    expect(heading.listItem).toBeUndefined();

    expect(paragraph.style).toBe("normal");
    expect(textOf(paragraph)).toBe("Read the programme.");
    expect(paragraph.markDefs).toHaveLength(1);
    const link = paragraph.markDefs[0] as MarkDef;
    expect(link).toMatchObject({ _type: "link", href: "https://example.org/p" });
    const { _key: linkKey } = link;
    const linked = paragraph.children.filter((span) => span.marks.includes(linkKey));
    expect(linked).toHaveLength(1);
    expect(linked[0]?.text).toBe("programme");
    for (const span of paragraph.children) expect(span._type).toBe("span");

    expect(first).toMatchObject({ listItem: "bullet", level: 1 });
    expect(textOf(first)).toBe("A blanket");
    expect(second).toMatchObject({ listItem: "bullet", level: 1 });
    expect(textOf(second)).toBe("A warm layer");
  });

  it("gives strong and em marks for bold and italic text", () => {
    const blocks = blocksOf(newsItem({ body: "Some **bold** and *italic* and _slanted_ words" }));
    expect(blocks).toHaveLength(1);
    const block = blocks[0] as Block;
    expect(textOf(block)).toBe("Some bold and italic and slanted words");
    const marked = (text: string) => block.children.find((span) => span.text === text)?.marks;
    expect(marked("bold")).toEqual(["strong"]);
    expect(marked("italic")).toEqual(["em"]);
    expect(marked("slanted")).toEqual(["em"]);
  });

  it("gives headings by level and numbered list items", () => {
    const blocks = blocksOf(newsItem({ body: "# Top\n\n###### Deep\n\n1. One\n2. Two" }));
    expect(blocks.map((b) => b.style).slice(0, 2)).toEqual(["h1", "h6"]);
    expect(blocks.slice(2).map((b) => [b.listItem, textOf(b)])).toEqual([
      ["number", "One"],
      ["number", "Two"],
    ]);
  });

  it("joins the lines of a paragraph with a space", () => {
    const blocks = blocksOf(newsItem({ body: "First line\nsecond line" }));
    expect(blocks).toHaveLength(1);
    expect(textOf(blocks[0] as Block)).toBe("First line second line");
  });

  it("gives equal blocks for the same body twice", () => {
    expect(blocksOf(newsItem({ body }))).toEqual(blocksOf(newsItem({ body })));
  });

  it("keeps an unclosed link as literal text", () => {
    const blocks = blocksOf(newsItem({ body: "See [the page]( for more" }));
    expect(blocks).toHaveLength(1);
    expect(textOf(blocks[0] as Block)).toBe("See [the page]( for more");
    expect((blocks[0] as Block).markDefs).toEqual([]);
  });
});

describe("times in UTC (C4)", () => {
  it("writes every time as UTC without milliseconds", () => {
    const sources = (fixtureItem("news").sources as Obj[]).map((s, i) =>
      i === 0 ? { ...s, retrievedAt: "2030-05-01T12:30:00+02:00" } : s,
    );
    const event = mapItem(
      eventItem({ sources }, { startsAt: "2030-05-10T18:00:00+02:00", endsAt: "2030-05-10T23:15:00+02:00" }),
      "item-1",
    );
    expect(event.data.starts_at).toBe("2030-05-10T16:00:00Z");
    expect(event.data.ends_at).toBe("2030-05-10T21:15:00Z");
    expect((event.data.sources as Obj[])[0]?.retrieved_at).toBe("2030-05-01T10:30:00Z");

    const news = mapItem(newsItem({ news: { happenedAt: "2030-05-02T08:00:00+02:00" } }), "item-2");
    expect(news.data.happened_at).toBe("2030-05-02T06:00:00Z");
  });
});

describe("sources (C5)", () => {
  it("keeps the order and gives exactly the five snake-case keys", () => {
    const sources = mapItem(newsItem(), "item-2").data.sources as Obj[];
    expect(sources.map((s) => s.url)).toEqual([
      "https://news.example/transport/ferry-evening-crossings",
      "https://trust.example/notices/summer-timetable",
    ]);
    for (const source of sources) {
      expect(Object.keys(source).sort()).toEqual(["excerpt", "publisher", "retrieved_at", "title", "url"]);
    }
    expect(sources[1]).toEqual({
      url: "https://trust.example/notices/summer-timetable",
      title: "Summer timetable",
      publisher: "Quay Trust",
      retrieved_at: "2030-05-02T08:05:00Z",
      excerpt: "The summer timetable starts on 1 June.",
    });
  });
});

describe("price text (C6)", () => {
  it.each([
    ["free", "Free"],
    [{ min: 5, max: 10, currency: "GBP" }, "5–10 GBP"],
    [{ min: 5, max: 5, currency: "GBP" }, "5 GBP"],
  ])("writes %j as %s", (price, text) => {
    expect(mapItem(eventItem({}, { price }), "item-1").data.price).toBe(text);
  });

  it("gives no price key when the event has no price", () => {
    expect("price" in mapItem(eventItem({}, { price: undefined }), "item-1").data).toBe(false);
  });
});

describe("absent optional values (C7)", () => {
  it("gives no key for a missing end, address, price or booking URL", () => {
    const item = eventItem(
      {},
      { endsAt: undefined, venue: { name: "The old quay" }, price: undefined, bookingUrl: undefined },
    );
    const { data } = mapItem(item, "item-1");
    expect("ends_at" in data).toBe(false);
    expect("venue_address" in data).toBe(false);
    expect("price" in data).toBe(false);
    expect("booking_url" in data).toBe(false);
    expect(data.venue_name).toBe("The old quay");
  });
});

describe("categories and tags (C8)", () => {
  it("carries the item's names unchanged", () => {
    const entry = mapItem(eventItem({ categories: ["Music", "festival"], tags: ["Free", "lanterns"] }), "item-1");
    expect(entry.categories).toEqual(["Music", "festival"]);
    expect(entry.tags).toEqual(["Free", "lanterns"]);
  });
});

describe("the slug (C9)", () => {
  it("is the title part and the id part", () => {
    expect(mapItem(eventItem(), "item-1").slug).toBe("lantern-evening-on-the-quay-item1");
  });

  it("is lower case, URL safe and the same on every call", () => {
    const item = eventItem({ title: "Café  Évening: Jazz & Blues!" });
    const slug = mapItem(item, "item-1").slug;
    expect(slug).toMatch(SLUG);
    expect(slug).toBe("cafe-evening-jazz-blues-item1");
    expect(mapItem(item, "item-1").slug).toBe(slug);
  });

  it("differs for two items with the same title and different ids", () => {
    const a = mapItem(eventItem(), "0f3a9c2e-1111-4000-8000-000000000000").slug;
    const b = mapItem(eventItem(), "7b21d4aa-2222-4000-8000-000000000000").slug;
    expect(a).not.toBe(b);
    expect(a).toBe("lantern-evening-on-the-quay-0f3a9c2e");
  });

  it("is still valid for a title of only punctuation", () => {
    const slug = mapItem(eventItem({ title: "!!! ???" }), "item-1").slug;
    expect(slug).toMatch(SLUG);
    expect(slug).toBe("event-item1");
    expect(mapItem(newsItem({ title: "***" }), "item-2").slug).toBe("news-item2");
  });

  it("is at most 69 characters for a long title", () => {
    const slug = mapItem(eventItem({ title: "lantern ".repeat(17) + "quay" }), "abcdef0123456789").slug;
    expect(slug).toMatch(SLUG);
    expect(slug.length).toBeLessThanOrEqual(69);
    expect(slug.endsWith("-abcdef01")).toBe(true);
  });
});
