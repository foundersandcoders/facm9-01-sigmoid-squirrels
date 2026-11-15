// @vitest-environment node
// Draft runs (C10 to C27, C32) through the app's HTTP interface, in process over an in-memory DuckDB
// store with a fixed May 2030 clock, a fake URL checker and the fake publisher. Items reach checked
// the real way: brief, ingest, check run. Assertions read HTTP answers and the fake's entries and calls.
import { afterEach, describe, expect, it } from "vitest";
import type { ResearchItem } from "../../../packages/research-contract/src/index";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp, type AppDeps } from "./app";
import type { UrlAnswer } from "./checks";
import { createEmdashPublisher } from "./emdash-publisher";
import { mapItem } from "./entry-mapping";
import { createFakePublisher, type FakeCall, type FakePublisher } from "./fake-publisher";
import type { Publisher } from "./publisher";
import { ContentStore } from "./store";

type Obj = Record<string, unknown>;
type App = ReturnType<typeof createApp>;

const FIRST_TICK = "2030-05-02T09:00:00.000Z";
const ACTOR_HEADER = "x-content-actor";
const ACTOR = "editor-1";
const BRIEF_ID = demoBrief().briefId;
const EVENT_ID = "news-example-lantern-evening-2030";
const NEWS_ID = "news-example-ferry-timetable-2030";

type HistoryEntry = { at: string; actor: string; stage: string; reason: string };
type Publication = { collection: "events" | "news"; entryId: string; state: "draft" | "conflict" };
type ItemDetail = {
  item: { id: string; externalId: string; stage: string; research: Obj };
  history: HistoryEntry[];
  publication: Publication | null;
};
type DraftResult = {
  itemId: string;
  externalId: string;
  outcome: "created" | "updated" | "conflict" | "failed";
  collection?: "events" | "news";
  entryId?: string;
  error?: string;
};
type DraftRunDoc = { results: DraftResult[]; created: number; updated: number; conflicts: number; failed: number };

// ---- test doubles -------------------------------------------------------------------------------

interface Clock {
  now: () => Date;
  given: string[];
}

function mayClock(): Clock {
  let ticks = 0;
  const given: string[] = [];
  return {
    given,
    now: () => {
      const at = new Date(Date.parse(FIRST_TICK) + 1000 * ticks++);
      given.push(at.toISOString());
      return at;
    },
  };
}

function sequentialIds(): () => string {
  let n = 0;
  return () => `item-${++n}`;
}

const opened: ContentStore[] = [];

afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

interface TestApp {
  app: App;
  store: ContentStore;
  publisher: FakePublisher;
  clock: Clock;
}

async function openTestApp(
  options: { answers?: Record<string, UrlAnswer>; publisher?: Publisher | null } = {},
): Promise<TestApp> {
  const store = await ContentStore.open(":memory:");
  opened.push(store);
  const clock = mayClock();
  const fake = createFakePublisher();
  const answers = options.answers ?? {};
  const deps: AppDeps = {
    now: clock.now,
    newId: sequentialIds(),
    checkUrl: async (url: string) => answers[url] ?? { status: 200 },
  };
  if (options.publisher !== null) deps.publisher = options.publisher ?? fake;
  const app = createApp(store, deps);
  return { app, store, publisher: fake, clock };
}

// ---- fixtures -----------------------------------------------------------------------------------

function mixed() {
  const found = validBatches().find((candidate) => candidate.name === "mixed");
  if (!found) throw new Error("no mixed fixture");
  return found.batch;
}

function fixtureItem(kind: "event" | "news"): Obj {
  const item = mixed().items.find((candidate) => (candidate as Obj).kind === kind);
  if (!item) throw new Error(`no ${kind} item`);
  return structuredClone(item) as Obj;
}

function eventItem(changes: Obj = {}): Obj {
  return { ...fixtureItem("event"), ...changes };
}

function newsItem(changes: Obj = {}): Obj {
  return { ...fixtureItem("news"), ...changes };
}

function batchOf(...items: unknown[]) {
  return { schemaVersion: 1, briefId: BRIEF_ID, items };
}

// ---- requests -----------------------------------------------------------------------------------

async function ingest(app: App, batch: unknown): Promise<void> {
  const res = await app.request("/api/batches", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(batch),
  });
  expect(res.status).toBe(200);
}

