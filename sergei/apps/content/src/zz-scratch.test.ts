// @vitest-environment node
// A staged event is due at once: the cycle run reports one result for it, its publication, with
// the slot and the late flag (no separate "assigned" result).
import { afterEach, expect, it } from "vitest";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp } from "./app";
import { createFakePublisher } from "./fake-publisher";
import { ContentStore } from "./store";

const stores: ContentStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

it("reports one result for a staged event: its publication", async () => {
  const store = await ContentStore.open(":memory:");
  stores.push(store);
  let ids = 0;
  let ticks = 0;
  const app = createApp(store, {
    now: () => new Date(Date.parse("2030-05-02T09:00:00Z") + ticks++),
    newId: () => `item-${++ids}`,
    checkUrl: async () => ({ status: 200 }),
    publisher: createFakePublisher(),
    timeZone: "Europe/London",
  });
  const post = (body?: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  await app.request("/api/briefs", post(demoBrief()));
  await app.request("/api/batches", post(validBatches().find((c) => c.name === "mixed")?.batch));
  await app.request("/api/checks", post());
  await app.request("/api/drafts", post());

  const res = await app.request("/api/cycle", post());
  const doc = (await res.json()) as { results: { itemId: string; action: string; slot?: string; late?: boolean }[] };
  const event = doc.results.filter((r) => r.itemId === "item-1");
  expect(event).toHaveLength(1);
  expect(event[0]).toMatchObject({ action: "published", late: false });
  expect(typeof event[0]?.slot).toBe("string");
});
