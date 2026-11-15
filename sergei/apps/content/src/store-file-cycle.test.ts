// @vitest-environment node
// A database file whose publications table has only the columns from before the publication cycle
// (C49): it opens, keeps its links, and a cycle run works on it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DuckDBInstance } from "@duckdb/node-api";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp } from "./app";
import { createFakePublisher } from "./fake-publisher";
import { ContentStore } from "./store";

const ACTOR_HEADER = "x-content-actor";

let folder: string;
let stores: ContentStore[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "content-cycle-"));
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

function clockFrom(start: string): () => Date {
  let ticks = 0;
  return () => new Date(Date.parse(start) + ticks++);
}

function post(body?: unknown): RequestInit {
  return body === undefined
    ? { method: "POST", headers: { [ACTOR_HEADER]: "editor-1" } }
    : {
        method: "POST",
        headers: { [ACTOR_HEADER]: "editor-1", "content-type": "application/json" },
        body: JSON.stringify(body),
      };
}

type Detail = {
  item: { stage: string };
  publication: { collection: string; entryId: string; slot: string | null; publishedAt: string | null } | null;
};

describe("a database file made before the publication cycle (C49)", () => {
  it("keeps its links and runs a cycle", async () => {
    const path = join(folder, "cp05.duckdb");
    const publisher = createFakePublisher();
    const mixed = validBatches().find((candidate) => candidate.name === "mixed")?.batch;

    const first = await ContentStore.open(path);
    stores.push(first);
    let ids = 0;
    const setup = createApp(first, {
      now: clockFrom("2030-05-02T09:00:00.000Z"),
      newId: () => `item-${++ids}`,
      checkUrl: async () => ({ status: 200 }),
      publisher,
    });
    expect((await setup.request("/api/briefs", post(demoBrief()))).status).toBe(200);
    expect((await setup.request("/api/batches", post(mixed))).status).toBe(200);
    expect((await setup.request("/api/checks", post())).status).toBe(200);
    expect((await setup.request("/api/drafts", post())).status).toBe(200);
    first.close();

    // Take the file back to the CP-05 publications columns.
    const raw = await DuckDBInstance.create(path);
    const conn = await raw.connect();
    for (const column of ["published_at", "mirrored_slot", "slot_set_by", "late"]) {
      await conn.run(`ALTER TABLE publications DROP COLUMN IF EXISTS ${column}`);
    }
    conn.closeSync();
    raw.closeSync();

    const reopened = await ContentStore.open(path);
    stores.push(reopened);
    const app = createApp(reopened, {
      now: clockFrom("2030-05-02T09:10:00.000Z"),
      newId: () => "unused",
      checkUrl: async () => ({ status: 200 }),
      publisher,
      timeZone: "Europe/London",
    });

    const before = (await (await app.request("/api/items/item-2")).json()) as Detail;
    expect(before.item.stage).toBe("staged");
    expect(before.publication).toMatchObject({
      collection: "news",
      entryId: publisher.entries("news")[0]?.entryId,
      slot: null,
      publishedAt: null,
    });

    const run = await app.request("/api/cycle", post());
    expect(run.status).toBe(200);
    const doc = (await run.json()) as { failed: number; published: number; assigned: number };
    expect(doc.failed).toBe(0);
    expect(doc.published).toBeGreaterThanOrEqual(1);

    const event = (await (await app.request("/api/items/item-1")).json()) as Detail;
    expect(event.item.stage).toBe("published");
    expect(event.publication?.publishedAt).not.toBeNull();
    const news = (await (await app.request("/api/items/item-2")).json()) as Detail;
    expect(news.item.stage).toBe("scheduled");
    expect(Date.parse(news.publication?.slot ?? "")).toBe(Date.parse("2030-05-02T11:00:00Z"));
  });
});
