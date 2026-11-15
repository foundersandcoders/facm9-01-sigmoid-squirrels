// @vitest-environment node
// The content server's HTTP interface, run in process over an in-memory DuckDB store.
import { afterEach, describe, expect, it } from "vitest";
import {
  parseIngestResponse,
  parseResearchItem,
  type IngestResponse,
  type ResearchItem,
} from "../../../packages/research-contract/src/index";
import { validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp, type AppDeps } from "./app";
import { ContentStore } from "./store";

type Obj = Record<string, unknown>;
type App = ReturnType<typeof createApp>;

const FIRST_TICK = "2030-06-01T00:00:00.000Z";
const SEVEN_STAGES = ["received", "checked", "staged", "scheduled", "published", "rejected", "withdrawn"];

function fixedClock(): () => Date {
  let ticks = 0;
  return () => new Date(Date.parse(FIRST_TICK) + 1000 * ticks++);
}

function sequentialIds(): () => string {
  let n = 0;
  return () => `item-${++n}`;
}

const opened: ContentStore[] = [];

async function openTestApp(overrides: AppDeps = {}): Promise<{ app: App; store: ContentStore }> {
  const store = await ContentStore.open(":memory:");
  opened.push(store);
  const app = createApp(store, { now: fixedClock(), newId: sequentialIds(), ...overrides });
  return { app, store };
}

afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

