// @vitest-environment node
// The editorial checks, through checkItem only (C5 to C15).
import { describe, expect, it } from "vitest";
import { parseResearchItem, type ResearchBrief, type ResearchItem } from "../../../packages/research-contract/src/index";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { CHECKS, checkItem, LIMITS, type CheckInput, type UrlAnswer } from "./checks";
import { dedupeKey } from "./dedupe-key";

type Obj = Record<string, unknown>;
type Source = { url: string; title: string; publisher: string; retrievedAt: string; excerpt: string };

const NOW = new Date("2030-05-02T09:00:00Z");
const BRIEF_ID = demoBrief().briefId;

function fixtureItem(kind: "event" | "news"): Obj {
  const mixed = validBatches().find((candidate) => candidate.name === "mixed");
  const item = mixed?.batch.items.find((candidate) => (candidate as Obj).kind === kind);
  if (!item) throw new Error(`no ${kind} item`);
  return structuredClone(item) as Obj;
}

function eventWith(changes: Obj = {}, eventChanges: Obj = {}): ResearchItem {
  const base = fixtureItem("event");
  const event = { ...(base.event as Obj), ...eventChanges };
  for (const [key, value] of Object.entries(eventChanges)) if (value === undefined) delete event[key];
  return { ...base, ...changes, event } as unknown as ResearchItem;
}

function newsWith(changes: Obj = {}): ResearchItem {
  return { ...fixtureItem("news"), ...changes } as unknown as ResearchItem;
}

function allAt200(item: ResearchItem): Map<string, UrlAnswer> {
  return new Map(item.sources.map((s) => [s.url, { status: 200 }]));
}

function input(changes: Partial<CheckInput> = {}): CheckInput {
  const item = changes.item ?? eventWith();
  return {
    item,
    briefId: BRIEF_ID,
    brief: demoBrief(),
    now: NOW,
    urlAnswers: allAt200(item),
    publishedKeys: new Set<string>(),
    ...changes,
  };
}

function eventSources(): Source[] {
  return structuredClone(fixtureItem("event").sources) as Source[];
}

function names(failures: { check: string }[]): string[] {
  return failures.map((f) => f.check);
}

describe("a valid item (C5)", () => {
  it("passes the fixture event", () => {
    expect(checkItem(input())).toEqual([]);
  });

  it("passes the fixture news item", () => {
    const item = newsWith();
    expect(checkItem(input({ item, urlAnswers: allAt200(item) }))).toEqual([]);
  });
});

describe("required fields (C6)", () => {
  it.each([
    ["title", ""],
    ["title", "   "],
    ["summary", ""],
    ["summary", "   "],
    ["body", ""],
    ["body", "   "],
  ])("fails when %s is %j", (field, value) => {
    const failures = checkItem(input({ item: eventWith({ [field]: value }) }));
    expect(failures).toEqual([{ check: "required_fields", message: expect.any(String), path: field }]);
  });

  it("fails when there are no sources", () => {
    const item = eventWith({ sources: [] });
    const failures = checkItem(input({ item, urlAnswers: new Map() }));
    expect(failures).toEqual([{ check: "required_fields", message: expect.any(String), path: "sources" }]);
  });

  it("gives one failure per field", () => {
    const item = eventWith({ title: "", summary: " ", body: "", sources: [] });
    const failures = checkItem(input({ item, urlAnswers: new Map() }));
    expect(failures.map((f: { check: string; path?: string }) => [f.check, f.path])).toEqual([
      ["required_fields", "title"],
      ["required_fields", "summary"],
      ["required_fields", "body"],
      ["required_fields", "sources"],
    ]);
  });
});

describe("length limits (C7)", () => {
  it("fails a title of 141 characters and passes 140", () => {
    const failures = checkItem(input({ item: eventWith({ title: "t".repeat(141) }) }));
    expect(failures).toEqual([{ check: "length_limits", message: expect.stringContaining("140"), path: "title" }]);
    expect(checkItem(input({ item: eventWith({ title: "t".repeat(140) }) }))).toEqual([]);
  });

  it("fails a summary of 301 characters and passes 300", () => {
    const failures = checkItem(input({ item: eventWith({ summary: "s".repeat(301) }) }));
    expect(failures).toEqual([{ check: "length_limits", message: expect.stringContaining("300"), path: "summary" }]);
    expect(checkItem(input({ item: eventWith({ summary: "s".repeat(300) }) }))).toEqual([]);
  });

  it("fails a source excerpt of 501 characters and passes 500", () => {
    const over = eventSources();
    (over[1] as Source).excerpt = "e".repeat(501);
    const failures = checkItem(input({ item: eventWith({ sources: over }) }));
    expect(failures).toEqual([
      { check: "length_limits", message: expect.stringContaining("500"), path: "sources.1.excerpt" },
    ]);
    const at = eventSources();
    (at[1] as Source).excerpt = "e".repeat(500);
    expect(checkItem(input({ item: eventWith({ sources: at }) }))).toEqual([]);
  });
});

