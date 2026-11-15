// @vitest-environment node
// Reopening a database file: the schema runs again in place and the stored items survive (C18).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DuckDBInstance } from "@duckdb/node-api";
import type { IngestResponse } from "../../../packages/research-contract/src/index";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp } from "./app";
import type { UrlAnswer } from "./checks";
import { createFakePublisher } from "./fake-publisher";
import { ContentStore } from "./store";

type App = ReturnType<typeof createApp>;

function fixture(name: "mixed" | "optional-fields") {
  const found = validBatches().find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no ${name} fixture`);
  return found.batch;
}

function clockFrom(start: string): () => Date {
  let ticks = 0;
  return () => new Date(Date.parse(start) + 1000 * ticks++);
}

function idsFrom(prefix: string): () => string {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

async function ingest(app: App, batch: unknown): Promise<IngestResponse> {
  const res = await app.request("/api/batches", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(batch),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as IngestResponse;
}

async function body<T>(app: App, path: string): Promise<T> {
  const res = await app.request(path);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

type ItemList = { items: { id: string }[] };
type ItemDetail = { item: { sources: unknown }; history: unknown[] };

let folder: string;
let stores: ContentStore[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "content-"));
  stores = [];
});

afterEach(() => {
  for (const store of stores) {
    try {
      store.close();
    } catch {
      // already closed
    }
  }
  rmSync(folder, { recursive: true, force: true });
});

describe("a database file opened twice", () => {
  it("keeps the items, sources and history and goes on accepting batches", async () => {
    const path = join(folder, "content.duckdb");

    const firstStore = await ContentStore.open(path);
    stores.push(firstStore);
    const firstApp = createApp(firstStore, { now: clockFrom("2030-06-01T00:00:00.000Z"), newId: idsFrom("first") });
    const first = await ingest(firstApp, fixture("mixed"));
    expect(first.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
    firstStore.close();

    const secondStore = await ContentStore.open(path);
    stores.push(secondStore);
    const app = createApp(secondStore, { now: clockFrom("2030-07-01T00:00:00.000Z"), newId: idsFrom("second") });

    const list = await body<ItemList>(app, "/api/items");
    expect(list.items.map((item) => item.id).sort()).toEqual(["first-1", "first-2"]);

    const detail = await body<ItemDetail>(app, "/api/items/first-1");
    const sentSources = (fixture("mixed").items[0] as { sources: unknown[] }).sources;
    expect(detail.item.sources).toEqual(sentSources);
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({ at: "2030-06-01T00:00:00.000Z", stage: "received" });

    const more = await ingest(app, fixture("optional-fields"));
    expect(more.results).toHaveLength(5);
    expect(more.results.every((r) => r.status === "accepted")).toBe(true);

    const resent = await ingest(app, fixture("mixed"));
    expect(resent.results).toEqual([
      { index: 0, status: "accepted", outcome: "updated", externalId: "news-example-lantern-evening-2030", itemId: "first-1" },
      { index: 1, status: "accepted", outcome: "updated", externalId: "news-example-ferry-timetable-2030", itemId: "first-2" },
    ]);
  });
});

// The CP-03 schema as it is on the base branch, so a file can be made the way an older server made it.
const CP03_SCHEMA = `
CREATE SEQUENCE IF NOT EXISTS item_event_seq;
CREATE TABLE IF NOT EXISTS items (
  id VARCHAR PRIMARY KEY,
  external_id VARCHAR NOT NULL UNIQUE,
  kind VARCHAR NOT NULL,
  stage VARCHAR NOT NULL,
  brief_id VARCHAR NOT NULL,
  region_slug VARCHAR NOT NULL,
  title VARCHAR NOT NULL,
  dedupe_key VARCHAR NOT NULL,
  item JSON NOT NULL,
  created_at VARCHAR NOT NULL,
  updated_at VARCHAR NOT NULL
);
CREATE TABLE IF NOT EXISTS sources (
  item_id VARCHAR NOT NULL,
  position INTEGER NOT NULL,
  url VARCHAR NOT NULL,
  title VARCHAR NOT NULL,
  publisher VARCHAR NOT NULL,
  retrieved_at VARCHAR NOT NULL,
  excerpt VARCHAR NOT NULL
);
CREATE TABLE IF NOT EXISTS item_events (
  id BIGINT PRIMARY KEY DEFAULT nextval('item_event_seq'),
  item_id VARCHAR NOT NULL,
  "at" VARCHAR NOT NULL,
  actor VARCHAR NOT NULL,
  stage VARCHAR NOT NULL,
  reason VARCHAR NOT NULL
);
`;

describe("a database file made before the editorial checks (C36)", () => {
  it("gains failures and briefs without losing the stored item", async () => {
    const path = join(folder, "old.duckdb");
    const mixed = fixture("mixed");
    const news = mixed.items.find((item) => item.kind === "news");
    if (!news) throw new Error("no news item");
    const first = news.sources[0];
    if (!first) throw new Error("no source");
    const storedAt = "2030-05-02T08:00:00.000Z";

    const old = await DuckDBInstance.create(path);
    const conn = await old.connect();
    await conn.run(CP03_SCHEMA);
    await conn.run(
      `INSERT INTO items (id, external_id, kind, stage, brief_id, region_slug, title, dedupe_key, item, created_at, updated_at)
       VALUES (?, ?, 'news', 'received', ?, ?, ?, ?, ?::JSON, ?, ?)`,
      [
        "old-1",
        news.externalId,
        mixed.briefId,
        news.regionSlug,
        news.title,
        `news|${first.url}`,
        JSON.stringify({ ...news, sources: [first] }),
        storedAt,
        storedAt,
      ],
    );
    await conn.run(
      "INSERT INTO sources (item_id, position, url, title, publisher, retrieved_at, excerpt) VALUES (?, 0, ?, ?, ?, ?, ?)",
      ["old-1", first.url, first.title, first.publisher, first.retrievedAt, first.excerpt],
    );
    await conn.run(`INSERT INTO item_events (item_id, "at", actor, stage, reason) VALUES (?, ?, ?, 'received', ?)`, [
      "old-1",
      storedAt,
      "news-scout",
      `Received in brief ${mixed.briefId}`,
    ]);
    conn.closeSync();
    old.closeSync();

    const store = await ContentStore.open(path);
    stores.push(store);
    const answers: Record<string, UrlAnswer> = { [first.url]: { status: 404 } };
    const app = createApp(store, {
      now: clockFrom("2030-05-02T09:00:00.000Z"),
      newId: idsFrom("new"),
      checkUrl: async (url: string) => answers[url] ?? { status: 200 },
    });

    const detail = await body<{ item: { sources: unknown; failures: unknown; stage: string }; history: unknown[] }>(
      app,
      "/api/items/old-1",
    );
    expect(detail.item.stage).toBe("received");
    expect(detail.item.sources).toEqual([first]);
    expect(detail.item.failures).toEqual([]);
    expect(detail.history).toEqual([
      { at: storedAt, actor: "news-scout", stage: "received", reason: `Received in brief ${mixed.briefId}` },
    ]);

    const brief = await app.request("/api/briefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(demoBrief()),
    });
    expect(brief.status).toBe(200);

    const run = await app.request("/api/checks", { method: "POST" });
    expect(run.status).toBe(200);
    const doc = (await run.json()) as { results: { itemId: string; stage: string }[] };
    expect(doc.results).toEqual([expect.objectContaining({ itemId: "old-1", stage: "rejected" })]);

    const status = await body<{ rejections: { id: string }[] }>(app, "/api/status");
    expect(status.rejections.map((r) => r.id)).toEqual(["old-1"]);
  });
});

// The CP-04 schema as it is on the base branch, so a file can be made the way the checks' server made it.
const CP04_SCHEMA = `${CP03_SCHEMA}
ALTER TABLE items ADD COLUMN IF NOT EXISTS failures JSON;
CREATE TABLE IF NOT EXISTS briefs (
  brief_id VARCHAR NOT NULL,
  brief JSON NOT NULL,
  stored_at VARCHAR NOT NULL
);
`;

type DetailWithPublication = {
  item: { stage: string; sources: unknown };
  history: unknown[];
  publication: { collection: string; entryId: string; state: string } | null;
};

describe("a database file made before the publisher (C34)", () => {
  it("gains links without losing the stored item, and keeps a link after reopening", async () => {
    const path = join(folder, "cp04.duckdb");
    const mixed = fixture("mixed");
    const news = mixed.items.find((item) => item.kind === "news");
    if (!news) throw new Error("no news item");
    const first = news.sources[0];
    if (!first) throw new Error("no source");
    const receivedAt = "2030-05-02T08:00:00.000Z";
    const checkedAt = "2030-05-02T08:30:00.000Z";

    const old = await DuckDBInstance.create(path);
    const conn = await old.connect();
    await conn.run(CP04_SCHEMA);
    await conn.run(
      `INSERT INTO items (id, external_id, kind, stage, brief_id, region_slug, title, dedupe_key, item, created_at, updated_at)
       VALUES (?, ?, 'news', 'checked', ?, ?, ?, ?, ?::JSON, ?, ?)`,
      [
        "old-1",
        news.externalId,
        mixed.briefId,
        news.regionSlug,
        news.title,
        `news|${first.url}`,
        JSON.stringify({ ...news, sources: [first] }),
        receivedAt,
        checkedAt,
      ],
    );
    await conn.run(
      "INSERT INTO sources (item_id, position, url, title, publisher, retrieved_at, excerpt) VALUES (?, 0, ?, ?, ?, ?, ?)",
      ["old-1", first.url, first.title, first.publisher, first.retrievedAt, first.excerpt],
    );
    await conn.run(`INSERT INTO item_events (item_id, "at", actor, stage, reason) VALUES (?, ?, ?, 'received', ?)`, [
      "old-1",
      receivedAt,
      "news-scout",
      `Received in brief ${mixed.briefId}`,
    ]);
    await conn.run(`INSERT INTO item_events (item_id, "at", actor, stage, reason) VALUES (?, ?, ?, 'checked', ?)`, [
      "old-1",
      checkedAt,
      "editor-1",
      "Passed every check",
    ]);
    conn.closeSync();
    old.closeSync();

    const store = await ContentStore.open(path);
    stores.push(store);
    const publisher = createFakePublisher();
    const app = createApp(store, { now: clockFrom("2030-05-02T09:00:00.000Z"), newId: idsFrom("new"), publisher });

    const detail = await body<DetailWithPublication>(app, "/api/items/old-1");
    expect(detail.item.stage).toBe("checked");
    expect(detail.item.sources).toEqual([first]);
    expect(detail.history).toEqual([
      { at: receivedAt, actor: "news-scout", stage: "received", reason: `Received in brief ${mixed.briefId}` },
      { at: checkedAt, actor: "editor-1", stage: "checked", reason: "Passed every check" },
    ]);
    expect(detail.publication).toBeNull();

    const run = await app.request("/api/drafts", { method: "POST" });
    expect(run.status).toBe(200);
    const doc = (await run.json()) as { results: { itemId: string; outcome: string; entryId?: string }[] };
    expect(doc.results).toEqual([expect.objectContaining({ itemId: "old-1", outcome: "created" })]);
    const entryId = doc.results[0]?.entryId;
    expect(entryId).toBe(publisher.entries("news")[0]?.entryId);
    store.close();

    const reopened = await ContentStore.open(path);
    stores.push(reopened);
    const again = createApp(reopened, { now: clockFrom("2030-05-02T10:00:00.000Z"), newId: idsFrom("again") });
    const after = await body<DetailWithPublication>(again, "/api/items/old-1");
    expect(after.item.stage).toBe("staged");
    expect(after.publication).toEqual({ collection: "news", entryId, state: "draft", slot: null, publishedAt: null, late: false });
  });
});
