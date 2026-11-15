// @vitest-environment node
// The publication cycle (C8 to C39) through the app's HTTP interface, in process over an in-memory
// DuckDB store, with a clock the test sets, a fake URL checker and the fake publisher. The region is
// Europe/London and the dates are in May 2030 (BST, UTC+1), so local and UTC times differ. Items reach
// staged the real way: brief, ingest, check run, draft run. Assertions read HTTP answers and the
// fake's entries and calls only.
import { afterEach, describe, expect, it } from "vitest";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp, type AppDeps } from "./app";
import type { UrlAnswer } from "./checks";
import { createFakePublisher, type FakeCall, type FakePublisher } from "./fake-publisher";
import { DEFAULT_SLOT_CONFIG, type SlotConfig } from "./slot-calendar";
import { ContentStore } from "./store";

type Obj = Record<string, unknown>;
type App = ReturnType<typeof createApp>;

const START = "2030-05-02T09:00:00.000Z"; // 10:00 BST
const ACTOR_HEADER = "x-content-actor";
const EDITOR = "editor-1";
const SCHEDULER = "scheduler";
const LONDON = "Europe/London";
const BRIEF_ID = demoBrief().briefId;

const EVENT_ID = "news-example-lantern-evening-2030";
const NEWS_ID = "news-example-ferry-timetable-2030";
const SECOND_NEWS_ID = "news-example-harbour-lights-2030";
const FAIR_ID = "news-example-quay-fair-2030";
const FERRY_TITLE = "Summer ferry timetable adds evening crossings";

// The default news slots of 2 and 3 May 2030 in London: 12:00, 17:00 and 08:00 BST.
const S_NOON = "2030-05-02T11:00:00.000Z";
const S_FIVE = "2030-05-02T16:00:00.000Z";
const S_NEXT_MORNING = "2030-05-03T07:00:00.000Z";

type HistoryEntry = { at: string; actor: string; stage: string; reason: string };
type Publication = {
  collection: "events" | "news";
  entryId: string;
  state: "draft" | "conflict";
  slot: string | null;
  publishedAt: string | null;
  late: boolean;
};
type ItemDetail = {
  item: { id: string; externalId: string; stage: string };
  history: HistoryEntry[];
  publication: Publication | null;
};
type CycleResult = {
  itemId: string;
  externalId: string;
  action: "assigned" | "published" | "archived" | "withdrawn" | "failed";
  slot?: string;
  late?: boolean;
  mirror?: "failed";
  error?: string;
  reason?: string;
};
type CycleRunDoc = {
  results: CycleResult[];
  assigned: number;
  published: number;
  archived: number;
  withdrawn: number;
  failed: number;
};
type DraftRunDoc = {
  results: { itemId: string; externalId: string; outcome: string; entryId?: string }[];
  skipped: number;
};
type CalendarItem = { itemId: string; externalId: string; title: string; stage: string; late: boolean };
type CalendarSlot = { kind: "event" | "news"; at: string; local: string; capacity: number | null; items: CalendarItem[] };
type CalendarDoc = { timeZone: string; from: string; to: string; slots: CalendarSlot[]; unscheduled: CalendarItem[] };

// ---- test doubles -------------------------------------------------------------------------------

/** A clock the test sets; it still moves one millisecond per reading so guards see change. */
interface Clock {
  now: () => Date;
  set: (iso: string) => void;
}

