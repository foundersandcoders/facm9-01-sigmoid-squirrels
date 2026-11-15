/**
 * A draft run: one pass that sends every item at checked to EmDash as a draft, a new entry or an
 * update of the item's entry, and moves it to staged. Publisher calls happen outside any
 * transaction; each link and move is written in one store call, and the move only if the item has
 * not changed meanwhile. An entry in conflict is never written again, nor is an entry the content
 * server published (a draft write would unpublish it).
 */
import type { DraftResult, DraftRunDoc } from "./api";
import { mapItem } from "./entry-mapping";
import type { DraftPublisher } from "./publisher";
import type { ContentStore, DraftCandidate, MoveRequest } from "./store";

export interface DraftRunDeps {
  now: () => Date;
  publisher: DraftPublisher;
  actor: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function draftOne(
  store: ContentStore,
  publisher: DraftPublisher,
  item: DraftCandidate,
  guard: Omit<MoveRequest, "reason">,
): Promise<DraftResult> {
  const base = { itemId: item.id, externalId: item.externalId };
  const draft = mapItem(item.research, item.id);
  const { link } = item;

  if (!link) {
    let created;
    try {
      created = await publisher.createDraft(draft);
    } catch (error) {
      return { ...base, outcome: "failed", error: message(error) };
    }
    const terms = created.unassigned.length ? `; terms not assigned: ${created.unassigned.join(", ")}` : "";
    await store.recordDraft(
      item.id,
      { collection: draft.collection, entryId: created.entryId, rev: created.rev, state: "draft" },
      { ...guard, reason: `Draft created in ${draft.collection} as entry ${created.entryId}${terms}` },
    );
    return { ...base, outcome: "created", collection: draft.collection, entryId: created.entryId };
  }

  const { collection, entryId } = link;
  const linked = { ...base, collection, entryId };

  if (link.publishedAt !== null) {
    // A draft write would take a live entry back to draft; the publication cycle decides instead.
    await store.moveItem(item.id, {
      ...guard,
      reason: `Not sent: entry ${entryId} in ${collection} is published; the published entry was not updated`,
    });
    return { ...linked, outcome: "skipped" };
  }

  if (link.state === "conflict") {
    await store.moveItem(item.id, {
      ...guard,
      reason: `Not sent: entry ${entryId} in ${collection} is in conflict; the editor's version is kept`,
    });
    return { ...linked, outcome: "conflict" };
  }

  let updated;
  try {
    updated = await publisher.updateDraft({ collection, entryId, data: draft.data, expectedRev: link.rev });
  } catch (error) {
    return { ...linked, outcome: "failed", error: message(error) };
  }

  if (updated.outcome === "updated") {
    await store.recordDraft(
      item.id,
      { ...link, rev: updated.rev },
      { ...guard, reason: `Draft updated in ${collection}, entry ${entryId}` },
    );
    return { ...linked, outcome: "updated" };
  }

  const reason =
    updated.outcome === "conflict"
      ? `Conflict: entry ${entryId} in ${collection} was changed in EmDash since the last write; the editor's version is kept`
      : `Conflict: entry ${entryId} in ${collection} was not found in EmDash; it is not created again`;
  await store.recordDraft(item.id, { ...link, state: "conflict" }, { ...guard, reason });
  return { ...linked, outcome: "conflict" };
}

export async function runDrafts(store: ContentStore, deps: DraftRunDeps): Promise<DraftRunDoc> {
  const items = await store.draftWork();
  if (items.length === 0) return { results: [], created: 0, updated: 0, conflicts: 0, skipped: 0, failed: 0 };

  const at = deps.now().toISOString();
  const results: DraftResult[] = [];
  for (const item of items) {
    const guard = { to: "staged" as const, actor: deps.actor, at, ifUnchangedSince: item.updatedAt };
    // A refused move (the item was resent meanwhile) leaves the result as it is: the write happened.
    results.push(await draftOne(store, deps.publisher, item, guard));
  }

  const count = (outcome: DraftResult["outcome"]) => results.filter((r) => r.outcome === outcome).length;
  return {
    results,
    created: count("created"),
    updated: count("updated"),
    conflicts: count("conflict"),
    skipped: count("skipped"),
    failed: count("failed"),
  };
}
