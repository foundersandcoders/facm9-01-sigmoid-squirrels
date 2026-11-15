// @vitest-environment node
// Reopening a database file: the schema runs again in place and the stored items survive (C18).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IngestResponse } from "../../../packages/research-contract/src/index";
import { validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp } from "./app";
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