describe("limits agree with the research contract", () => {
  it("has the three limits", () => {
    expect(LIMITS).toEqual({ title: 140, summary: 300, excerpt: 500 });
  });

  it.each(["title", "summary"] as const)("the contract accepts %s at the limit and refuses one over", (field) => {
    expect(parseResearchItem(eventWith({ [field]: "x".repeat(LIMITS[field]) })).ok).toBe(true);
    expect(parseResearchItem(eventWith({ [field]: "x".repeat(LIMITS[field] + 1) })).ok).toBe(false);
  });

  it("the contract accepts an excerpt at the limit and refuses one over", () => {
    const at = eventSources();
    (at[0] as Source).excerpt = "x".repeat(LIMITS.excerpt);
    expect(parseResearchItem(eventWith({ sources: at })).ok).toBe(true);
    const over = eventSources();
    (over[0] as Source).excerpt = "x".repeat(LIMITS.excerpt + 1);
    expect(parseResearchItem(eventWith({ sources: over })).ok).toBe(false);
  });
});

describe("end after start (C8)", () => {
  const startsAt = "2030-05-10T18:00:00+01:00";

  it.each([
    ["equal to startsAt", "2030-05-10T18:00:00+01:00"],
    ["earlier than startsAt", "2030-05-10T17:00:00+01:00"],
    ["the same instant with another offset", "2030-05-10T17:00:00Z"],
  ])("fails an endsAt %s", (_name, endsAt) => {
    const failures = checkItem(input({ item: eventWith({}, { startsAt, endsAt }) }));
    expect(failures).toEqual([{ check: "end_after_start", message: expect.any(String), path: "event.endsAt" }]);
  });

  it("passes an event without endsAt", () => {
    expect(checkItem(input({ item: eventWith({}, { endsAt: undefined }) }))).toEqual([]);
  });
});

describe("brief window (C9)", () => {
  const before = new Date("2030-04-01T00:00:00Z");
  const offsetBrief = (): ResearchBrief => ({
    ...demoBrief(),
    window: { from: "2030-04-30T23:00:00Z", to: "2030-05-31T23:00:00Z" },
  });

  const outside = [
    { check: "event_window", message: expect.stringContaining("Outside the brief window"), path: "event.startsAt" },
  ];

  it.each([
    ["one second before from", "2030-04-30T23:59:59+01:00", outside],
    ["equal to from", "2030-05-01T00:00:00+01:00", []],
    ["equal to to", "2030-06-01T00:00:00+01:00", outside],
    ["one second before to", "2030-05-31T23:59:59+01:00", []],
  ])("startsAt %s", (_name, startsAt, expected) => {
    const item = eventWith({}, { startsAt, endsAt: undefined });
    expect(checkItem(input({ item, brief: demoBrief(), now: before }))).toEqual(expected);
    expect(checkItem(input({ item, brief: offsetBrief(), now: before }))).toEqual(expected);
  });
});

describe("unregistered brief (C10)", () => {
  it("fails event_window and names the briefId", () => {
    const failures = checkItem(input({ brief: undefined }));
    expect(names(failures)).toEqual(["event_window"]);
    expect(failures[0]?.message).toContain(BRIEF_ID);
  });
});

describe("not in the past (C11)", () => {
  const startsAt = "2030-05-10T18:00:00+01:00";
  const start = Date.parse(startsAt);

  it("fails when now is one second after startsAt", () => {
    const failures = checkItem(input({ item: eventWith({}, { startsAt }), now: new Date(start + 1000) }));
    expect(failures).toEqual([{ check: "event_not_past", message: expect.any(String), path: "event.startsAt" }]);
  });

  it("passes when now equals startsAt", () => {
    expect(checkItem(input({ item: eventWith({}, { startsAt }), now: new Date(start) }))).toEqual([]);
  });

  it("passes when now is before startsAt", () => {
    expect(checkItem(input({ item: eventWith({}, { startsAt }), now: new Date(start - 1000) }))).toEqual([]);
  });
});

