// @vitest-environment node
// Check runs, briefs, failures and resends through the app's HTTP interface, run in process over an
// in-memory DuckDB store with a fixed May 2030 clock and a fake URL checker. C30 and the withdrawn
// resend use store.moveItem directly, since no endpoint asks for an arbitrary move.
import { afterEach, describe, expect, it } from "vitest";
import {
  parseResearchBrief,
  type IngestResponse,
  type ResearchBrief,
} from "../../../packages/research-contract/src/index";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp, type AppDeps } from "./app";
import type { UrlAnswer } from "./checks";
import { ContentStore } from "./store";
import type { UrlChecker } from "./url-checker";

type Obj = Record<string, unknown>;
type App = ReturnType<typeof createApp>;

const FIRST_TICK = "2030-05-02T09:00:00.000Z";
const ACTOR = "x-content-actor";
const BRIEF_ID = demoBrief().briefId;

type Failure = { check: string; message: string; path?: string };
type CheckResult = { itemId: string; externalId: string; stage: string; failures: Failure[] };
type CheckRunDoc = { results: CheckResult[]; checked: number; rejected: number };
type HistoryEntry = { at: string; actor: string; stage: string; reason: string };
type ItemDetail = {
  item: { id: string; externalId: string; stage: string; updatedAt: string; research: Obj; failures: Failure[] };
  history: HistoryEntry[];
};
type Rejection = { id: string; externalId: string; title: string; rejectedAt: string; failures: Failure[] };
type StatusBody = { stages: Record<string, number>; total: number; rejections: Rejection[] };
type Source = { url: string; title: string; publisher: string; retrievedAt: string; excerpt: string };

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

/** Answers from the record, `{ status: 200 }` for any URL it does not list; records every URL asked. */
function fakeChecker(answers: Record<string, UrlAnswer> = {}): { checkUrl: UrlChecker; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    checkUrl: async (url: string) => {
      asked.push(url);
      return answers[url] ?? { status: 200 };
    },
  };
}

const opened: ContentStore[] = [];

afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

interface TestApp {
  app: App;
  store: ContentStore;
  asked: string[];
  clock: Clock;
}