function settableClock(startIso: string): Clock {
  let base = Date.parse(startIso);
  let ticks = 0;
  return {
    now: () => new Date(base + ticks++),
    set: (iso: string) => {
      base = Date.parse(iso);
      ticks = 0;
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
  publisher: FakePublisher;
  clock: Clock;
  answers: Record<string, UrlAnswer>;
}

async function openTestApp(
  options: { slots?: SlotConfig; timeZone?: string; noPublisher?: boolean; start?: string } = {},
): Promise<TestApp> {
  const store = await ContentStore.open(":memory:");
  opened.push(store);
  const clock = settableClock(options.start ?? START);
  const publisher = createFakePublisher();
  const answers: Record<string, UrlAnswer> = {};
  const deps: AppDeps = {
    now: clock.now,
    newId: sequentialIds(),
    checkUrl: async (url: string) => answers[url] ?? { status: 200 },
    slots: options.slots ?? DEFAULT_SLOT_CONFIG,
    timeZone: options.timeZone ?? LONDON,
  };
  if (!options.noPublisher) deps.publisher = publisher;
  return { app: createApp(store, deps), publisher, clock, answers };
}

function slotsWith(changes: { capacity?: number; latestDaysBeforeStart?: number }): SlotConfig {
  return {
    news: { times: ["08:00", "12:00", "17:00"], capacity: changes.capacity ?? 1 },
    events: { latestDaysBeforeStart: changes.latestDaysBeforeStart ?? 0 },
  };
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

function newsItem(changes: Obj = {}): Obj {
  return { ...fixtureItem("news"), ...changes };
}

/** A second news story with its own dedupe key. */
function secondNews(): Obj {
  const base = fixtureItem("news");
  const sources = structuredClone(base.sources) as Obj[];
  sources[0] = { ...sources[0], url: "https://news.example/harbour/lights" };
  return { ...base, externalId: SECOND_NEWS_ID, title: "Harbour lights switched on", sources };
}

/** An all-day event on 18 May 2030 (local), its last day the 19th. */
function fairEvent(): Obj {
  const base = fixtureItem("event");
  return {
    ...base,
    externalId: FAIR_ID,
    title: "Quay fair",
    event: {
      ...(base.event as Obj),
      startsAt: "2030-05-18T00:00:00+01:00",
      endsAt: "2030-05-19T00:00:00+01:00",
      allDay: true,
    },
  };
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
  const res = await app.request("/api/checks", { method: "POST", headers: { [ACTOR_HEADER]: EDITOR } });
  expect(res.status).toBe(200);
}

async function stageAll(app: App): Promise<DraftRunDoc> {
  const res = await app.request("/api/drafts", { method: "POST", headers: { [ACTOR_HEADER]: EDITOR } });
  expect(res.status).toBe(200);
  return (await res.json()) as DraftRunDoc;
}

function postCycle(app: App, actor: string = SCHEDULER): Promise<Response> {
  return Promise.resolve(app.request("/api/cycle", { method: "POST", headers: { [ACTOR_HEADER]: actor } }));
}

async function cycle(app: App, actor: string = SCHEDULER): Promise<CycleRunDoc> {
  const res = await postCycle(app, actor);
  expect(res.status).toBe(200);
  return (await res.json()) as CycleRunDoc;
}

function publishNow(app: App, id: string): Promise<Response> {
  return Promise.resolve(
    app.request(`/api/items/${id}/publish`, { method: "POST", headers: { [ACTOR_HEADER]: EDITOR } }),
  );
}

function moveSlot(app: App, id: string, body: unknown): Promise<Response> {
  return Promise.resolve(
    app.request(`/api/items/${id}/slot`, {
      method: "POST",
      headers: { [ACTOR_HEADER]: EDITOR, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

function getCalendar(app: App, query = ""): Promise<Response> {
  return Promise.resolve(app.request(`/api/calendar${query}`));
}

async function getDetail(app: App, id: string): Promise<ItemDetail> {
  const res = await app.request(`/api/items/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ItemDetail;
}

function newest(detail: ItemDetail): HistoryEntry {
  const entry = detail.history[detail.history.length - 1];
  if (!entry) throw new Error("no history");
  return entry;
}

function resultsFor(doc: CycleRunDoc, externalId: string): CycleResult[] {
  return doc.results.filter((r) => r.externalId === externalId);
}

function resultFor(doc: CycleRunDoc, externalId: string, action: CycleResult["action"]): CycleResult {
  const found = resultsFor(doc, externalId).find((r) => r.action === action);
  if (!found) throw new Error(`no ${action} result for ${externalId}: ${JSON.stringify(doc.results)}`);
  return found;
}

const same = (a: string | null | undefined, b: string) => a != null && Date.parse(a) === Date.parse(b);

type LooseCall = { op: string; ref?: { collection: string; entryId: string }; at?: string; input?: { entryId?: string } };

/** The writes sent for one entry, in order (reads left out). */
function opsFor(publisher: FakePublisher, entryId: string): string[] {
  return (publisher.calls as unknown as LooseCall[])
    .filter((c) => c.op !== "readEntry")
    .filter((c) => c.ref?.entryId === entryId || c.input?.entryId === entryId)
    .map((c) => c.op);
}

function scheduleCalls(publisher: FakePublisher, entryId: string): LooseCall[] {
  return (publisher.calls as unknown as LooseCall[]).filter((c) => c.op === "schedule" && c.ref?.entryId === entryId);
}

function entryIdOf(publisher: FakePublisher, collection: "events" | "news", title?: string): string {
  const found = publisher
    .entries(collection)
    .find((e) => title === undefined || (e.data as Obj).title === title);
  if (!found) throw new Error(`no ${collection} entry`);
  return found.entryId;
}

// ---- scenarios ----------------------------------------------------------------------------------

/** Brief, the mixed batch (event item-1, news item-2), a check run and a draft run: both staged. */
async function stagedMixed(t: TestApp): Promise<{ eventEntry: string; newsEntry: string }> {
  await registerBrief(t.app);
  await ingest(t.app, mixed());
  await runCheck(t.app);
  await stageAll(t.app);
  expect((await getDetail(t.app, "item-1")).item.stage).toBe("staged");
  expect((await getDetail(t.app, "item-2")).item.stage).toBe("staged");
  return { eventEntry: entryIdOf(t.publisher, "events"), newsEntry: entryIdOf(t.publisher, "news") };
}

/** The mixed batch staged and one cycle run at START: news scheduled at noon, event published. */
async function cycledMixed(t: TestApp): Promise<{ eventEntry: string; newsEntry: string; run: CycleRunDoc }> {
  const ids = await stagedMixed(t);
  const run = await cycle(t.app);
  return { ...ids, run };
}

/** The mixed batch plus a second news story, all staged (item-3 is the second story). */
async function stagedWithSecondNews(t: TestApp): Promise<void> {
  await registerBrief(t.app);
  await ingest(t.app, batchOf(...mixed().items, secondNews()));
  await runCheck(t.app);
  await stageAll(t.app);
  expect((await getDetail(t.app, "item-3")).item.stage).toBe("staged");
}

// ---- assigning ----------------------------------------------------------------------------------

describe("assigning staged news to the next free slot (C8 to C13)", () => {
  it("assigns the news to 12:00 local, the next slot after 10:00 local", async () => {
    const t = await openTestApp();
    const { run } = await cycledMixed(t);
    const assigned = resultFor(run, NEWS_ID, "assigned");
    expect(assigned.itemId).toBe("item-2");
    expect(same(assigned.slot, S_NOON)).toBe(true);
    expect(run.assigned).toBeGreaterThanOrEqual(1);
    expect(run.failed).toBe(0);
  });

  it("moves the item to scheduled, with the slot on its publication and a history entry", async () => {
    const t = await openTestApp();
    await cycledMixed(t);
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("scheduled");
    expect(same(detail.publication?.slot, S_NOON)).toBe(true);
    expect(detail.publication?.publishedAt).toBeNull();
    expect(detail.publication?.late).toBe(false);
    const entry = newest(detail);
    expect(entry.stage).toBe("scheduled");
    expect(entry.actor).toBe(SCHEDULER);
    expect(entry.reason).toContain("2030-05-02T11:00");
  });

  it("mirrors the slot as the schedule of the news entry", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    const entry = t.publisher.entry(newsEntry);
    expect(entry?.status).toBe("scheduled");
    expect(same(entry?.scheduledAt, S_NOON)).toBe(true);
    const calls = scheduleCalls(t.publisher, newsEntry);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.ref).toEqual({ collection: "news", entryId: newsEntry });
    expect(same(calls[0]?.at, S_NOON)).toBe(true);
  });

  it("gives the second story the next slot when a slot holds one item", async () => {
    const t = await openTestApp();
    await stagedWithSecondNews(t);
    const run = await cycle(t.app);
    expect(same(resultFor(run, NEWS_ID, "assigned").slot, S_NOON)).toBe(true);
    expect(same(resultFor(run, SECOND_NEWS_ID, "assigned").slot, S_FIVE)).toBe(true);
  });

  it("puts both stories in the same slot when a slot holds two", async () => {
    const t = await openTestApp({ slots: slotsWith({ capacity: 2 }) });
    await stagedWithSecondNews(t);
    const run = await cycle(t.app);
    expect(same(resultFor(run, NEWS_ID, "assigned").slot, S_NOON)).toBe(true);
    expect(same(resultFor(run, SECOND_NEWS_ID, "assigned").slot, S_NOON)).toBe(true);
  });

  it("assigns the item staged first to the earlier slot, whatever its id", async () => {
    const t = await openTestApp();
    await registerBrief(t.app);
    await ingest(t.app, batchOf(...mixed().items, secondNews()));
    await runCheck(t.app);
    // The ferry story's first draft fails, so the second story (item-3) is staged before it (item-2).
    let failedOnce = false;
    t.publisher.beforeCall = (call: FakeCall) => {
      const input = (call as unknown as { input?: { data?: Obj } }).input;
      if (!failedOnce && call.op === "createDraft" && input?.data?.title === FERRY_TITLE) {
        failedOnce = true;
        throw new Error("EmDash answered 500");
      }
    };
    await stageAll(t.app);
    t.publisher.beforeCall = undefined;
    t.clock.set("2030-05-02T09:10:00.000Z");
    await stageAll(t.app);
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("staged");

    const run = await cycle(t.app);
    expect(same(resultFor(run, SECOND_NEWS_ID, "assigned").slot, S_NOON)).toBe(true);
    expect(same(resultFor(run, NEWS_ID, "assigned").slot, S_FIVE)).toBe(true);
  });

  it("does not assign a scheduled item again on the next run", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.clock.set("2030-05-02T09:30:00.000Z");
    const second = await cycle(t.app);
    expect(resultsFor(second, NEWS_ID)).toEqual([]);
    expect(scheduleCalls(t.publisher, newsEntry)).toHaveLength(1);
    expect(same((await getDetail(t.app, "item-2")).publication?.slot, S_NOON)).toBe(true);
  });
});

describe("in America/New_York", () => {
  it("assigns the news to 08:00 local, 12:00 UTC", async () => {
    const t = await openTestApp({ timeZone: "America/New_York" });
    const { run } = await cycledMixed(t);
    expect(same(resultFor(run, NEWS_ID, "assigned").slot, "2030-05-02T12:00:00Z")).toBe(true);
  });

  it("answers the calendar in that zone with local times", async () => {
    const t = await openTestApp({ timeZone: "America/New_York" });
    await cycledMixed(t);
    const res = await getCalendar(t.app, "?from=2030-05-02T04:00:00Z&to=2030-05-03T04:00:00Z");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as CalendarDoc;
    expect(doc.timeZone).toBe("America/New_York");
    const slot = doc.slots.find((s) => same(s.at, "2030-05-02T12:00:00Z"));
    expect(slot?.local).toBe("2030-05-02T08:00-04:00");
    expect(slot?.items.map((i) => i.externalId)).toEqual([NEWS_ID]);
  });
});

// ---- events -------------------------------------------------------------------------------------

describe("staged events are due at once (C14, C15)", () => {
  it("publishes the event in the run that finds it staged, with no schedule call", async () => {
    const t = await openTestApp();
    const { eventEntry, run } = await cycledMixed(t);
    expect(resultFor(run, EVENT_ID, "published").itemId).toBe("item-1");
    expect(t.publisher.entry(eventEntry)?.status).toBe("published");
    expect(scheduleCalls(t.publisher, eventEntry)).toEqual([]);
    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("published");
    expect(detail.publication?.publishedAt).not.toBeNull();
    expect(detail.publication?.late).toBe(false);
  });

  it("marks an event staged after its deadline as late, and still publishes it", async () => {
    // Ten days before a 10 May start is 30 April; the event is staged on 2 May.
    const t = await openTestApp({ slots: slotsWith({ latestDaysBeforeStart: 10 }) });
    const { eventEntry, run } = await cycledMixed(t);
    expect(resultsFor(run, EVENT_ID).some((r) => r.late === true)).toBe(true);
    expect(t.publisher.entry(eventEntry)?.status).toBe("published");
    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("published");
    expect(detail.publication?.late).toBe(true);
    expect(detail.history.some((h) => h.reason.includes("past the deadline"))).toBe(true);
  });

  it("does not mark an event staged before its deadline as late", async () => {
    const t = await openTestApp({ slots: slotsWith({ latestDaysBeforeStart: 3 }) });
    await cycledMixed(t);
    expect((await getDetail(t.app, "item-1")).publication?.late).toBe(false);
  });
});

// ---- publishing ---------------------------------------------------------------------------------

describe("publishing at the slot time (C17 to C25)", () => {
  it("does not publish at 11:59 local and publishes at 12:00 local", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);

    t.clock.set("2030-05-02T10:59:00.000Z");
    const early = await cycle(t.app);
    expect(resultsFor(early, NEWS_ID)).toEqual([]);
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("scheduled");
    expect(opsFor(t.publisher, newsEntry)).not.toContain("publish");

    t.clock.set(S_NOON);
    const due = await cycle(t.app);
    expect(resultFor(due, NEWS_ID, "published").itemId).toBe("item-2");
    expect(due.published).toBe(1);
    expect(t.publisher.entry(newsEntry)?.status).toBe("published");
  });

  it("records the publication under the actor that started the run", async () => {
    const t = await openTestApp();
    await cycledMixed(t);
    t.clock.set(S_NOON);
    await cycle(t.app, "operator-7");
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("published");
    const entry = newest(detail);
    expect(entry.stage).toBe("published");
    expect(entry.actor).toBe("operator-7");
    expect(detail.publication?.publishedAt).not.toBeNull();
  });

  it("sends no content when it publishes", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    const before = t.publisher.entry(newsEntry)?.data;
    t.clock.set(S_NOON);
    await cycle(t.app);
    expect(opsFor(t.publisher, newsEntry)).toEqual(["schedule", "publish"]);
    expect(t.publisher.entry(newsEntry)?.data).toEqual(before);
  });

  it("publishes an entry an editor changed, keeping the editor's change", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    const entry = t.publisher.entry(newsEntry);
    if (!entry) throw new Error("no entry");
    t.publisher.editAsEditor(newsEntry, { ...entry.data, title: "Editor's title" });
    t.clock.set(S_NOON);
    const run = await cycle(t.app);
    expect(resultFor(run, NEWS_ID, "published").itemId).toBe("item-2");
    expect(t.publisher.entry(newsEntry)?.status).toBe("published");
    expect(t.publisher.entry(newsEntry)?.data.title).toBe("Editor's title");
  });

  it("publishes once: a repeat run sends nothing for a published item", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.clock.set(S_NOON);
    await cycle(t.app);
    t.clock.set("2030-05-02T11:05:00.000Z");
    const again = await cycle(t.app);
    expect(resultsFor(again, NEWS_ID)).toEqual([]);
    expect(opsFor(t.publisher, newsEntry).filter((op) => op === "publish")).toHaveLength(1);
  });

  it("catches up: one run after a long gap publishes every item whose slot has passed", async () => {
    const t = await openTestApp();
    await stagedWithSecondNews(t);
    await cycle(t.app);
    t.clock.set("2030-05-02T20:00:00.000Z");
    const run = await cycle(t.app);
    expect(run.published).toBe(2);
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("published");
    expect((await getDetail(t.app, "item-3")).item.stage).toBe("published");
  });

  it("reports one failure among several and publishes the rest; the next run retries", async () => {
    const t = await openTestApp({ slots: slotsWith({ capacity: 2 }) });
    await stagedWithSecondNews(t);
    await cycle(t.app);
    const ferryEntry = entryIdOf(t.publisher, "news", FERRY_TITLE);
    t.publisher.beforeCall = (call: FakeCall) => {
      const loose = call as unknown as LooseCall;
      if (loose.op === "publish" && loose.ref?.entryId === ferryEntry) throw new Error("EmDash answered 500 to publish");
    };
    t.clock.set(S_NOON);
    const run = await cycle(t.app);
    expect(run.failed).toBe(1);
    expect(run.published).toBe(1);
    expect(resultFor(run, NEWS_ID, "failed").error).toContain("EmDash answered 500 to publish");
    expect(resultFor(run, SECOND_NEWS_ID, "published").itemId).toBe("item-3");
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("scheduled");

    t.publisher.beforeCall = undefined;
    t.clock.set("2030-05-02T11:01:00.000Z");
    const retry = await cycle(t.app);
    expect(resultFor(retry, NEWS_ID, "published").itemId).toBe("item-2");
    expect(t.publisher.entry(ferryEntry)?.status).toBe("published");
  });

  it("records an entry an editor already published without publishing it again", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.publisher.publishAsEditor(newsEntry);
    t.clock.set(S_NOON);
    const run = await cycle(t.app);
    expect(resultFor(run, NEWS_ID, "published").itemId).toBe("item-2");
    expect(opsFor(t.publisher, newsEntry)).not.toContain("publish");
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("published");
    expect(newest(detail).reason).toContain("already published");
  });

  it("withdraws an item whose entry is gone from EmDash", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.publisher.deleteAsEditor(newsEntry);
    t.clock.set(S_NOON);
    const run = await cycle(t.app);
    expect(resultFor(run, NEWS_ID, "withdrawn").itemId).toBe("item-2");
    expect(run.withdrawn).toBe(1);
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("withdrawn");
    expect(newest(detail).reason).toContain(newsEntry);
    expect(newest(detail).reason).toContain("was not found in EmDash");
  });

  it("answers 503 for the cycle, publish now and move to slot without a publisher", async () => {
    const t = await openTestApp({ noPublisher: true });
    expect((await postCycle(t.app)).status).toBe(503);
    expect((await publishNow(t.app, "item-1")).status).toBe(503);
    expect((await moveSlot(t.app, "item-1", { at: S_NEXT_MORNING })).status).toBe(503);
  });

  it("publishes an item once when two cycle requests arrive together", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.clock.set(S_NOON);
    const [a, b] = await Promise.all([postCycle(t.app), postCycle(t.app)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const first = (await a.json()) as CycleRunDoc;
    const second = (await b.json()) as CycleRunDoc;
    expect(first.published + second.published).toBe(1);
    expect(opsFor(t.publisher, newsEntry).filter((op) => op === "publish")).toHaveLength(1);
  });
});

// ---- the race -----------------------------------------------------------------------------------

describe("a resend while the entry is being published (C26)", () => {
  it("undoes the publication and leaves the item at received", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.clock.set(S_NOON);
    let resent: Promise<unknown> | undefined;
    t.publisher.beforeCall = async (call: FakeCall) => {
      if ((call.op as string) !== "publish" || resent) return;
      t.clock.set("2030-05-02T11:00:05.000Z");
      resent = Promise.resolve(
        t.app.request("/api/batches", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(batchOf(newsItem({ summary: "Changed by the scout during publishing." }))),
        }),
      );
      // Wait until the store holds the resend; the ingest answer itself may wait for the cycle.
      for (let n = 0; n < 200; n++) {
        if ((await getDetail(t.app, "item-2")).item.stage === "received") return;
      }
      throw new Error("the resend never reached the store");
    };
    const run = await cycle(t.app);
    t.publisher.beforeCall = undefined;
    const answer = (await resent) as Response;
    expect(answer.status).toBe(200);

    expect(resultFor(run, NEWS_ID, "failed").itemId).toBe("item-2");
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("received");
    expect(t.publisher.entry(newsEntry)?.status).not.toBe("published");
    const ops = opsFor(t.publisher, newsEntry);
    expect(ops.indexOf("unpublish")).toBeGreaterThan(ops.indexOf("publish"));
    expect(ops.indexOf("publish")).toBeGreaterThanOrEqual(0);
  });
});

// ---- never published ----------------------------------------------------------------------------

describe("rejected, withdrawn and unpublished items are never published (C27 to C31)", () => {
  it("refuses publish now for items at received, checked, rejected and published, naming the stage", async () => {
    const t = await openTestApp();
    await registerBrief(t.app);
    await ingest(t.app, mixed());
    expect((await publishNow(t.app, "item-2")).status).toBe(409);
    await runCheck(t.app);
    const checked = await publishNow(t.app, "item-2");
    expect(checked.status).toBe(409);
    expect(JSON.stringify(await checked.json())).toContain("checked");

    await stageAll(t.app);
    await cycle(t.app);
    const published = await publishNow(t.app, "item-1");
    expect(published.status).toBe(409);
    expect(JSON.stringify(await published.json())).toContain("published");
  });

  it("refuses publish now and move to slot for a rejected item", async () => {
    const t = await openTestApp();
    await registerBrief(t.app);
    const bad = newsItem();
    t.answers[((bad.sources as Obj[])[0] as Obj).url as string] = { status: 404 };
    await ingest(t.app, batchOf(bad));
    await runCheck(t.app);
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("rejected");
    expect((await publishNow(t.app, "item-1")).status).toBe(409);
    expect((await moveSlot(t.app, "item-1", { at: S_NEXT_MORNING })).status).toBe(409);
  });

  it("never publishes a scheduled item that a resend got rejected, and its entry is not scheduled", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.clock.set("2030-05-02T10:00:00.000Z");
    const changed = newsItem({ summary: "A changed summary that the checks now refuse." });
    t.answers[((changed.sources as Obj[])[0] as Obj).url as string] = { status: 404 };
    await ingest(t.app, batchOf(changed));
    await runCheck(t.app);
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("rejected");

    t.clock.set("2030-05-02T11:30:00.000Z");
    const run = await cycle(t.app);
    expect(resultsFor(run, NEWS_ID).filter((r) => r.action === "published")).toEqual([]);
    expect(opsFor(t.publisher, newsEntry)).not.toContain("publish");
    expect(t.publisher.entry(newsEntry)?.status).toBe("draft");
    expect(t.publisher.entry(newsEntry)?.scheduledAt).toBeNull();
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("rejected");
  });

  it("keeps an entry an editor unpublished unpublished after a resend", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.clock.set(S_NOON);
    await cycle(t.app);
    expect(t.publisher.entry(newsEntry)?.status).toBe("published");
    t.publisher.unpublishAsEditor(newsEntry);

    t.clock.set("2030-05-02T12:00:00.000Z");
    const changed = newsItem({ summary: "A corrected summary from the scout." });
    await ingest(t.app, batchOf(changed));
    await runCheck(t.app);
    const dataBefore = t.publisher.entry(newsEntry)?.data;
    const drafts = await stageAll(t.app);
    // The draft-run guard: the entry was published once, so no draft is written.
    expect(drafts.results.find((r) => r.externalId === NEWS_ID)?.outcome).toBe("skipped");
    expect(drafts.skipped).toBe(1);
    expect(opsFor(t.publisher, newsEntry)).not.toContain("updateDraft");
    expect(t.publisher.entry(newsEntry)?.data).toEqual(dataBefore);
    const staged = await getDetail(t.app, "item-2");
    expect(staged.item.stage).toBe("staged");
    expect(newest(staged).reason).toContain("the published entry was not updated");

    const assign = await cycle(t.app);
    expect(same(resultFor(assign, NEWS_ID, "assigned").slot, S_FIVE)).toBe(true);
    expect(scheduleCalls(t.publisher, newsEntry)).toHaveLength(1); // only the first mirror

    t.clock.set(S_FIVE);
    const run = await cycle(t.app);
    expect(resultFor(run, NEWS_ID, "withdrawn").itemId).toBe("item-2");
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("withdrawn");
    expect(newest(detail).reason).toContain("An editor unpublished");
    expect(t.publisher.entry(newsEntry)?.status).toBe("draft");
    expect(opsFor(t.publisher, newsEntry).filter((op) => op === "publish")).toHaveLength(1);
  });
});

// ---- clearing the mirror ------------------------------------------------------------------------

describe("the mirror is cleared when a resend takes the item out of scheduled (M2, M3)", () => {
  it("clears the entry's schedule in the ingest request itself", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    expect(t.publisher.entry(newsEntry)?.status).toBe("scheduled");
    await ingest(t.app, batchOf(newsItem({ summary: "Changed by the scout." })));
    expect(t.publisher.entry(newsEntry)?.status).toBe("draft");
    expect(t.publisher.entry(newsEntry)?.scheduledAt).toBeNull();
  });

  it("still answers the ingest when the clear fails, and the next cycle run clears it", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.publisher.beforeCall = (call: FakeCall) => {
      if ((call.op as string) === "clearSchedule") throw new Error("EmDash answered 500 to DELETE schedule");
    };
    await ingest(t.app, batchOf(newsItem({ summary: "Changed by the scout." })));
    expect(t.publisher.entry(newsEntry)?.status).toBe("scheduled");

    t.publisher.beforeCall = undefined;
    t.clock.set("2030-05-02T09:30:00.000Z");
    await cycle(t.app);
    expect(t.publisher.entry(newsEntry)?.status).toBe("draft");
    expect(t.publisher.entry(newsEntry)?.scheduledAt).toBeNull();
  });
});

// ---- archiving ----------------------------------------------------------------------------------

describe("archiving events after they end (C32 to C36)", () => {
  it("archives a published event once its end has passed, and not a second before", async () => {
    const t = await openTestApp();
    const { eventEntry } = await cycledMixed(t);

    t.clock.set("2030-05-10T21:59:00.000Z");
    const before = await cycle(t.app);
    expect(resultsFor(before, EVENT_ID)).toEqual([]);
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("published");

    t.clock.set("2030-05-10T22:00:00.000Z");
    const run = await cycle(t.app);
    expect(resultFor(run, EVENT_ID, "archived").itemId).toBe("item-1");
    expect(run.archived).toBe(1);
    expect(t.publisher.entry(eventEntry)?.status).not.toBe("published");
    expect(opsFor(t.publisher, eventEntry)).toContain("unpublish");
    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("withdrawn");
    expect(newest(detail).reason).toContain("Archived: ended");
  });

  it("archives an all-day event at local midnight after its last day, not at 23:30", async () => {
    const t = await openTestApp();
    await registerBrief(t.app);
    await ingest(t.app, batchOf(fairEvent()));
    await runCheck(t.app);
    await stageAll(t.app);
    await cycle(t.app);
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("published");

    t.clock.set("2030-05-19T22:30:00.000Z"); // 23:30 BST on the last day
    expect(resultsFor(await cycle(t.app), FAIR_ID)).toEqual([]);

    t.clock.set("2030-05-19T23:00:00.000Z"); // 00:00 BST the next day
    const run = await cycle(t.app);
    expect(resultFor(run, FAIR_ID, "archived").itemId).toBe("item-1");
    const detail = await getDetail(t.app, "item-1");
    expect(detail.item.stage).toBe("withdrawn");
    expect(newest(detail).reason).toContain("Archived: last day 2030-05-19 is over");
  });

  it("archives a staged event that ended without publishing it", async () => {
    const t = await openTestApp();
    const { eventEntry } = await stagedMixed(t);
    t.clock.set("2030-05-11T09:00:00.000Z");
    const run = await cycle(t.app);
    expect(resultFor(run, EVENT_ID, "archived").itemId).toBe("item-1");
    expect(opsFor(t.publisher, eventEntry)).not.toContain("publish");
    expect(t.publisher.entry(eventEntry)?.status).toBe("draft");
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("withdrawn");
  });

  it("archives a scheduled event, clearing its mirror; a failing clear leaves it for the next run", async () => {
    const t = await openTestApp();
    const { eventEntry } = await stagedMixed(t);
    const moved = await moveSlot(t.app, "item-1", { at: "2030-05-09T10:00:00Z" });
    expect(moved.status).toBe(200);
    expect(t.publisher.entry(eventEntry)?.status).toBe("scheduled");

    // The content server was down from before the slot until after the event ended.
    t.clock.set("2030-05-11T09:00:00.000Z");
    t.publisher.beforeCall = (call: FakeCall) => {
      if ((call.op as string) === "clearSchedule") throw new Error("EmDash answered 500 to DELETE schedule");
    };
    const failed = await cycle(t.app);
    expect(resultFor(failed, EVENT_ID, "failed").itemId).toBe("item-1");
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("scheduled");
    expect(opsFor(t.publisher, eventEntry)).not.toContain("publish");

    t.publisher.beforeCall = undefined;
    t.clock.set("2030-05-11T09:01:00.000Z");
    const run = await cycle(t.app);
    expect(resultFor(run, EVENT_ID, "archived").itemId).toBe("item-1");
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("withdrawn");
    expect(t.publisher.entry(eventEntry)?.status).toBe("draft");
    expect(t.publisher.entry(eventEntry)?.scheduledAt).toBeNull();
    expect(opsFor(t.publisher, eventEntry)).not.toContain("publish");
  });

  it("leaves a published event in place when unpublishing fails, and archives it next time", async () => {
    const t = await openTestApp();
    const { eventEntry } = await cycledMixed(t);
    t.publisher.beforeCall = (call: FakeCall) => {
      if ((call.op as string) === "unpublish") throw new Error("EmDash answered 502 to unpublish");
    };
    t.clock.set("2030-05-11T09:00:00.000Z");
    const failed = await cycle(t.app);
    expect(resultFor(failed, EVENT_ID, "failed").error).toContain("EmDash answered 502 to unpublish");
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("published");
    expect(t.publisher.entry(eventEntry)?.status).toBe("published");

    t.publisher.beforeCall = undefined;
    t.clock.set("2030-05-11T09:01:00.000Z");
    expect(resultFor(await cycle(t.app), EVENT_ID, "archived").itemId).toBe("item-1");
  });

  it("never archives news", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    t.clock.set(S_NOON);
    await cycle(t.app);
    t.clock.set("2030-05-25T09:00:00.000Z");
    const run = await cycle(t.app);
    expect(resultsFor(run, NEWS_ID)).toEqual([]);
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("published");
    expect(t.publisher.entry(newsEntry)?.status).toBe("published");
  });
});

// ---- publish now --------------------------------------------------------------------------------

describe("publish now (C37)", () => {
  it("publishes a staged item at once and answers its entry", async () => {
    const t = await openTestApp();
    const { newsEntry } = await stagedMixed(t);
    const res = await publishNow(t.app, "item-2");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      itemId: "item-2",
      externalId: NEWS_ID,
      stage: "published",
      collection: "news",
      entryId: newsEntry,
    });
    expect(t.publisher.entry(newsEntry)?.status).toBe("published");
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("published");
    expect(newest(detail).actor).toBe(EDITOR);
    expect(detail.history.some((h) => h.reason.includes("Publish now"))).toBe(true);
  });

  it("publishes a scheduled item before its slot", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    const res = await publishNow(t.app, "item-2");
    expect(res.status).toBe(200);
    expect(t.publisher.entry(newsEntry)?.status).toBe("published");
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("published");
  });

  it("answers 404 for an unknown item", async () => {
    const t = await openTestApp();
    await stagedMixed(t);
    expect((await publishNow(t.app, "item-99")).status).toBe(404);
  });

  it("answers 502 when EmDash fails, leaving a staged item scheduled at now for the next run", async () => {
    const t = await openTestApp();
    const { newsEntry } = await stagedMixed(t);
    t.publisher.beforeCall = (call: FakeCall) => {
      if ((call.op as string) === "publish") throw new Error("EmDash answered 500 to publish");
    };
    const res = await publishNow(t.app, "item-2");
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).toContain("EmDash answered 500 to publish");
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("scheduled");

    t.publisher.beforeCall = undefined;
    t.clock.set("2030-05-02T09:05:00.000Z");
    const run = await cycle(t.app);
    expect(resultFor(run, NEWS_ID, "published").itemId).toBe("item-2");
    expect(t.publisher.entry(newsEntry)?.status).toBe("published");
  });

  it("answers 409 and withdraws the item when its entry is gone", async () => {
    const t = await openTestApp();
    const { newsEntry } = await stagedMixed(t);
    t.publisher.deleteAsEditor(newsEntry);
    const res = await publishNow(t.app, "item-2");
    expect(res.status).toBe(409);
    expect((await getDetail(t.app, "item-2")).item.stage).toBe("withdrawn");
  });
});

// ---- move to slot -------------------------------------------------------------------------------

describe("move to slot (C38)", () => {
  it("moves scheduled news to another slot and mirrors it", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    const res = await moveSlot(t.app, "item-2", { at: "2030-05-03T07:00:00Z" });
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Obj;
    expect(doc).toMatchObject({ itemId: "item-2", externalId: NEWS_ID, stage: "scheduled", local: "2030-05-03T08:00+01:00" });
    expect(same(doc.slot as string, S_NEXT_MORNING)).toBe(true);
    expect(same(t.publisher.entry(newsEntry)?.scheduledAt, S_NEXT_MORNING)).toBe(true);
    const detail = await getDetail(t.app, "item-2");
    expect(same(detail.publication?.slot, S_NEXT_MORNING)).toBe(true);
    expect(newest(detail).reason).toContain("Moved from slot");
    expect(newest(detail).actor).toBe(EDITOR);
  });

  it("keeps a person's slot: the old slot time passes without publishing", async () => {
    const t = await openTestApp();
    const { newsEntry } = await cycledMixed(t);
    expect((await moveSlot(t.app, "item-2", { at: S_NEXT_MORNING })).status).toBe(200);
    t.clock.set("2030-05-02T11:30:00.000Z");
    const run = await cycle(t.app);
    expect(resultsFor(run, NEWS_ID)).toEqual([]);
    expect(opsFor(t.publisher, newsEntry)).not.toContain("publish");
    expect(same((await getDetail(t.app, "item-2")).publication?.slot, S_NEXT_MORNING)).toBe(true);

    t.clock.set(S_NEXT_MORNING);
    expect(resultFor(await cycle(t.app), NEWS_ID, "published").itemId).toBe("item-2");
  });

  it("schedules a staged item, with an offset time accepted", async () => {
    const t = await openTestApp();
    await stagedMixed(t);
    const res = await moveSlot(t.app, "item-2", { at: "2030-05-02T17:00:00+01:00" });
    expect(res.status).toBe(200);
    const detail = await getDetail(t.app, "item-2");
    expect(detail.item.stage).toBe("scheduled");
    expect(same(detail.publication?.slot, S_FIVE)).toBe(true);
    expect(newest(detail).reason).toContain("Moved to slot");
  });

  it.each([
    ["a time that is not a news slot", { at: "2030-05-03T07:30:00Z" }],
    ["a slot in the past", { at: "2030-05-02T07:00:00Z" }],
    ["no time", {}],
    ["a time that is not ISO 8601", { at: "tomorrow at eight" }],
    ["a time without seconds", { at: "2030-05-03T07:00Z" }],
    ["a time without a zone", { at: "2030-05-03T07:00:00" }],
    ["a body that is not JSON", "{not json"],
  ])("answers 400 for %s", async (_name, body) => {
    const t = await openTestApp();
    await cycledMixed(t);
    expect((await moveSlot(t.app, "item-2", body)).status).toBe(400);
  });

  it("answers 409 for a slot that is full", async () => {
    const t = await openTestApp();
    await stagedWithSecondNews(t);
    await cycle(t.app);
    const res = await moveSlot(t.app, "item-3", { at: S_NOON });
    expect(res.status).toBe(409);
    expect(same((await getDetail(t.app, "item-3")).publication?.slot, S_FIVE)).toBe(true);
  });

  it("answers 404 for an unknown item and 409 for a checked one", async () => {
    const t = await openTestApp();
    await registerBrief(t.app);
    await ingest(t.app, mixed());
    await runCheck(t.app);
    expect((await moveSlot(t.app, "item-99", { at: S_NEXT_MORNING })).status).toBe(404);
    expect((await moveSlot(t.app, "item-2", { at: S_NEXT_MORNING })).status).toBe(409);
  });

  it("moves a staged event to any future time before its start, and publishes it then", async () => {
    const t = await openTestApp();
    const { eventEntry } = await stagedMixed(t);
    const res = await moveSlot(t.app, "item-1", { at: "2030-05-05T10:00:00Z" });
    expect(res.status).toBe(200);
    expect(same(t.publisher.entry(eventEntry)?.scheduledAt, "2030-05-05T10:00:00Z")).toBe(true);

    t.clock.set("2030-05-02T09:30:00.000Z");
    const early = await cycle(t.app);
    expect(resultsFor(early, EVENT_ID).filter((r) => r.action === "published")).toEqual([]);
    expect((await getDetail(t.app, "item-1")).item.stage).toBe("scheduled");

    t.clock.set("2030-05-05T10:00:00.000Z");
    expect(resultFor(await cycle(t.app), EVENT_ID, "published").itemId).toBe("item-1");
  });

  it.each([
    ["at its start", "2030-05-10T17:00:00Z"],
    ["after its start", "2030-05-11T09:00:00Z"],
    ["in the past", "2030-05-02T08:00:00Z"],
  ])("answers 400 for an event moved %s", async (_name, at) => {
    const t = await openTestApp();
    await stagedMixed(t);
    expect((await moveSlot(t.app, "item-1", { at })).status).toBe(400);
  });
});

// ---- the calendar -------------------------------------------------------------------------------

describe("the calendar (C39)", () => {
  it("lists the empty news slots of the range and the staged items as unscheduled", async () => {
    const t = await openTestApp();
    await stagedMixed(t);
    const res = await getCalendar(t.app, "?from=2030-05-02T00:00:00Z&to=2030-05-03T00:00:00Z");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as CalendarDoc;
    expect(doc.timeZone).toBe(LONDON);
    expect(doc.slots.map((s) => [Date.parse(s.at), s.local, s.kind, s.capacity, s.items.length])).toEqual([
      [Date.parse("2030-05-02T07:00:00Z"), "2030-05-02T08:00+01:00", "news", 1, 0],
      [Date.parse(S_NOON), "2030-05-02T12:00+01:00", "news", 1, 0],
      [Date.parse(S_FIVE), "2030-05-02T17:00+01:00", "news", 1, 0],
    ]);
    expect(doc.unscheduled.map((i) => i.externalId).sort()).toEqual([NEWS_ID, EVENT_ID].sort());
    expect(doc.unscheduled.every((i) => i.stage === "staged")).toBe(true);
  });

  it("lists scheduled and published items in their slots, an event's slot with no capacity", async () => {
    const t = await openTestApp();
    await cycledMixed(t);
    const res = await getCalendar(t.app, "?from=2030-05-02T00:00:00Z&to=2030-05-03T00:00:00Z");
    const doc = (await res.json()) as CalendarDoc;
    const noon = doc.slots.find((s) => same(s.at, S_NOON));
    expect(noon?.items).toEqual([
      { itemId: "item-2", externalId: NEWS_ID, title: FERRY_TITLE, stage: "scheduled", late: false },
    ]);
    const eventSlot = doc.slots.find((s) => s.kind === "event");
    expect(eventSlot?.capacity).toBeNull();
    expect(eventSlot?.items.map((i) => [i.externalId, i.stage])).toEqual([[EVENT_ID, "published"]]);
    expect(doc.unscheduled).toEqual([]);
    const times = doc.slots.map((s) => Date.parse(s.at));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("defaults to seven days from now", async () => {
    const t = await openTestApp();
    const res = await getCalendar(t.app);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as CalendarDoc;
    const from = Date.parse(doc.from);
    expect(Math.abs(from - Date.parse(START))).toBeLessThan(60_000);
    expect(Date.parse(doc.to) - from).toBe(7 * 24 * 3600 * 1000);
    expect(doc.slots.filter((s) => s.kind === "news")).toHaveLength(21);
  });

  it("works without a publisher", async () => {
    const t = await openTestApp({ noPublisher: true });
    expect((await getCalendar(t.app, "?from=2030-05-02T00:00:00Z&to=2030-05-03T00:00:00Z")).status).toBe(200);
  });

  it.each([
    ["to before from", "?from=2030-05-03T00:00:00Z&to=2030-05-02T00:00:00Z"],
    ["to equal to from", "?from=2030-05-02T00:00:00Z&to=2030-05-02T00:00:00Z"],
    ["a range over 31 days", "?from=2030-05-01T00:00:00Z&to=2030-06-02T00:00:00Z"],
    ["a from that is not a time", "?from=yesterday"],
    ["a to without a zone", "?from=2030-05-02T00:00:00Z&to=2030-05-03T00:00:00"],
  ])("answers 400 for %s", async (_name, query) => {
    const t = await openTestApp();
    expect((await getCalendar(t.app, query)).status).toBe(400);
  });
});

describe("the status counts (C39)", () => {
  it("counts scheduled and published items", async () => {
    const t = await openTestApp();
    await cycledMixed(t);
    const res = await t.app.request("/api/status");
    const doc = (await res.json()) as { stages: Record<string, number> };
    expect(doc.stages.scheduled).toBe(1);
    expect(doc.stages.published).toBe(1);
  });
});