describe("news items (C12)", () => {
  it("skip the event checks", () => {
    const item = newsWith({ news: { happenedAt: "2020-01-01T00:00:00Z" } });
    const failures = checkItem(
      input({ item, brief: undefined, now: new Date("2031-01-01T00:00:00Z"), urlAnswers: allAt200(item) }),
    );
    expect(failures).toEqual([]);
  });
});

describe("sources reachable (C13)", () => {
  const item = eventWith();
  const firstUrl = item.sources[0]?.url as string;

  function answering(answer: UrlAnswer | undefined): Map<string, UrlAnswer> {
    const answers = allAt200(item);
    if (answer === undefined) answers.delete(firstUrl);
    else answers.set(firstUrl, answer);
    return answers;
  }

  it.each([200, 204, 301, 399])("passes a status of %i", (status) => {
    expect(checkItem(input({ item, urlAnswers: answering({ status }) }))).toEqual([]);
  });

  it.each([199, 400, 404, 500])("fails a status of %i", (status) => {
    const failures = checkItem(input({ item, urlAnswers: answering({ status }) }));
    expect(failures).toEqual([{ check: "sources_reachable", message: expect.any(String), path: "sources.0.url" }]);
    expect(failures[0]?.message).toContain(firstUrl);
    expect(failures[0]?.message).toContain(String(status));
  });

  it.each(["ECONNREFUSED", "Timed out after 10000 ms"])("fails an error of %s", (error) => {
    const failures = checkItem(input({ item, urlAnswers: answering({ error }) }));
    expect(failures).toEqual([{ check: "sources_reachable", message: expect.any(String), path: "sources.0.url" }]);
    expect(failures[0]?.message).toContain(firstUrl);
    expect(failures[0]?.message).toContain(error);
  });

  it("fails a URL with no answer", () => {
    const failures = checkItem(input({ item, urlAnswers: answering(undefined) }));
    expect(failures).toEqual([{ check: "sources_reachable", message: expect.any(String), path: "sources.0.url" }]);
    expect(failures[0]?.message).toContain(firstUrl);
  });

  it("gives one failure per failing source", () => {
    const sources = eventSources();
    sources.push({ ...(sources[0] as Source), url: "https://third.example/page" });
    const three = eventWith({ sources });
    const answers = new Map<string, UrlAnswer>([
      [sources[0]?.url as string, { status: 200 }],
      [sources[1]?.url as string, { status: 404 }],
      ["https://third.example/page", { error: "ECONNREFUSED" }],
    ]);
    const failures = checkItem(input({ item: three, urlAnswers: answers }));
    expect(failures.map((f: { check: string; path?: string }) => [f.check, f.path])).toEqual([
      ["sources_reachable", "sources.1.url"],
      ["sources_reachable", "sources.2.url"],
    ]);
  });
});

describe("published duplicate (C14)", () => {
  it("fails when the dedupe key is among the published keys", () => {
    const item = eventWith();
    const failures = checkItem(input({ item, publishedKeys: new Set([dedupeKey(item)]) }));
    expect(failures).toEqual([{ check: "published_duplicate", message: expect.any(String) }]);
  });

  it("passes when the published keys hold another key", () => {
    expect(checkItem(input({ publishedKeys: new Set(["event|something else|2030-05-10|nowhere"]) }))).toEqual([]);
  });
});

describe("every check runs (C15)", () => {
  it("reports window, past and a dead source together in order", () => {
    const item = eventWith({}, { startsAt: "2030-04-20T18:00:00+01:00", endsAt: undefined });
    const answers = allAt200(item);
    answers.set(item.sources[1]?.url as string, { status: 404 });
    expect(names(checkItem(input({ item, urlAnswers: answers })))).toEqual([
      "event_window",
      "event_not_past",
      "sources_reachable",
    ]);
  });

  it("lists all seven checks in their fixed order", () => {
    expect([...CHECKS]).toEqual([
      "required_fields",
      "length_limits",
      "end_after_start",
      "event_window",
      "event_not_past",
      "sources_reachable",
      "published_duplicate",
    ]);
    const item = eventWith(
      { title: "t".repeat(141), summary: "" },
      { startsAt: "2030-04-20T18:00:00+01:00", endsAt: "2030-04-20T17:00:00+01:00" },
    );
    const answers = new Map<string, UrlAnswer>([[item.sources[0]?.url as string, { status: 500 }]]);
    const failures = checkItem(input({ item, urlAnswers: answers, publishedKeys: new Set([dedupeKey(item)]) }));
    expect([...new Set(names(failures))]).toEqual([
      "required_fields",
      "length_limits",
      "end_after_start",
      "event_window",
      "event_not_past",
      "sources_reachable",
      "published_duplicate",
    ]);
  });
});