async function openTestApp(
  options: { answers?: Record<string, UrlAnswer>; checkUrl?: UrlChecker; withoutChecker?: boolean } = {},
): Promise<TestApp> {
  const store = await ContentStore.open(":memory:");
  opened.push(store);
  const fake = fakeChecker(options.answers);
  const clock = mayClock();
  const deps: AppDeps = { now: clock.now, newId: sequentialIds() };
  if (!options.withoutChecker) deps.checkUrl = options.checkUrl ?? fake.checkUrl;
  const app = createApp(store, deps);
  return { app, store, asked: fake.asked, clock };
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

function eventItem(changes: Obj = {}, eventChanges: Obj = {}): Obj {
  const base = fixtureItem("event");
  const event = { ...(base.event as Obj), ...eventChanges };
  for (const [key, value] of Object.entries(eventChanges)) if (value === undefined) delete event[key];
  return { ...base, ...changes, event };
}

function newsItem(changes: Obj = {}): Obj {
  return { ...fixtureItem("news"), ...changes };
}

function sourcesOf(item: Obj): Source[] {
  return structuredClone(item.sources) as Source[];
}

function source(url: string): Source {
  return {
    url,
    title: "A page",
    publisher: "Quayside Courier",
    retrievedAt: "2030-05-01T10:00:00Z",
    excerpt: "Something happened.",
  };
}

/** A news item whose first source is `firstUrl`, so its dedupe key is its own. */
function newsWithSources(externalId: string, urls: string[]): Obj {
  return newsItem({ externalId, sources: urls.map(source) });
}

const EVENT_ID = "news-example-lantern-evening-2030";
const NEWS_ID = "news-example-ferry-timetable-2030";
const EVENT_SECOND_URL = (fixtureItem("event").sources as Source[])[1]?.url as string;
const NEWS_FIRST_URL = (fixtureItem("news").sources as Source[])[0]?.url as string;

function batchOf(...items: unknown[]) {
  return { schemaVersion: 1, briefId: BRIEF_ID, items };
}

// ---- requests -----------------------------------------------------------------------------------

async function ingest(app: App, batch: unknown): Promise<IngestResponse> {
  const res = await app.request("/api/batches", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(batch),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as IngestResponse;
}

function postBrief(app: App, brief: unknown): Promise<Response> {
  return Promise.resolve(
    app.request("/api/briefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof brief === "string" ? brief : JSON.stringify(brief),
    }),
  );
}

async function registerBrief(app: App, brief: ResearchBrief = demoBrief()): Promise<void> {
  const res = await postBrief(app, brief);
  expect(res.status).toBe(200);
}

async function runCheck(app: App, actor?: string): Promise<CheckRunDoc> {
  const headers: Record<string, string> = {};
  if (actor !== undefined) headers[ACTOR] = actor;
  const res = await app.request("/api/checks", { method: "POST", headers });
  expect(res.status).toBe(200);
  return (await res.json()) as CheckRunDoc;
}

async function getDetail(app: App, id: string): Promise<ItemDetail> {
  const res = await app.request(`/api/items/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ItemDetail;
}

async function getStatus(app: App): Promise<StatusBody> {
  const res = await app.request("/api/status");
  expect(res.status).toBe(200);
  return (await res.json()) as StatusBody;
}

function resultFor(doc: CheckRunDoc, externalId: string): CheckResult {
  const found = doc.results.find((r) => r.externalId === externalId);
  if (!found) throw new Error(`no result for ${externalId}`);
  return found;
}

function checksOf(failures: Failure[]): string[] {
  return failures.map((f) => f.check);
}

// ---- briefs -------------------------------------------------------------------------------------

describe("briefs (C31)", () => {
  it("registers the fixture brief", async () => {
    const { app } = await openTestApp();
    const res = await postBrief(app, demoBrief());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ briefId: BRIEF_ID });
  });

  it("refuses a brief the contract refuses and stores nothing", async () => {
    const { app } = await openTestApp();
    const bad = { ...demoBrief(), maxItems: 0 };
    const parsed = parseResearchBrief(bad);
    if (parsed.ok) throw new Error("expected the brief to be invalid");
    const res = await postBrief(app, bad);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: unknown; issues: unknown };
    expect(typeof json.error).toBe("string");
    expect(json.issues).toEqual(parsed.issues);

    await ingest(app, batchOf(eventItem()));
    const run = await runCheck(app);
    const result = resultFor(run, EVENT_ID);
    expect(result.stage).toBe("rejected");
    expect(checksOf(result.failures)).toEqual(["event_window"]);
    expect(result.failures[0]?.message).toContain(BRIEF_ID);
  });

  it("refuses a body that is not JSON", async () => {
    const { app } = await openTestApp();
    const res = await postBrief(app, "not json");
    expect(res.status).toBe(400);
    expect(typeof ((await res.json()) as { error: unknown }).error).toBe("string");
  });

  it("replaces a brief sent again with the same briefId", async () => {
    const { app } = await openTestApp();
    await registerBrief(app);
    const narrower = { ...demoBrief(), window: { from: "2030-05-20T00:00:00+01:00", to: "2030-06-01T00:00:00+01:00" } };
    const res = await postBrief(app, narrower);
    expect(res.status).toBe(200);
    await ingest(app, batchOf(eventItem()));
    const result = resultFor(await runCheck(app), EVENT_ID);
    expect(result.stage).toBe("rejected");
    expect(result.failures).toEqual([
      { check: "event_window", message: expect.any(String), path: "event.startsAt" },
    ]);
  });
});

// ---- store moves --------------------------------------------------------------------------------

describe("store moves (C30)", () => {
  const at = "2030-05-02T10:00:00.000Z";

  it("refuses a move the lifecycle refuses and changes nothing", async () => {
    const { app, store } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const before = await getDetail(app, "item-1");
    const answer = await store.moveItem("item-1", { to: "published", actor: "t", at, reason: "x" });
    expect(answer.ok).toBe(false);
    if (answer.ok) return;
    expect(answer.message).toContain("received");
    expect(answer.message).toContain("published");
    expect(await getDetail(app, "item-1")).toEqual(before);
  });

  it("refuses a move when the item changed since it was read", async () => {
    const { app, store } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const before = await getDetail(app, "item-1");
    const answer = await store.moveItem("item-1", {
      to: "checked",
      actor: "t",
      at,
      reason: "x",
      ifUnchangedSince: "2000-01-01T00:00:00.000Z",
    });
    expect(answer.ok).toBe(false);
    expect(await getDetail(app, "item-1")).toEqual(before);
  });

  it("refuses a move for an unknown id", async () => {
    const { app, store } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const before = await getDetail(app, "item-1");
    const answer = await store.moveItem("nope", { to: "checked", actor: "t", at, reason: "x" });
    expect(answer.ok).toBe(false);
    expect(await getDetail(app, "item-1")).toEqual(before);
  });

  it("makes an allowed move and records it", async () => {
    const { app, store } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const before = await getDetail(app, "item-1");
    const answer = await store.moveItem("item-1", {
      to: "checked",
      actor: "t",
      at,
      reason: "x",
      ifUnchangedSince: before.item.updatedAt,
    });
    expect(answer).toEqual({ ok: true });
    const after = await getDetail(app, "item-1");
    expect(after.item.stage).toBe("checked");
    expect(after.history).toHaveLength(2);
    expect(after.history[1]).toEqual({ at, actor: "t", stage: "checked", reason: "x" });
  });

  it("shows no failures for a received item (C23)", async () => {
    const { app } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    expect((await getDetail(app, "item-1")).item.failures).toEqual([]);
  });
});

// ---- check runs ---------------------------------------------------------------------------------

describe("a check run (C16, C17)", () => {
  it("moves every passing item to checked", async () => {
    const { app } = await openTestApp();
    await registerBrief(app);
    await ingest(app, mixed());
    const run = await runCheck(app);
    expect(run.checked).toBe(2);
    expect(run.rejected).toBe(0);
    expect(run.results).toHaveLength(2);
    expect(resultFor(run, EVENT_ID)).toEqual({ itemId: "item-1", externalId: EVENT_ID, stage: "checked", failures: [] });
    expect(resultFor(run, NEWS_ID)).toEqual({ itemId: "item-2", externalId: NEWS_ID, stage: "checked", failures: [] });
  });

  it("answers no results on an empty store", async () => {
    const { app, asked } = await openTestApp();
    expect(await runCheck(app)).toEqual({ results: [], checked: 0, rejected: 0 });
    expect(asked).toEqual([]);
  });

  it("records the run's actor and time on each item and counts them", async () => {
    const { app, clock } = await openTestApp();
    await registerBrief(app);
    await ingest(app, mixed());
    const before = clock.given.length;
    await runCheck(app, "editor-1");
    const duringRun = clock.given.slice(before);
    expect(duringRun.length).toBeGreaterThan(0);

    const event = await getDetail(app, "item-1");
    const news = await getDetail(app, "item-2");
    expect(event.history).toHaveLength(2);
    expect(event.history[1]).toMatchObject({ stage: "checked", actor: "editor-1" });
    expect(duringRun).toContain(event.history[1]?.at);
    expect(news.history[1]?.at).toBe(event.history[1]?.at);
    expect(event.item.stage).toBe("checked");

    const status = await getStatus(app);
    expect(status.stages.checked).toBe(2);
    expect(status.stages.received).toBe(0);
  });

  it("refuses an actor header that is too long", async () => {
    const { app } = await openTestApp();
    const res = await app.request("/api/checks", { method: "POST", headers: { [ACTOR]: "a".repeat(65) } });
    expect(res.status).toBe(400);
  });
});

describe("rejections (C18, C15)", () => {
  it("rejects an event outside the window, in the past and with a dead source, naming every check", async () => {
    const { app } = await openTestApp({ answers: { [EVENT_SECOND_URL]: { status: 404 } } });
    await registerBrief(app);
    await ingest(app, batchOf(eventItem({}, { startsAt: "2030-04-20T18:00:00+01:00", endsAt: undefined })));
    const run = await runCheck(app);
    expect(run).toMatchObject({ checked: 0, rejected: 1 });
    const result = resultFor(run, EVENT_ID);
    expect(result.stage).toBe("rejected");
    expect(checksOf(result.failures)).toEqual(["event_window", "event_not_past", "sources_reachable"]);
    expect(result.failures[2]).toMatchObject({ path: "sources.1.url" });
    expect(result.failures[2]?.message).toContain(EVENT_SECOND_URL);

    const detail = await getDetail(app, "item-1");
    expect(detail.item.stage).toBe("rejected");
    const entry = detail.history[1];
    expect(entry?.stage).toBe("rejected");
    for (const name of ["event_window", "event_not_past", "sources_reachable"]) expect(entry?.reason).toContain(name);
  });

  it("rejects an item whose title is only spaces", async () => {
    const { app } = await openTestApp();
    await registerBrief(app);
    const sent = await ingest(app, batchOf(eventItem({ title: "   " })));
    expect(sent.results[0]).toMatchObject({ status: "accepted" });
    const result = resultFor(await runCheck(app), EVENT_ID);
    expect(result.stage).toBe("rejected");
    expect(result.failures).toEqual([{ check: "required_fields", message: expect.any(String), path: "title" }]);
  });

  it("lists rejected items by stage", async () => {
    const { app } = await openTestApp({ answers: { [NEWS_FIRST_URL]: { status: 500 } } });
    await registerBrief(app);
    await ingest(app, mixed());
    await runCheck(app);
    const res = await app.request("/api/items?stage=rejected");
    const list = (await res.json()) as { items: { id: string }[] };
    expect(list.items.map((item) => item.id)).toEqual(["item-2"]);
  });
});

describe("a second run (C19)", () => {
  it("changes nothing and asks no URL", async () => {
    const { app, asked } = await openTestApp();
    await registerBrief(app);
    await ingest(app, mixed());
    await runCheck(app);
    const askedBefore = asked.length;
    const before = [await getDetail(app, "item-1"), await getDetail(app, "item-2")];
    expect(await runCheck(app)).toEqual({ results: [], checked: 0, rejected: 0 });
    expect(asked).toHaveLength(askedBefore);
    expect([await getDetail(app, "item-1"), await getDetail(app, "item-2")]).toEqual(before);
  });
});

describe("URL requests (C20)", () => {
  it("asks each distinct URL once per run", async () => {
    const { app, asked } = await openTestApp();
    await ingest(
      app,
      batchOf(
        newsWithSources("news-a", ["https://a.example/one", "https://shared.example/page"]),
        newsWithSources("news-b", ["https://b.example/two", "https://shared.example/page"]),
      ),
    );
    const run = await runCheck(app);
    expect(run.checked).toBe(2);
    expect([...asked].sort()).toEqual(["https://a.example/one", "https://b.example/two", "https://shared.example/page"]);
  });

  it("asks only the URLs of items at received", async () => {
    const { app, asked } = await openTestApp();
    await ingest(app, batchOf(newsWithSources("news-a", ["https://a.example/one"])));
    await runCheck(app);
    await ingest(app, batchOf(newsWithSources("news-c", ["https://c.example/three", "https://c.example/four"])));
    asked.length = 0;
    const run = await runCheck(app);
    expect(run.results.map((r) => r.externalId)).toEqual(["news-c"]);
    expect([...asked].sort()).toEqual(["https://c.example/four", "https://c.example/three"]);
  });
});

describe("a resend during a run (C21)", () => {
  it("drops the run's result and checks the new content next time", async () => {
    let resendOnFirstCall = true;
    let appRef: App | undefined;
    const checkUrl: UrlChecker = async () => {
      if (resendOnFirstCall && appRef) {
        resendOnFirstCall = false;
        await ingest(appRef, batchOf(eventItem({ summary: "Changed while checking." })));
      }
      return { status: 200 };
    };
    const { app } = await openTestApp({ checkUrl });
    appRef = app;
    await registerBrief(app);
    await ingest(app, batchOf(eventItem()));

    const run = await runCheck(app);
    expect(run.results.map((r) => r.externalId)).not.toContain(EVENT_ID);

    const detail = await getDetail(app, "item-1");
    expect(detail.item.stage).toBe("received");
    expect(detail.item.research.summary).toBe("Changed while checking.");
    expect(detail.item.failures).toEqual([]);
    expect(detail.history.map((h) => h.stage)).toEqual(["received", "received"]);

    const next = await runCheck(app);
    expect(resultFor(next, EVENT_ID).stage).toBe("checked");
  });
});

describe("a failing URL checker (C22)", () => {
  it("treats a throw or a rejection as a failed source and finishes the run", async () => {
    const throwing = "https://throws.example/x";
    const rejecting = "https://rejects.example/y";
    const checkUrl = ((url: string) => {
      if (url === throwing) throw new Error("checker blew up");
      if (url === rejecting) return Promise.reject(new Error("checker rejected"));
      return Promise.resolve({ status: 200 });
    }) as UrlChecker;
    const { app } = await openTestApp({ checkUrl });
    await registerBrief(app);
    await ingest(
      app,
      batchOf(eventItem(), newsWithSources("news-throw", [throwing]), newsWithSources("news-reject", [rejecting])),
    );
    const res = await app.request("/api/checks", { method: "POST" });
    expect(res.status).toBe(200);
    const run = (await res.json()) as CheckRunDoc;
    expect(resultFor(run, EVENT_ID).stage).toBe("checked");
    for (const externalId of ["news-throw", "news-reject"]) {
      const result = resultFor(run, externalId);
      expect(result.stage).toBe("rejected");
      expect(result.failures).toEqual([{ check: "sources_reachable", message: expect.any(String), path: "sources.0.url" }]);
    }
    expect(run).toMatchObject({ checked: 1, rejected: 2 });
  });
});

describe("the brief window through the API (C33)", () => {
  it("checks events against the registered brief's window", async () => {
    const { app } = await openTestApp();
    await registerBrief(app);
    await ingest(
      app,
      batchOf(
        eventItem(),
        eventItem({ externalId: "late-event", title: "Another title" }, { startsAt: "2030-06-02T10:00:00+01:00", endsAt: undefined }),
      ),
    );
    const run = await runCheck(app);
    expect(resultFor(run, EVENT_ID).stage).toBe("checked");
    const late = resultFor(run, "late-event");
    expect(late.stage).toBe("rejected");
    expect(late.failures).toEqual([{ check: "event_window", message: expect.any(String), path: "event.startsAt" }]);
  });

  it("rejects an event whose brief is not registered and still checks news", async () => {
    const { app } = await openTestApp();
    await ingest(app, mixed());
    const run = await runCheck(app);
    const event = resultFor(run, EVENT_ID);
    expect(event.stage).toBe("rejected");
    expect(checksOf(event.failures)).toEqual(["event_window"]);
    expect(event.failures[0]?.message).toContain(BRIEF_ID);
    expect(resultFor(run, NEWS_ID).stage).toBe("checked");
  });
});

describe("failures on the item (C23)", () => {
  it("returns a rejected item's failures as the run reported them", async () => {
    const { app } = await openTestApp({ answers: { [EVENT_SECOND_URL]: { status: 404 } } });
    await registerBrief(app);
    await ingest(app, batchOf(eventItem({}, { startsAt: "2030-04-20T18:00:00+01:00", endsAt: undefined })));
    const result = resultFor(await runCheck(app), EVENT_ID);
    const detail = await getDetail(app, "item-1");
    expect(detail.item.failures).toEqual(result.failures);
    for (const failure of detail.item.failures) {
      expect(typeof failure.check).toBe("string");
      expect(typeof failure.message).toBe("string");
    }
    expect(detail.item.failures.map((f) => f.path)).toEqual(["event.startsAt", "event.startsAt", "sources.1.url"]);
  });

  it("returns no failures for a checked item", async () => {
    const { app } = await openTestApp();
    await registerBrief(app);
    await ingest(app, batchOf(eventItem()));
    await runCheck(app);
    expect((await getDetail(app, "item-1")).item.failures).toEqual([]);
  });
});

describe("rejections in the status (C24)", () => {
  it("is empty when nothing is rejected", async () => {
    const { app } = await openTestApp();
    await registerBrief(app);
    await ingest(app, mixed());
    await runCheck(app);
    expect((await getStatus(app)).rejections).toEqual([]);
  });

  it("lists a rejected item with its time and failures", async () => {
    const { app, clock } = await openTestApp({ answers: { [NEWS_FIRST_URL]: { status: 404 } } });
    await registerBrief(app);
    await ingest(app, mixed());
    const before = clock.given.length;
    const run = await runCheck(app);
    const duringRun = clock.given.slice(before);
    const status = await getStatus(app);
    expect(status.rejections).toHaveLength(1);
    const rejection = status.rejections[0] as Rejection;
    expect(rejection).toEqual({
      id: "item-2",
      externalId: NEWS_ID,
      title: "Summer ferry timetable adds evening crossings",
      rejectedAt: expect.any(String),
      failures: resultFor(run, NEWS_ID).failures,
    });
    expect(duringRun).toContain(rejection.rejectedAt);
    expect(checksOf(rejection.failures)).toEqual(["sources_reachable"]);
  });

  it("keeps the ten newest, the later run first", async () => {
    const answers: Record<string, UrlAnswer> = {};
    for (let i = 1; i <= 12; i++) answers[`https://dead.example/${i}`] = { status: 404 };
    const { app } = await openTestApp({ answers });
    const batch = (from: number) =>
      batchOf(...Array.from({ length: 6 }, (_, k) => newsWithSources(`news-${from + k}`, [`https://dead.example/${from + k}`])));
    await ingest(app, batch(1));
    expect((await runCheck(app)).rejected).toBe(6);
    await ingest(app, batch(7));
    expect((await runCheck(app)).rejected).toBe(6);

    const { rejections } = await getStatus(app);
    expect(rejections).toHaveLength(10);
    const laterRun = ["news-7", "news-8", "news-9", "news-10", "news-11", "news-12"];
    expect(rejections.slice(0, 6).map((r) => r.externalId).sort()).toEqual([...laterRun].sort());
    for (const r of rejections.slice(6)) expect(laterRun).not.toContain(r.externalId);
    expect(new Set(rejections.slice(0, 6).map((r) => r.rejectedAt)).size).toBe(1);
    expect((rejections[0] as Rejection).rejectedAt > (rejections[9] as Rejection).rejectedAt).toBe(true);
  });
});