function fixture(name: "mixed" | "optional-fields") {
  const found = validBatches().find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no ${name} fixture`);
  return found.batch;
}

const BRIEF_ID = fixture("mixed").briefId;

function mixedItem(kind: "event" | "news"): Obj {
  const item = fixture("mixed").items.find((candidate) => candidate.kind === kind);
  if (!item) throw new Error(`no ${kind} item`);
  return structuredClone(item) as Obj;
}

function eventItem(changes: Obj = {}): ResearchItem {
  return { ...mixedItem("event"), ...changes } as unknown as ResearchItem;
}

function newsItem(changes: Obj = {}): ResearchItem {
  return { ...mixedItem("news"), ...changes } as unknown as ResearchItem;
}

function batchOf(...items: unknown[]) {
  return { schemaVersion: 1 as const, briefId: BRIEF_ID, items };
}

function submit(app: App, batch: unknown, actor?: string): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (actor !== undefined) headers["x-content-actor"] = actor;
  return Promise.resolve(
    app.request("/api/batches", { method: "POST", headers, body: typeof batch === "string" ? batch : JSON.stringify(batch) }),
  );
}

async function ingest(app: App, batch: unknown, actor?: string): Promise<IngestResponse> {
  const res = await submit(app, batch, actor);
  expect(res.status).toBe(200);
  return (await res.json()) as IngestResponse;
}

type ErrorBody = { error: unknown; issues?: unknown };
type HistoryEntry = { at: string; actor: string; stage: string; reason: string };
type ItemDetail = {
  item: {
    id: string;
    externalId: string;
    kind: string;
    stage: string;
    briefId: string;
    createdAt: string;
    updatedAt: string;
    research: Obj;
    sources: unknown;
  };
  history: HistoryEntry[];
};
type ItemList = { items: Obj[] };
type StatusBody = { stages: Record<string, number>; total: number };

async function getJson<T = unknown>(app: App, path: string): Promise<{ status: number; body: T }> {
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as T };
}

async function body<T>(app: App, path: string): Promise<T> {
  const { status, body: json } = await getJson<T>(app, path);
  expect(status).toBe(200);
  return json;
}

function getDetail(app: App, id: string): Promise<ItemDetail> {
  return body<ItemDetail>(app, `/api/items/${id}`);
}

function getList(app: App, query = ""): Promise<ItemList> {
  return body<ItemList>(app, `/api/items${query}`);
}

function getStatus(app: App): Promise<StatusBody> {
  return body<StatusBody>(app, "/api/status");
}

async function snapshot(app: App, ids: string[]) {
  return {
    items: await Promise.all(ids.map((id) => getDetail(app, id))),
    list: await getList(app),
    status: await getStatus(app),
  };
}

describe("POST /api/batches with new items (C1)", () => {
  it("accepts the mixed batch and answers per item in batch order", async () => {
    const { app } = await openTestApp();
    const batch = fixture("mixed");
    const res = await submit(app, batch);
    expect(res.status).toBe(200);
    const json: unknown = await res.json();
    expect(parseIngestResponse(json).ok).toBe(true);
    expect(json).toEqual({
      schemaVersion: 1,
      briefId: BRIEF_ID,
      results: [
        { index: 0, status: "accepted", outcome: "created", externalId: "news-example-lantern-evening-2030", itemId: "item-1" },
        { index: 1, status: "accepted", outcome: "created", externalId: "news-example-ferry-timetable-2030", itemId: "item-2" },
      ],
    });
  });

  it("accepts every item of the optional-fields batch", async () => {
    const { app } = await openTestApp();
    const response = await ingest(app, fixture("optional-fields"));
    expect(parseIngestResponse(response).ok).toBe(true);
    expect(response.results).toHaveLength(5);
    expect(response.results.map((r) => [r.index, r.status])).toEqual([
      [0, "accepted"],
      [1, "accepted"],
      [2, "accepted"],
      [3, "accepted"],
      [4, "accepted"],
    ]);
  });
});

describe("invalid items (C2)", () => {
  it("answers invalid with the contract's issues and keeps the valid items", async () => {
    const { app } = await openTestApp();
    const bad = newsItem({ sources: [] });
    const expectedIssues = parseResearchItem(bad);
    expect(expectedIssues.ok).toBe(false);
    const response = await ingest(app, batchOf(eventItem(), bad));
    expect(response.results[0]).toMatchObject({ index: 0, status: "accepted", outcome: "created" });
    expect(response.results[1]).toEqual({
      index: 1,
      status: "invalid",
      externalId: "news-example-ferry-timetable-2030",
      issues: expectedIssues.ok ? [] : expectedIssues.issues,
    });
    expect(response.results[1]).toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: "sources" })]) });
    const list = await getList(app);
    expect(list.items).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ["an empty externalId", { ...mixedItem("news"), externalId: "" }],
    ["no externalId", (() => { const item = mixedItem("news"); delete item.externalId; return item; })()],
    ["null", null],
    ["a string", "not an item"],
  ])("answers invalid without externalId for an item with %s", async (_name, item) => {
    const { app } = await openTestApp();
    const response = await ingest(app, batchOf(item));
    expect(parseIngestResponse(response).ok).toBe(true);
    expect(response.results).toHaveLength(1);
    expect(response.results[0]).toMatchObject({ index: 0, status: "invalid" });
    expect(response.results[0]).not.toHaveProperty("externalId");
    expect((await getStatus(app)).total).toBe(0);
  });
});

describe("bad batches (C3, C4)", () => {
  it("refuses a body that is not JSON", async () => {
    const { app } = await openTestApp();
    const res = await submit(app, "not json");
    expect(res.status).toBe(400);
    const json = (await res.json()) as ErrorBody;
    expect(typeof json.error).toBe("string");
    expect(json).not.toHaveProperty("issues");
    expect((await getStatus(app)).total).toBe(0);
  });

  it("refuses a batch with the wrong schema version", async () => {
    const { app } = await openTestApp();
    const res = await submit(app, { ...fixture("mixed"), schemaVersion: 2 });
    expect(res.status).toBe(400);
    const json = (await res.json()) as ErrorBody;
    expect(typeof json.error).toBe("string");
    expect(json.issues).toEqual([{ path: "schemaVersion", message: "Must be 1" }]);
    expect((await getStatus(app)).total).toBe(0);
  });

  it("refuses a batch without items", async () => {
    const { app } = await openTestApp();
    const res = await submit(app, { schemaVersion: 1, briefId: BRIEF_ID });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { issues: { path: string }[] };
    expect(json.issues.map((issue) => issue.path)).toContain("items");
    expect((await getStatus(app)).total).toBe(0);
  });

  it("answers an empty batch with no results", async () => {
    const { app } = await openTestApp();
    const response = await ingest(app, batchOf());
    expect(response).toEqual({ schemaVersion: 1, briefId: BRIEF_ID, results: [] });
  });
});

describe("history and actor (C15, C16)", () => {
  it("records one received entry for a new item", async () => {
    const { app } = await openTestApp();
    await ingest(app, fixture("mixed"));
    const detail = await getDetail(app, "item-1");
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({ at: FIRST_TICK, stage: "received" });
    expect(detail.history[0]?.reason).toContain(BRIEF_ID);
  });

  it("records the actor named in the header", async () => {
    const { app } = await openTestApp();
    await ingest(app, fixture("mixed"), "events-scout");
    const detail = await getDetail(app, "item-1");
    expect(detail.history[0]?.actor).toBe("events-scout");
  });

  it("records unknown when no actor is named", async () => {
    const { app } = await openTestApp();
    await ingest(app, fixture("mixed"));
    const detail = await getDetail(app, "item-1");
    expect(detail.history[0]?.actor).toBe("unknown");
  });

  it("accepts an actor of 64 characters", async () => {
    const { app } = await openTestApp();
    const actor = "a".repeat(64);
    await ingest(app, fixture("mixed"), actor);
    expect((await getDetail(app, "item-1")).history[0]?.actor).toBe(actor);
  });

  it.each([
    ["only spaces", "   "],
    ["65 characters", "a".repeat(65)],
  ])("refuses an actor of %s and stores nothing", async (_name, actor) => {
    const { app } = await openTestApp();
    const res = await submit(app, fixture("mixed"), actor);
    expect(res.status).toBe(400);
    expect(typeof ((await res.json()) as ErrorBody).error).toBe("string");
    expect((await getStatus(app)).total).toBe(0);
  });
});

describe("the store's interface (C17)", () => {
  it("has no method that writes or deletes audit entries or runs SQL", () => {
    expect(Object.getOwnPropertyNames(ContentStore.prototype).sort()).toEqual([
      "calendarItems",
      "checkWork",
      "close",
      "constructor",
      "countByStage",
      "cycleItem",
      "cycleWork",
      "draftWork",
      "getItem",
      "ingest",
      "latestRejections",
      "listItems",
      "moveItem",
      "recordDraft",
      "recordPublication",
      "recordSlot",
      "saveBrief",
      "updateLink",
    ]);
  });
});

describe("GET /api/items/:id (C20)", () => {
  it("returns the stored item, its sources and its history", async () => {
    const { app } = await openTestApp();
    const sent = eventItem();
    await ingest(app, batchOf(sent));
    const detail = await getDetail(app, "item-1");
    expect(detail.item).toMatchObject({
      id: "item-1",
      externalId: "news-example-lantern-evening-2030",
      kind: "event",
      stage: "received",
      briefId: BRIEF_ID,
      createdAt: FIRST_TICK,
      updatedAt: FIRST_TICK,
    });
    expect(detail.item.research).toEqual(sent);
    expect(detail.item.sources).toEqual((sent as unknown as Obj).sources);
    expect(detail.history).toHaveLength(1);
  });

  it("answers 404 for an unknown id", async () => {
    const { app } = await openTestApp();
    const { status, body: json } = await getJson<ErrorBody>(app, "/api/items/nope");
    expect(status).toBe(404);
    expect(typeof json.error).toBe("string");
  });
});

describe("GET /api/items (C21)", () => {
  async function twoBatches() {
    const testApp = await openTestApp();
    await ingest(testApp.app, batchOf(eventItem()));
    await ingest(testApp.app, batchOf(newsItem()));
    return testApp.app;
  }

  it("lists summaries by stage, the later batch first", async () => {
    const app = await twoBatches();
    const list = await getList(app, "?stage=received");
    expect(list.items.map((item: Obj) => item.id)).toEqual(["item-2", "item-1"]);
    for (const item of list.items) {
      expect(Object.keys(item).sort()).toEqual(["externalId", "id", "kind", "stage", "title", "updatedAt"]);
    }
    const newsDetail = await getDetail(app, "item-2");
    expect(list.items[0]).toEqual({
      id: "item-2",
      externalId: "news-example-ferry-timetable-2030",
      kind: "news",
      title: "Summer ferry timetable adds evening crossings",
      stage: "received",
      updatedAt: newsDetail.item.updatedAt,
    });
  });

  it("lists nothing for a stage with no items", async () => {
    const app = await twoBatches();
    expect(await getList(app, "?stage=published")).toEqual({ items: [] });
  });

  it("refuses a stage that does not exist", async () => {
    const app = await twoBatches();
    const { status, body: json } = await getJson<ErrorBody>(app, "/api/items?stage=done");
    expect(status).toBe(400);
    expect(typeof json.error).toBe("string");
  });

  it("lists every item without a stage", async () => {
    const app = await twoBatches();
    expect((await getList(app)).items).toHaveLength(2);
  });

  it("limits the list", async () => {
    const app = await twoBatches();
    const list = await getList(app, "?limit=1");
    expect(list.items.map((item: Obj) => item.id)).toEqual(["item-2"]);
    expect((await getList(app, "?limit=500")).items).toHaveLength(2);
  });

  it.each(["0", "501", "1.5", "abc"])("refuses limit=%s", async (limit) => {
    const app = await twoBatches();
    const { status } = await getJson(app, `/api/items?limit=${limit}`);
    expect(status).toBe(400);
  });
});

describe("GET /api/status (C22)", () => {
  it("counts all seven stages at zero on an empty store", async () => {
    const { app } = await openTestApp();
    expect(await getStatus(app)).toEqual({
      stages: Object.fromEntries(SEVEN_STAGES.map((stage) => [stage, 0])),
      total: 0,
      rejections: [],
    });
  });

  it("counts received items after a batch", async () => {
    const { app } = await openTestApp();
    await ingest(app, fixture("mixed"));
    expect(await getStatus(app)).toEqual({
      stages: { received: 2, checked: 0, staged: 0, scheduled: 0, published: 0, rejected: 0, withdrawn: 0 },
      total: 2,
      rejections: [],
    });
  });
});

describe("unknown routes", () => {
  it("answers 404 with an error", async () => {
    const { app } = await openTestApp();
    const { status, body: json } = await getJson<ErrorBody>(app, "/api/nothing-here");
    expect(status).toBe(404);
    expect(typeof json.error).toBe("string");
  });
});

describe("duplicates (C5 to C9)", () => {
  it("treats an event with the same normalised title, date and venue as a duplicate (C5)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const same = await ingest(app, batchOf(eventItem({ externalId: "other", title: "  LANTERN  EVENING ON THE QUAY " })));
    expect(same.results[0]).toEqual({ index: 0, status: "duplicate", externalId: "other", duplicateOf: "item-1" });
    const changed = await ingest(app, batchOf(eventItem({ externalId: "other", title: "Lantern morning on the quay" })));
    expect(changed.results[0]).toMatchObject({ status: "accepted", outcome: "created", externalId: "other" });
  });

  it("treats news with the same canonical first source URL as a duplicate (C6)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(newsItem()));
    const stored = mixedItem("news").sources as Obj[];
    const storedUrl = stored[0]?.url as string;

    const tracked = newsItem({
      externalId: "news-2",
      sources: [{ ...stored[0], url: `${storedUrl}?utm_source=x#top` }],
    });
    expect((await ingest(app, batchOf(tracked))).results[0]).toEqual({
      index: 0,
      status: "duplicate",
      externalId: "news-2",
      duplicateOf: "item-1",
    });

    const otherPath = newsItem({
      externalId: "news-3",
      sources: [{ ...stored[0], url: "https://news.example/transport/another-story" }],
    });
    expect((await ingest(app, batchOf(otherPath))).results[0]).toMatchObject({ status: "accepted", outcome: "created" });

    const secondSourceMatches = newsItem({
      externalId: "news-4",
      sources: [{ ...stored[0], url: "https://news.example/transport/a-fresh-story" }, stored[0]],
    });
    expect((await ingest(app, batchOf(secondSourceMatches))).results[0]).toMatchObject({
      status: "accepted",
      outcome: "created",
    });
  });

  it("never treats an event and a news item with the same title as duplicates (C7)", async () => {
    const { app } = await openTestApp();
    const title = "Lantern evening on the quay";
    const response = await ingest(app, batchOf(eventItem({ title }), newsItem({ title })));
    expect(response.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
  });

  it("finds a duplicate of an item earlier in the same batch (C8)", async () => {
    const { app } = await openTestApp();
    const response = await ingest(app, batchOf(eventItem(), eventItem({ externalId: "other" })));
    expect(response.results[0]).toMatchObject({ status: "accepted", itemId: "item-1" });
    expect(response.results[1]).toEqual({ index: 1, status: "duplicate", externalId: "other", duplicateOf: "item-1" });
  });

  it("stores nothing for a duplicate (C9)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const before = await snapshot(app, ["item-1"]);
    await ingest(app, batchOf(eventItem({ externalId: "other" })));
    expect(await snapshot(app, ["item-1"])).toEqual(before);
  });
});

