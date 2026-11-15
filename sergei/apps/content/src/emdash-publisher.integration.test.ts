// @vitest-environment node
// The EmDash publisher against a local EmDash (C33), with the real fetch. Skipped unless EMDASH_URL
// and EMDASH_TOKEN are set; the token needs the Editor role.
import { afterAll, describe, expect, it } from "vitest";
import type { ResearchItem } from "../../../packages/research-contract/src/index";
import { validBatches } from "../../../packages/research-contract/fixtures/index";
import { createEmdashPublisher } from "./emdash-publisher";
import { mapItem } from "./entry-mapping";

type Obj = Record<string, unknown>;

const BASE = (process.env.EMDASH_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.EMDASH_TOKEN ?? "";

function fixtureEvent(): ResearchItem {
  const mixed = validBatches().find((candidate) => candidate.name === "mixed");
  const item = mixed?.batch.items.find((candidate) => candidate.kind === "event");
  if (!item) throw new Error("no event fixture");
  return structuredClone(item) as ResearchItem;
}

function headers(): Record<string, string> {
  return { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
}

type Entry = { status: string; data: Obj; draftRevisionId?: string | null };

async function readEntry(id: string): Promise<Entry> {
  const res = await fetch(`${BASE}/_emdash/api/content/events/${encodeURIComponent(id)}`, { headers: headers() });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: { item: Entry } };
  return body.data.item;
}

// What an editor sees in the admin: the draft revision's data when the entry has one (a collection
// that keeps revisions writes edits there), otherwise the entry's own columns.
async function readDraftView(id: string): Promise<{ entry: Entry; draft: Obj }> {
  const entry = await readEntry(id);
  if (!entry.draftRevisionId) return { entry, draft: entry.data };
  const res = await fetch(`${BASE}/_emdash/api/revisions/${encodeURIComponent(entry.draftRevisionId)}`, {
    headers: headers(),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: { item: { data: Obj } } };
  return { entry, draft: body.data.item.data };
}

describe.skipIf(!process.env.EMDASH_URL || !process.env.EMDASH_TOKEN)("the EmDash publisher on a local EmDash", () => {
  let entryId: string | undefined;

  afterAll(async () => {
    if (!entryId) return;
    try {
      await fetch(`${BASE}/_emdash/api/content/events/${encodeURIComponent(entryId)}`, {
        method: "DELETE",
        headers: headers(),
      });
    } catch {
      // the entry stays as a draft; ignore
    }
  });

  it("creates a draft, updates it, and refuses to overwrite a person's edit", async () => {
    const publisher = createEmdashPublisher({ fetch: globalThis.fetch, baseUrl: BASE, token: TOKEN });
    const event = fixtureEvent();
    const draft = mapItem({ ...event, title: `Integration test: ${event.title}` } as ResearchItem, "itest-0001");
    const created = await publisher.createDraft({
      collection: draft.collection,
      slug: `${draft.slug}-${Date.now()}`,
      data: draft.data,
      categories: draft.categories,
      tags: draft.tags,
    });
    entryId = created.entryId;
    expect(typeof created.rev).toBe("string");
    expect(Array.isArray(created.unassigned)).toBe(true);

    const stored = await readDraftView(created.entryId);
    expect(stored.entry.status).toBe("draft");
    for (const key of ["title", "summary", "starts_at", "venue_name", "price", "sources"]) {
      expect(stored.draft[key]).toEqual(draft.data[key]);
    }

    const updated = await publisher.updateDraft({
      collection: "events",
      entryId: created.entryId,
      data: { ...draft.data, summary: "Updated by the integration test." },
      expectedRev: created.rev,
    });
    expect(updated.outcome).toBe("updated");
    if (updated.outcome !== "updated") return;
    expect(updated.rev).not.toBe(created.rev);
    expect((await readDraftView(created.entryId)).draft.summary).toBe("Updated by the integration test.");

    const edit = await fetch(`${BASE}/_emdash/api/content/events/${encodeURIComponent(created.entryId)}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ data: { ...draft.data, title: "A person's title" } }),
    });
    expect(edit.ok).toBe(true);

    const refused = await publisher.updateDraft({
      collection: "events",
      entryId: created.entryId,
      data: { ...draft.data, title: "The publisher's title" },
      expectedRev: updated.rev,
    });
    expect(refused).toEqual({ outcome: "conflict" });
    const after = await readDraftView(created.entryId);
    expect(after.draft.title).toBe("A person's title");
    expect(after.entry.status).toBe("draft");
  });

  it("mirrors a slot, clears it, publishes and unpublishes an entry", async () => {
    const publisher = createEmdashPublisher({ fetch: globalThis.fetch, baseUrl: BASE, token: TOKEN });
    const event = fixtureEvent();
    const draft = mapItem({ ...event, title: `Integration test: ${event.title}` } as ResearchItem, "itest-0002");
    const created = await publisher.createDraft({
      collection: draft.collection,
      slug: `${draft.slug}-cycle-${Date.now()}`,
      data: draft.data,
      categories: [],
      tags: [],
    });
    entryId = created.entryId;
    const ref = { collection: draft.collection, entryId: created.entryId };

    const slot = new Date(Date.now() + 3600 * 1000).toISOString();
    expect((await publisher.schedule(ref, slot)).outcome).toBe("done");
    const scheduled = await publisher.readEntry(ref);
    expect(scheduled).toMatchObject({ found: true, status: "scheduled" });
    expect(Date.parse((scheduled.found && scheduled.scheduledAt) || "")).toBe(Date.parse(slot));

    expect((await publisher.clearSchedule(ref)).outcome).toBe("done");
    expect(await publisher.readEntry(ref)).toMatchObject({ found: true, status: "draft", scheduledAt: null });

    expect((await publisher.publish(ref)).outcome).toBe("done");
    expect(await publisher.readEntry(ref)).toMatchObject({ found: true, status: "published" });

    expect((await publisher.unpublish(ref)).outcome).toBe("done");
    const after = await publisher.readEntry(ref);
    expect(after.found && after.status).not.toBe("published");
  });
});