async function registerBrief(app: App): Promise<void> {
  const res = await app.request("/api/briefs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(demoBrief()),
  });
  expect(res.status).toBe(200);
}

async function runCheck(app: App): Promise<void> {
  const res = await app.request("/api/checks", { method: "POST", headers: { [ACTOR_HEADER]: ACTOR } });
  expect(res.status).toBe(200);
}

function postDrafts(app: App, actor: string = ACTOR): Promise<Response> {
  return Promise.resolve(app.request("/api/drafts", { method: "POST", headers: { [ACTOR_HEADER]: actor } }));
}

/** Posts a draft run and answers its document. */
async function stageAll(app: App, actor: string = ACTOR): Promise<DraftRunDoc> {
  const res = await postDrafts(app, actor);
  expect(res.status).toBe(200);
  return (await res.json()) as DraftRunDoc;
}

/** Ingests a changed copy of the item and runs the checks again. */
async function resend(app: App, item: Obj, changes: Obj): Promise<void> {
  await ingest(app, batchOf({ ...item, ...changes }));
  await runCheck(app);
}

async function getDetail(app: App, id: string): Promise<ItemDetail> {
  const res = await app.request(`/api/items/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ItemDetail;
}

/** Brief, the mixed batch (event item-1, news item-2) and a check run: both at checked. */
async function checkedMixed(t: TestApp): Promise<void> {
  await registerBrief(t.app);
  await ingest(t.app, mixed());
  await runCheck(t.app);
  expect((await getDetail(t.app, "item-1")).item.stage).toBe("checked");
  expect((await getDetail(t.app, "item-2")).item.stage).toBe("checked");
}

function resultFor(doc: DraftRunDoc, externalId: string): DraftResult {
  const found = doc.results.find((r) => r.externalId === externalId);
  if (!found) throw new Error(`no result for ${externalId}`);
  return found;
}

function newest(detail: ItemDetail): HistoryEntry {
  const entry = detail.history[detail.history.length - 1];
  if (!entry) throw new Error("no history");
  return entry;
}

/** Stages the mixed batch and answers the event's entry id. */
async function stagedEvent(t: TestApp): Promise<string> {
  await checkedMixed(t);
  const run = await stageAll(t.app);
  const entryId = resultFor(run, EVENT_ID).entryId;
  if (!entryId) throw new Error("no entry id");
  return entryId;
}

// ---- creating -----------------------------------------------------------------------------------

describe("a draft run over checked items (C10)", () => {
  it("creates a draft in events for the event and in news for the news item", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    const res = await postDrafts(t.app);
    expect(res.status).toBe(200);
    const run = (await res.json()) as DraftRunDoc;

    expect(run).toMatchObject({ created: 2, updated: 0, conflicts: 0, failed: 0 });
    expect(run.results).toHaveLength(2);
    const events = t.publisher.entries("events");
    const news = t.publisher.entries("news");
    expect(events).toHaveLength(1);
    expect(news).toHaveLength(1);

    expect(resultFor(run, EVENT_ID)).toEqual({
      itemId: "item-1",
      externalId: EVENT_ID,
      outcome: "created",
      collection: "events",
      entryId: events[0]?.entryId,
    });
    expect(resultFor(run, NEWS_ID)).toEqual({
      itemId: "item-2",
      externalId: NEWS_ID,
      outcome: "created",
      collection: "news",
      entryId: news[0]?.entryId,
    });
  });

  it("fills every mapped field and the mapping's slug", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    await stageAll(t.app);
    const [event] = t.publisher.entries("events");
    const [news] = t.publisher.entries("news");
    const eventDraft = mapItem(fixtureItem("event") as unknown as ResearchItem, "item-1");
    const newsDraft = mapItem(fixtureItem("news") as unknown as ResearchItem, "item-2");

    expect(event?.data).toEqual(eventDraft.data);
    expect(event?.slug).toBe(eventDraft.slug);
    expect(event?.data).toMatchObject({
      title: "Lantern evening on the quay",
      starts_at: "2030-05-10T17:00:00Z",
      venue_name: "The old quay",
      price: "Free",
    });
    expect(news?.data).toEqual(newsDraft.data);
    expect(news?.slug).toBe(newsDraft.slug);
    expect(news?.data.happened_at).toBe("2030-05-02T07:00:00Z");
  });
});

describe("drafts only (C11)", () => {
  it("asks for a draft on every call and holds every entry as a draft", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    await stageAll(t.app);
    expect(t.publisher.calls.length).toBeGreaterThan(0);
    for (const call of t.publisher.calls) expect("status" in call ? call.status : call.op).toBe("draft");
    for (const entry of t.publisher.entries()) expect(entry.status).toBe("draft");
  });
});

describe("the move to staged (C12, C13)", () => {
  it("moves each item to staged with one history entry naming the collection and entry", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    const before = t.clock.given.length;
    const run = await stageAll(t.app);
    const duringRun = t.clock.given.slice(before);

    for (const [id, externalId, collection] of [
      ["item-1", EVENT_ID, "events"],
      ["item-2", NEWS_ID, "news"],
    ] as const) {
      const detail = await getDetail(t.app, id);
      expect(detail.item.stage).toBe("staged");
      expect(detail.history).toHaveLength(3);
      const entry = newest(detail);
      expect(entry).toMatchObject({ stage: "staged", actor: ACTOR });
      expect(duringRun).toContain(entry.at);
      expect(entry.reason).toContain(collection);
      expect(entry.reason).toContain(resultFor(run, externalId).entryId);
    }
    const event = await getDetail(t.app, "item-1");
    const news = await getDetail(t.app, "item-2");
    expect(newest(event).at).toBe(newest(news).at);
  });

  it("shows the link on the item without its rev", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    const run = await stageAll(t.app);
    const detail = await getDetail(t.app, "item-1");
    expect(detail.publication).toEqual({
      collection: "events",
      entryId: resultFor(run, EVENT_ID).entryId,
      state: "draft",
      slot: null,
      publishedAt: null,
      late: false,
    });
    expect(detail.publication).not.toHaveProperty("rev");
  });

  it("shows no link on an item never sent", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    expect((await getDetail(t.app, "item-1")).publication).toBeNull();
  });
});

describe("taxonomy terms", () => {
  it("assigns only existing terms and lists unknown names in the reason", async () => {
    const t = await openTestApp();
    await registerBrief(t.app);
    await ingest(t.app, batchOf(eventItem({ categories: ["Music"], tags: ["nonexistent-tag"] })));
    await runCheck(t.app);
    await stageAll(t.app);
    const [entry] = t.publisher.entries("events");
    expect(entry?.categories).toEqual(["Music"]);
    expect(entry?.tags).not.toContain("nonexistent-tag");
    const reason = newest(await getDetail(t.app, "item-1")).reason;
    expect(reason).toContain("nonexistent-tag");
    expect(reason).not.toContain("Music");
  });
});

describe("nothing to send (C14, C15)", () => {
  it("sends nothing for items at received, rejected and staged", async () => {
    const deadNewsUrl = (fixtureItem("news").sources as Obj[])[0]?.url as string;
    const t = await openTestApp({ answers: { [deadNewsUrl]: { status: 404 } } });
    await registerBrief(t.app);
    await ingest(t.app, mixed());
    await runCheck(t.app);
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("rejected");
    await stageAll(t.app);
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("staged");
    await ingest(
      t.app,
      batchOf(
        newsItem({
          externalId: "news-fresh",
          title: "Another story",
          sources: [{ ...(fixtureItem("news").sources as Obj[])[1], url: "https://fresh.example/story" }],
        }),
      ),
    );
    expect((await getDetail(t.app, "item-3")).item.stage).toBe("received");

    const calls = t.publisher.calls.length;
    const run = await stageAll(t.app);
    expect(run).toEqual({ results: [], created: 0, updated: 0, conflicts: 0, skipped: 0, failed: 0 });
    expect(t.publisher.calls).toHaveLength(calls);
  });

  it("answers no results on an empty store", async () => {
    const t = await openTestApp();
    expect(await stageAll(t.app)).toEqual({ results: [], created: 0, updated: 0, conflicts: 0, skipped: 0, failed: 0 });
    expect(t.publisher.calls).toEqual([]);
  });

  it("changes nothing on a second run right after the first", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    await stageAll(t.app);
    const calls = t.publisher.calls.length;
    const before = [await getDetail(t.app, "item-1"), await getDetail(t.app, "item-2")];
    const run = await stageAll(t.app);
    expect(run.results).toEqual([]);
    expect(t.publisher.calls).toHaveLength(calls);
    expect([await getDetail(t.app, "item-1"), await getDetail(t.app, "item-2")]).toEqual(before);
    expect(t.publisher.entries("events")).toHaveLength(1);
    expect(t.publisher.entries("news")).toHaveLength(1);
  });
});

describe("the status after a run (C27)", () => {
  it("counts the staged items", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    await stageAll(t.app);
    const res = await t.app.request("/api/status");
    const status = (await res.json()) as { stages: Record<string, number> };
    expect(status.stages.staged).toBe(2);
    expect(status.stages.checked).toBe(0);
  });
});

// ---- updating -----------------------------------------------------------------------------------

describe("an updated item (C16 to C18)", () => {
  it("updates its draft with the rev of the last write", async () => {
    const t = await openTestApp();
    const entryId = await stagedEvent(t);
    const revAfterCreate = t.publisher.entry(entryId)?.rev;

    await resend(t.app, fixtureItem("event"), { summary: "A new summary for the lantern evening." });
    const run = await stageAll(t.app);

    expect(run.results).toEqual([
      { itemId: "item-1", externalId: EVENT_ID, outcome: "updated", collection: "events", entryId },
    ]);
    expect(run).toMatchObject({ created: 0, updated: 1, conflicts: 0, failed: 0 });
    expect(t.publisher.entry(entryId)?.data.summary).toBe("A new summary for the lantern evening.");
    const last = t.publisher.calls[t.publisher.calls.length - 1];
    expect(last?.op).toBe("updateDraft");
    if (last?.op !== "updateDraft") return;
    expect(last.input.entryId).toBe(entryId);
    expect(last.input.expectedRev).toBe(revAfterCreate);
    expect(t.publisher.entries("events")).toHaveLength(1);
  });

  it("moves the item to staged again and stores the new rev", async () => {
    const t = await openTestApp();
    const entryId = await stagedEvent(t);
    await resend(t.app, fixtureItem("event"), { summary: "Second version." });
    await stageAll(t.app);

    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("staged");
    expect(detail.history.map((h) => h.stage)).toEqual([
      "received",
      "checked",
      "staged",
      "received",
      "checked",
      "staged",
    ]);
    expect(newest(detail).reason).toContain(entryId);
    expect(detail.publication).toEqual({ collection: "events", entryId, state: "draft", slot: null, publishedAt: null, late: false });

    await resend(t.app, fixtureItem("event"), { summary: "Third version." });
    const third = await stageAll(t.app);
    expect(resultFor(third, EVENT_ID).outcome).toBe("updated");
    expect(t.publisher.entry(entryId)?.data.summary).toBe("Third version.");
  });

  it("keeps the entry's slug when the title changes", async () => {
    const t = await openTestApp();
    const entryId = await stagedEvent(t);
    const slug = t.publisher.entry(entryId)?.slug;
    await resend(t.app, fixtureItem("event"), { title: "Lantern evening moves to the green" });
    expect(resultFor(await stageAll(t.app), EVENT_ID).outcome).toBe("updated");
    expect(t.publisher.entry(entryId)?.data.title).toBe("Lantern evening moves to the green");
    expect(t.publisher.entry(entryId)?.slug).toBe(slug);
  });

  it("keeps the entry's terms when the tags change", async () => {
    const t = await openTestApp();
    const entryId = await stagedEvent(t);
    const tags = t.publisher.entry(entryId)?.tags;
    const categories = t.publisher.entry(entryId)?.categories;
    await resend(t.app, fixtureItem("event"), { tags: ["outdoors", "free"], categories: ["community"] });
    expect(resultFor(await stageAll(t.app), EVENT_ID).outcome).toBe("updated");
    expect(t.publisher.entry(entryId)?.tags).toEqual(tags);
    expect(t.publisher.entry(entryId)?.categories).toEqual(categories);
  });
});

// ---- conflicts ----------------------------------------------------------------------------------

describe("an entry an editor changed (C19 to C22)", () => {
  async function editedAndResent(t: TestApp): Promise<{ entryId: string; edited: Obj; editorRev: string }> {
    const entryId = await stagedEvent(t);
    const data = t.publisher.entry(entryId)?.data as Obj;
    const edited = { ...data, title: "Editor's title" };
    t.publisher.editAsEditor(entryId, edited);
    const editorRev = t.publisher.entry(entryId)?.rev as string;
    await resend(t.app, fixtureItem("event"), { summary: "The scout changed this." });
    return { entryId, edited, editorRev };
  }

  it("keeps the editor's version (C19)", async () => {
    const t = await openTestApp();
    const { entryId, edited, editorRev } = await editedAndResent(t);
    await stageAll(t.app);
    expect(t.publisher.entry(entryId)?.data).toEqual(edited);
    expect(t.publisher.entry(entryId)?.rev).toBe(editorRev);
  });

  it("records a conflict in the result and the audit log (C20)", async () => {
    const t = await openTestApp();
    const { entryId } = await editedAndResent(t);
    const run = await stageAll(t.app);
    expect(run.results).toEqual([
      { itemId: "item-1", externalId: EVENT_ID, outcome: "conflict", collection: "events", entryId },
    ]);
    expect(run).toMatchObject({ created: 0, updated: 0, conflicts: 1, failed: 0 });
    const reason = newest(await getDetail(t.app, "item-1")).reason;
    expect(reason.startsWith("Conflict")).toBe(true);
    expect(reason).toContain("events");
    expect(reason).toContain(entryId);
  });

  it("moves the item to staged with the link in conflict (C21)", async () => {
    const t = await openTestApp();
    const { entryId } = await editedAndResent(t);
    await stageAll(t.app);
    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("staged");
    expect(newest(detail).stage).toBe("staged");
    expect(detail.publication).toEqual({ collection: "events", entryId, state: "conflict", slot: null, publishedAt: null, late: false });
  });

  it("sends no write for the entry on later runs (C22)", async () => {
    const t = await openTestApp();
    const { entryId, edited } = await editedAndResent(t);
    await stageAll(t.app);
    const calls = t.publisher.calls.length;

    await resend(t.app, fixtureItem("event"), { summary: "The scout changed this again." });
    const run = await stageAll(t.app);
    expect(t.publisher.calls).toHaveLength(calls);
    expect(resultFor(run, EVENT_ID)).toMatchObject({ outcome: "conflict", collection: "events", entryId });
    expect(run.conflicts).toBe(1);

    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("staged");
    expect(detail.publication?.state).toBe("conflict");
    const reason = newest(detail).reason;
    expect(reason).toContain("editor's version is kept");
    expect(reason.startsWith("Not sent")).toBe(true);
    expect(t.publisher.entry(entryId)?.data).toEqual(edited);
  });
});

describe("an entry an editor deleted (C23)", () => {
  it("records a conflict and does not create the entry again", async () => {
    const t = await openTestApp();
    const entryId = await stagedEvent(t);
    t.publisher.deleteAsEditor(entryId);
    await resend(t.app, fixtureItem("event"), { summary: "Changed after the entry was deleted." });
    const callsBefore = t.publisher.calls.length;

    const run = await stageAll(t.app);
    expect(resultFor(run, EVENT_ID)).toMatchObject({ outcome: "conflict", collection: "events", entryId });
    expect(t.publisher.calls.slice(callsBefore).some((call: FakeCall) => call.op === "createDraft")).toBe(false);
    expect(t.publisher.entries("events")).toEqual([]);

    const detail = await getDetail(t.app, "item-1");
    const reason = newest(detail).reason;
    expect(reason.startsWith("Conflict")).toBe(true);
    expect(reason).toContain("not found");
    expect(detail.item.stage).toBe("staged");
    expect(detail.publication).toEqual({ collection: "events", entryId, state: "conflict", slot: null, publishedAt: null, late: false });
  });
});

// ---- failures, races, no publisher --------------------------------------------------------------

describe("a failing publisher (C24)", () => {
  it("reports the failure, leaves the item at checked and creates it on the next run", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    t.publisher.beforeCall = (call: FakeCall) => {
      if (call.op === "createDraft" && call.input.collection === "events") throw new Error("fetch failed");
    };
    const res = await postDrafts(t.app);
    expect(res.status).toBe(200);
    const run = (await res.json()) as DraftRunDoc;

    const failed = resultFor(run, EVENT_ID);
    expect(failed.outcome).toBe("failed");
    expect(failed.error).toContain("fetch failed");
    expect(failed).not.toHaveProperty("entryId");
    expect(resultFor(run, NEWS_ID).outcome).toBe("created");
    expect(run).toMatchObject({ created: 1, updated: 0, conflicts: 0, failed: 1 });

    const event = await getDetail(t.app, "item-1");
    expect(event.item.stage).toBe("checked");
    expect(event.history).toHaveLength(2);
    expect(event.publication).toBeNull();
    expect(t.publisher.entries("events")).toEqual([]);

    t.publisher.beforeCall = undefined;
    const next = await stageAll(t.app);
    expect(next.results).toEqual([
      expect.objectContaining({ itemId: "item-1", outcome: "created", collection: "events" }),
    ]);
    expect(t.publisher.entries("events")).toHaveLength(1);
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("staged");
  });
});

describe("a resend during a run (C25)", () => {
  it("keeps the link, leaves the new content at received and updates the entry next time", async () => {
    const t = await openTestApp();
    await registerBrief(t.app);
    await ingest(t.app, batchOf(eventItem()));
    await runCheck(t.app);

    let resendOnFirstCreate = true;
    t.publisher.beforeCall = async (call: FakeCall) => {
      if (resendOnFirstCreate && call.op === "createDraft") {
        resendOnFirstCreate = false;
        await ingest(t.app, batchOf(eventItem({ summary: "Changed while drafting." })));
      }
    };
    const run = await stageAll(t.app);
    const entryId = t.publisher.entries("events")[0]?.entryId;
    expect(entryId).toBeDefined();
    expect(resultFor(run, EVENT_ID)).toMatchObject({ outcome: "created", entryId });

    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("received");
    expect(detail.item.research.summary).toBe("Changed while drafting.");
    expect(detail.publication).toEqual({ collection: "events", entryId, state: "draft", slot: null, publishedAt: null, late: false });
    expect(detail.history.map((h) => h.stage)).not.toContain("staged");

    t.publisher.beforeCall = undefined;
    await runCheck(t.app);
    const next = await stageAll(t.app);
    expect(resultFor(next, EVENT_ID)).toMatchObject({ outcome: "updated", entryId });
    expect(t.publisher.entry(entryId as string)?.data.summary).toBe("Changed while drafting.");
    expect(t.publisher.entries("events")).toHaveLength(1);
  });
});

describe("an app without a publisher (C26)", () => {
  it("answers 503 naming EMDASH_TOKEN and changes nothing", async () => {
    const t = await openTestApp({ publisher: null });
    await checkedMixed(t);
    const before = [await getDetail(t.app, "item-1"), await getDetail(t.app, "item-2")];
    const res = await postDrafts(t.app);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("EMDASH_TOKEN");
    expect([await getDetail(t.app, "item-1"), await getDetail(t.app, "item-2")]).toEqual(before);
  });
});

describe("the actor header", () => {
  it("refuses an actor header that is too long", async () => {
    const t = await openTestApp();
    await checkedMixed(t);
    const res = await postDrafts(t.app, "a".repeat(65));
    expect(res.status).toBe(400);
    expect(t.publisher.calls).toEqual([]);
  });
});

describe("the token never leaves the publisher (C32)", () => {
  it("is absent from the answer, the results and the history when EmDash refuses it", async () => {
    const token = "ec_pat_test_secret";
    const refusing = (async () =>
      new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid token" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const publisher = createEmdashPublisher({ fetch: refusing, baseUrl: "http://emdash.test", token });
    const t = await openTestApp({ publisher });
    await checkedMixed(t);

    const res = await postDrafts(t.app);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(token);
    const run = JSON.parse(text) as DraftRunDoc;
    expect(run.failed).toBe(2);
    for (const result of run.results) {
      expect(result.outcome).toBe("failed");
      expect(result.error).toContain("401");
      expect(result.error).not.toContain(token);
    }
    for (const id of ["item-1", "item-2"]) {
      const detail = await getDetail(t.app, id);
      expect(detail.item.stage).toBe("checked");
      expect(JSON.stringify(detail)).not.toContain(token);
    }
  });
});