describe("resends (C10 to C15)", () => {
  const newSource = {
    url: "https://news.example/quay/lantern-evening-update",
    title: "Lantern evening update",
    publisher: "Quayside Courier",
    retrievedAt: "2030-05-05T10:00:00Z",
    excerpt: "The lantern evening goes ahead as planned.",
  };

  it("updates the stored item when the same externalId is sent again (C10)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const before = await getDetail(app, "item-1");
    const response = await ingest(app, batchOf(eventItem({ summary: "Changed.", sources: [newSource] })));
    expect(response.results[0]).toEqual({
      index: 0,
      status: "accepted",
      outcome: "updated",
      externalId: "news-example-lantern-evening-2030",
      itemId: "item-1",
    });
    const after = await getDetail(app, "item-1");
    expect(after.item.research.summary).toBe("Changed.");
    expect(after.item.sources).toEqual([newSource]);
    expect(after.item.createdAt).toBe(before.item.createdAt);
    expect(after.item.updatedAt > before.item.updatedAt).toBe(true);
    expect((await getList(app)).items).toHaveLength(1);
  });

  it("adds a second history entry for a resend and leaves the first alone (C15)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(eventItem()), "events-scout");
    const first = (await getDetail(app, "item-1")).history[0];
    await ingest(app, batchOf(eventItem({ summary: "Changed.", sources: [newSource] })), "news-scout");
    const history = (await getDetail(app, "item-1")).history;
    expect(history).toHaveLength(2);
    expect(history[0]).toEqual(first);
    expect(history[1]).toMatchObject({ stage: "received", actor: "news-scout" });
    expect((history[1]?.at ?? "") > (history[0]?.at ?? "")).toBe(true);
    expect(history[1]?.reason).toContain("Resent");
    expect(history[0]?.actor).toBe("events-scout");
  });

  it("writes nothing when an identical item is resent (C11)", async () => {
    const { app } = await openTestApp();
    const first = await ingest(app, fixture("mixed"));
    const before = await snapshot(app, ["item-1", "item-2"]);
    const second = await ingest(app, fixture("mixed"));
    expect(second.results).toEqual(
      first.results.map((result) => ({ ...result, outcome: "updated" })),
    );
    expect(second.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
    const after = await snapshot(app, ["item-1", "item-2"]);
    expect(after).toEqual(before);
    for (const detail of after.items) expect(detail.history).toHaveLength(1);
  });

  it("answers duplicate when a resend would match another stored item (C12)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(eventItem(), eventItem({ externalId: "b", title: "Another title" })));
    const before = await snapshot(app, ["item-1", "item-2"]);
    const response = await ingest(app, batchOf(eventItem({ externalId: "b" })));
    expect(response.results[0]).toEqual({ index: 0, status: "duplicate", externalId: "b", duplicateOf: "item-1" });
    expect(await snapshot(app, ["item-1", "item-2"])).toEqual(before);
  });

  it("refuses a resend that changes the kind (C13)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const before = await snapshot(app, ["item-1"]);
    const res = await submit(app, batchOf(newsItem({ externalId: "news-example-lantern-evening-2030" })));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { results: { issues?: unknown }[] };
    expect(parseIngestResponse(json).ok).toBe(true);
    expect(json.results[0]).toMatchObject({ index: 0, status: "invalid" });
    expect(json.results[0]?.issues).toEqual([{ path: "kind", message: "Cannot change the kind of a stored item" }]);
    expect(await snapshot(app, ["item-1"])).toEqual(before);
  });

  it("refuses an externalId repeated in one batch (C14)", async () => {
    const { app } = await openTestApp();
    const response = await ingest(app, batchOf(eventItem(), eventItem({ summary: "Second." })));
    expect(parseIngestResponse(response).ok).toBe(true);
    expect(response.results[0]).toMatchObject({ index: 0, status: "accepted", outcome: "created" });
    expect(response.results[1]).toMatchObject({ index: 1, status: "invalid" });
    expect((response.results[1] as { issues: unknown }).issues).toEqual([
      { path: "externalId", message: "Repeated in this batch" },
    ]);
    const detail = await getDetail(app, "item-1");
    expect(detail.item.research.summary).toBe((mixedItem("event") as { summary: string }).summary);
  });
});

describe("a failing ingest (C19)", () => {
  it("stores nothing from a batch that fails part way", async () => {
    let calls = 0;
    const { app } = await openTestApp({
      newId: () => {
        calls += 1;
        if (calls === 1) return "item-1";
        throw new Error("id source failed");
      },
    });
    const res = await submit(app, fixture("mixed"));
    expect(res.status).toBe(500);
    expect(typeof ((await res.json()) as ErrorBody).error).toBe("string");
    expect(await getList(app)).toEqual({ items: [] });
    expect((await getStatus(app)).total).toBe(0);
  });
});