describe("an app built without a URL checker (C34)", () => {
  it("rejects every item as having unreachable sources", async () => {
    const { app } = await openTestApp({ withoutChecker: true });
    await registerBrief(app);
    await ingest(app, mixed());
    const run = await runCheck(app);
    expect(run).toMatchObject({ checked: 0, rejected: 2 });
    for (const result of run.results) {
      expect(result.stage).toBe("rejected");
      expect(new Set(checksOf(result.failures))).toEqual(new Set(["sources_reachable"]));
      for (const failure of result.failures) expect(failure.message).toContain("No URL checker configured");
    }
  });
});

// ---- resends ------------------------------------------------------------------------------------

describe("resends go through the checks again (C27 to C29)", () => {
  it("returns a corrected rejected item to received, then checked (C27)", async () => {
    const { app } = await openTestApp({ answers: { [EVENT_SECOND_URL]: { status: 404 } } });
    await registerBrief(app);
    await ingest(app, batchOf(eventItem()));
    expect(resultFor(await runCheck(app), EVENT_ID).stage).toBe("rejected");

    const fixed = sourcesOf(eventItem());
    (fixed[1] as Source).url = "https://venue.example/lantern-society/events-2030";
    const resent = await ingest(app, batchOf(eventItem({ sources: fixed })));
    expect(resent.results[0]).toMatchObject({ status: "accepted", outcome: "updated" });

    const between = await getDetail(app, "item-1");
    expect(between.item.stage).toBe("received");
    expect(between.item.failures).toEqual([]);

    expect(resultFor(await runCheck(app), EVENT_ID).stage).toBe("checked");
    const after = await getDetail(app, "item-1");
    expect(after.history.map((h) => h.stage)).toEqual(["received", "rejected", "received", "checked"]);
  });

  it("sends a checked item that now fails back to received, then rejected (C28)", async () => {
    const { app } = await openTestApp();
    await registerBrief(app);
    await ingest(app, batchOf(eventItem()));
    expect(resultFor(await runCheck(app), EVENT_ID).stage).toBe("checked");

    await ingest(app, batchOf(eventItem({}, { startsAt: "2030-06-02T10:00:00+01:00", endsAt: undefined })));
    expect((await getDetail(app, "item-1")).item.stage).toBe("received");

    const result = resultFor(await runCheck(app), EVENT_ID);
    expect(result.stage).toBe("rejected");
    expect(checksOf(result.failures)).toContain("event_window");
  });

  it("leaves a rejected item alone on an identical resend (C29)", async () => {
    const { app } = await openTestApp({ answers: { [EVENT_SECOND_URL]: { status: 404 } } });
    await registerBrief(app);
    await ingest(app, batchOf(eventItem()));
    await runCheck(app);
    const before = await getDetail(app, "item-1");
    expect(before.item.stage).toBe("rejected");
    expect(before.item.failures).not.toEqual([]);

    await ingest(app, batchOf(eventItem()));
    expect(await getDetail(app, "item-1")).toEqual(before);
    expect((await runCheck(app)).results).toEqual([]);
  });

  it("keeps a withdrawn item withdrawn on a changed resend", async () => {
    const { app, store } = await openTestApp();
    await ingest(app, batchOf(eventItem()));
    const moves = [
      ["checked", "2030-05-02T10:00:00.000Z"],
      ["staged", "2030-05-02T10:00:01.000Z"],
      ["withdrawn", "2030-05-02T10:00:02.000Z"],
    ] as const;
    for (const [to, at] of moves) {
      expect(await store.moveItem("item-1", { to, actor: "editor", at, reason: `to ${to}` })).toEqual({ ok: true });
    }

    const resent = await ingest(app, batchOf(eventItem({ summary: "Changed after withdrawal." })));
    expect(resent.results[0]).toMatchObject({ status: "accepted", outcome: "updated" });

    const detail = await getDetail(app, "item-1");
    expect(detail.item.stage).toBe("withdrawn");
    expect(detail.item.research.summary).toBe("Changed after withdrawal.");
    expect(detail.history).toHaveLength(5);
    expect(detail.history[4]?.stage).toBe("withdrawn");
    expect(detail.history[4]?.reason).toContain("Resent");
  });
});
