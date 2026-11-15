/**
 * The publication cycle: cycle runs, publish now, move to slot and clearing stale mirrors. All four
 * go through one lock, because each reads slot occupancy or an item and then writes. Each takes the
 * clock once and uses that instant for every decision and write of the operation.
 *
 * Publisher calls happen outside any store transaction; every store write after one carries
 * `ifUnchangedSince`, so a resend during an operation wins. Mirror rules: a slot is mirrored as the
 * entry's schedule only for a scheduled item whose slot is after now and whose entry the content
 * server never published; a mirror on an item that is not scheduled is cleared.
 */
import type {
  CalendarDoc,
  CalendarItem,
  CalendarSlot,
  CycleResult,
  CycleRunDoc,
  MoveSlotDoc,
  PublishNowDoc,
} from "./api";
import type { EntryRef, EntryState, EntryWrite, Publisher } from "./publisher";
import {
  eventDue,
  isEnded,
  isSlot,
  localDate,
  localText,
  nextSlotAfter,
  slotsBetween,
  type SlotConfig,
} from "./slot-calendar";
import type { CalendarRow, ContentStore, CycleItem, Link, LinkPatch, MoveResult } from "./store";

export interface CycleDeps {
  now: () => Date;
  publisher: Publisher;
  slots: SlotConfig;
  timeZone: string;
}

export type ActionOutcome<T> =
  | { ok: true; doc: T }
  | { ok: false; why: "not_found" | "stage" | "withdrawn" | "invalid" | "full" | "publisher"; message: string };

export interface Cycle {
  run(actor: string): Promise<CycleRunDoc>;
  publishNow(itemId: string, actor: string): Promise<ActionOutcome<PublishNowDoc>>;
  moveToSlot(itemId: string, at: Date, actor: string): Promise<ActionOutcome<MoveSlotDoc>>;
  /** Clears the EmDash schedule of every item that is no longer scheduled. Never rejects. */
  clearStaleMirrors(): Promise<void>;
}

/** How far the cycle looks for a free news slot before it reports a failure. */
const MAX_SLOTS_TRIED = 400;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Linked = CycleItem & { link: Link };

/** The outcome of the publish decision for one item. */
type Decision =
  | { kind: "published"; reason: string }
  | { kind: "withdrawn"; reason: string }
  | { kind: "failed"; cause: "publisher" | "store"; error: string };

export function createCycle(store: ContentStore, deps: CycleDeps): Cycle {
  const { publisher, slots, timeZone } = deps;
  let chain: Promise<unknown> = Promise.resolve();

  function locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  const refOf = (link: Link): EntryRef => ({ collection: link.collection, entryId: link.entryId });

  /**
   * The link facts to store after a write that answered `rev`. If an editor changed the draft since
   * the last write (entry rev is not the link's), the link becomes conflict and keeps its rev.
   */
  function revPatch(link: Link, before: EntryState | undefined, write: EntryWrite): LinkPatch {
    if (link.state === "draft" && before?.found && before.rev !== link.rev) return { state: "conflict" };
    return write.outcome === "done" ? { rev: write.rev } : {};
  }

  /** A write to the item's entry, read first so an editor's change is noticed. Rejects on failure. */
  async function entryWrite(
    item: Linked,
    op: (ref: EntryRef) => Promise<EntryWrite>,
  ): Promise<{ write: EntryWrite; patch: LinkPatch }> {
    const ref = refOf(item.link);
    const before = item.link.state === "draft" ? await publisher.readEntry(ref) : undefined;
    const write = await op(ref);
    return { write, patch: revPatch(item.link, before, write) };
  }

  /** Clears the item's mirror in EmDash, then on the link. Rejects on failure, leaving the link as it was. */
  async function clearMirror(item: Linked): Promise<void> {
    const { patch } = await entryWrite(item, (ref) => publisher.clearSchedule(ref));
    await store.updateLink(item.id, { ...patch, mirroredSlot: null });
    Object.assign(item.link, patch, { mirroredSlot: null });
  }

  /** Mirrors the item's slot when the rules allow it. Rejects when the call fails. */
  async function mirror(item: Linked, now: Date): Promise<void> {
    const slot = item.link.slot;
    if (slot === null || item.link.publishedAt !== null || Date.parse(slot) <= now.getTime()) return;
    if (item.link.mirroredSlot === slot) return;
    const { write, patch } = await entryWrite(item, (ref) => publisher.schedule(ref, slot));
    if (write.outcome === "not_found") return; // the publish decision withdraws the item when it is due
    await store.updateLink(item.id, { ...patch, mirroredSlot: slot });
    Object.assign(item.link, patch, { mirroredSlot: slot });
  }

  /** Answers whether it tried any clear. */
  async function clearStale(work: CycleItem[]): Promise<boolean> {
    let tried = false;
    for (const item of work) {
      if (item.stage === "scheduled" || !item.link?.mirroredSlot) continue;
      tried = true;
      try {
        await clearMirror(item as Linked);
      } catch {
        // Left for the next run or ingest.
      }
    }
    return tried;
  }

  const isDue = (item: Linked, now: Date) => item.link.slot !== null && Date.parse(item.link.slot) <= now.getTime();

  /**
   * Reads the entry, decides, publishes when needed and records the outcome. `assign`, when given,
   * records the item's slot before any other store write (also when the publisher fails); an event
   * due at once is assigned this way, so its publication waits for no store write.
   */
  async function decide(
    item: Linked,
    actor: string,
    at: string,
    prefix: string,
    assign?: { slot: string; record: () => Promise<MoveResult> },
  ): Promise<Decision> {
    const { link } = item;
    const { collection, entryId } = link;
    const slot = assign?.slot ?? link.slot ?? at;
    const ref = refOf(link);

    let assigned = assign === undefined;
    /** Records the pending slot once; answers a refusal's message. */
    const ensureAssigned = async (): Promise<string | undefined> => {
      if (assigned || !assign) return undefined;
      assigned = true;
      const recorded = await assign.record();
      return recorded.ok ? undefined : recorded.message;
    };
    const publisherFailure = async (error: unknown): Promise<Decision> => {
      await ensureAssigned();
      return { kind: "failed", cause: "publisher", error: message(error) };
    };

    let state: EntryState;
    try {
      state = await publisher.readEntry(ref);
    } catch (error) {
      return publisherFailure(error);
    }

    const write = async (fn: () => Promise<MoveResult>, ok: Decision): Promise<Decision> => {
      const refused = await ensureAssigned();
      if (refused !== undefined) return { kind: "failed", cause: "store", error: refused };
      const moved = await fn();
      return moved.ok ? ok : { kind: "failed", cause: "store", error: moved.message };
    };
    // The guard is read at write time: recording the slot changes the item's updatedAt.
    const guard = () => ({ actor, at, ifUnchangedSince: item.updatedAt });
    const withdraw = (reason: string): Promise<Decision> => {
      const full = `${prefix}${reason}`;
      return write(() => store.moveItem(item.id, { ...guard(), to: "withdrawn", reason: full }), { kind: "withdrawn", reason: full });
    };
    const record = (reason: string, patch: LinkPatch): Promise<Decision> => {
      const full = `${prefix}${reason}`;
      return write(
        () => store.recordPublication(item.id, at, patch, { ...guard(), to: "published", reason: full }),
        { kind: "published", reason: full },
      );
    };

    if (!state.found) return withdraw(`Entry ${entryId} in ${collection} was not found in EmDash`);
    const conflict: LinkPatch = link.state === "draft" && state.rev !== link.rev ? { state: "conflict" } : {};
    if (state.status !== "published" && link.publishedAt !== null) {
      return withdraw(`An editor unpublished entry ${entryId} in ${collection}; it stays unpublished`);
    }
    if (state.status === "published") {
      const reason =
        link.publishedAt === null
          ? `Entry ${entryId} in ${collection} was already published in EmDash (slot ${slot})`
          : `Entry ${entryId} in ${collection} is still published; not updated`;
      return record(reason, conflict);
    }

    let published: EntryWrite;
    try {
      published = await publisher.publish(ref);
    } catch (error) {
      return publisherFailure(error);
    }
    if (published.outcome === "not_found") return withdraw(`Entry ${entryId} in ${collection} was not found in EmDash`);
    const patch = conflict.state ? conflict : { rev: published.rev };
    const outcome = await record(`Published ${collection} entry ${entryId} (slot ${slot})`, patch);
    if (outcome.kind !== "failed") return outcome;
    // The item changed while it was published: undo, so stale approval never leaves a live entry.
    try {
      await publisher.unpublish(ref);
      return { ...outcome, error: `${outcome.error}; the publication was undone` };
    } catch (error) {
      return { ...outcome, error: `${outcome.error}; undoing the publication failed: ${message(error)}` };
    }
  }

  function archiveReason(event: NonNullable<CycleItem["event"]>): string {
    if (event.endsAt !== undefined && !event.allDay) return `Archived: ended ${event.endsAt}`;
    const last = localDate(new Date(Date.parse(event.endsAt ?? event.startsAt)), timeZone);
    return `Archived: last day ${last} is over`;
  }

  async function archive(item: CycleItem, actor: string, at: string): Promise<CycleResult> {
    const base = { itemId: item.id, externalId: item.externalId };
    const event = item.event as NonNullable<CycleItem["event"]>;
    const reason = archiveReason(event);
    let patch: LinkPatch = {};
    if (item.link) {
      const linked = item as Linked;
      try {
        if (item.stage === "published") {
          patch = (await entryWrite(linked, (ref) => publisher.unpublish(ref))).patch;
        } else if (item.link.mirroredSlot) {
          await clearMirror(linked);
        }
      } catch (error) {
        return { ...base, action: "failed", error: message(error) };
      }
    }
    const moved = await store.moveItem(item.id, { to: "withdrawn", actor, at, reason, ifUnchangedSince: item.updatedAt });
    if (!moved.ok) return { ...base, action: "failed", error: moved.message };
    if (Object.keys(patch).length > 0) await store.updateLink(item.id, patch);
    return { ...base, action: "archived", reason };
  }

  /** The first news slot after `now` with room, counting `taken`; or none within the limit. */
  function freeNewsSlot(now: Date, taken: Map<string, number>): string | undefined {
    let after = now;
    for (let n = 0; n < MAX_SLOTS_TRIED; n++) {
      const slot = nextSlotAfter(slots, timeZone, after).toISOString();
      if ((taken.get(slot) ?? 0) < slots.news.capacity) return slot;
      after = new Date(slot);
    }
    return undefined;
  }

  function occupancy(work: CycleItem[], exceptId?: string): Map<string, number> {
    const taken = new Map<string, number>();
    for (const item of work) {
      if (item.kind !== "news" || item.stage !== "scheduled" || !item.link?.slot || item.id === exceptId) continue;
      const key = new Date(item.link.slot).toISOString();
      taken.set(key, (taken.get(key) ?? 0) + 1);
    }
    return taken;
  }

  /** Records the item's slot (staged to scheduled) and keeps the in-memory copy in step. */
  async function recordSlot(
    item: Linked,
    slot: string,
    setBy: "cycle" | "person",
    late: boolean,
    note: { actor: string; at: string; reason: string },
  ): Promise<MoveResult> {
    const recorded = await store.recordSlot(item.id, { at: slot, setBy, late }, { ...note, ifUnchangedSince: item.updatedAt });
    if (recorded.ok) {
      Object.assign(item, { stage: "scheduled", updatedAt: note.at });
      Object.assign(item.link, { slot, slotSetBy: setBy, late });
    }
    return recorded;
  }

  /** Staged news: the next free slot, then the mirror. */
  async function assignNews(
    item: Linked,
    actor: string,
    now: Date,
    at: string,
    taken: Map<string, number>,
  ): Promise<CycleResult> {
    const base = { itemId: item.id, externalId: item.externalId };
    const slot = freeNewsSlot(now, taken);
    if (!slot) return { ...base, action: "failed", error: `No free news slot in the next ${MAX_SLOTS_TRIED} slots` };
    const recorded = await recordSlot(item, slot, "cycle", false, { actor, at, reason: `Assigned to slot ${slot}` });
    if (!recorded.ok) return { ...base, action: "failed", error: recorded.message };
    taken.set(slot, (taken.get(slot) ?? 0) + 1);
    const result: CycleResult = { ...base, action: "assigned", slot };
    try {
      await mirror(item, now);
    } catch (error) {
      return { ...result, mirror: "failed", error: message(error) };
    }
    return result;
  }

  /**
   * A staged event is due at once: it is assigned its staging time (never later than now) and
   * published in the same step, reporting one result. If publishing fails it stays scheduled.
   */
  async function assignEvent(item: Linked, event: NonNullable<CycleItem["event"]>, actor: string, now: Date, at: string) {
    const due = eventDue(slots, event, new Date(item.updatedAt));
    const slot = new Date(Math.min(due.due.getTime(), now.getTime())).toISOString();
    const late = due.late;
    const reason = `Assigned to slot ${slot}${late ? `; past the deadline ${due.deadline.toISOString()}` : ""}`;
    const base = { itemId: item.id, externalId: item.externalId, slot, late };
    const decision = await decide(item, actor, at, "", {
      slot,
      record: () => recordSlot(item, slot, "cycle", late, { actor, at, reason }),
    });
    if (decision.kind === "failed") return { ...base, action: "failed" as const, error: decision.error };
    return { ...base, action: decision.kind, reason: decision.reason };
  }

  async function publishDue(item: Linked, actor: string, at: string): Promise<CycleResult> {
    const base = { itemId: item.id, externalId: item.externalId, slot: item.link.slot ?? at };
    const decision = await decide(item, actor, at, "");
    if (decision.kind === "failed") return { ...base, action: "failed", error: decision.error };
    return { ...base, action: decision.kind, reason: decision.reason };
  }

  async function runOnce(actor: string): Promise<CycleRunDoc> {
    const now = deps.now();
    const at = now.toISOString();
    const results: CycleResult[] = [];

    // 1. Mirrors left on items that are no longer scheduled.
    const first = await store.cycleWork();
    const cleared = await clearStale(first);
    const work = cleared ? await store.cycleWork() : first;
    const handled = new Set<string>();

    // 2. Archive ended events.
    for (const item of work) {
      if (item.kind !== "event" || !item.event || !["published", "staged", "scheduled"].includes(item.stage)) continue;
      if (!isEnded(item.event, timeZone, now)) continue;
      handled.add(item.id);
      results.push(await archive(item, actor, at));
    }

    // 3. Assign staged items, oldest staged first. An event is due at once and is published in
    //    the same step.
    const taken = occupancy(work);
    for (const item of work) {
      if (item.stage !== "staged" || handled.has(item.id) || !item.link) continue;
      handled.add(item.id);
      const linked = item as Linked;
      results.push(
        item.kind === "event" && item.event
          ? await assignEvent(linked, item.event, actor, now, at)
          : await assignNews(linked, actor, now, at, taken),
      );
    }

    // 4. Re-mirror scheduled items whose mirror is missing or old.
    for (const item of work) {
      if (item.stage !== "scheduled" || handled.has(item.id) || !item.link) continue;
      try {
        await mirror(item as Linked, now);
      } catch {
        // Tried again on the next run.
      }
    }

    // 5. Publish scheduled items whose slot has come.
    for (const item of work) {
      if (item.stage !== "scheduled" || handled.has(item.id) || !item.link || !isDue(item as Linked, now)) continue;
      results.push(await publishDue(item as Linked, actor, at));
    }

    const count = (action: CycleResult["action"]) => results.filter((r) => r.action === action).length;
    return {
      results,
      assigned: count("assigned"),
      published: count("published"),
      archived: count("archived"),
      withdrawn: count("withdrawn"),
      failed: count("failed"),
    };
  }

  const stageRefusal = (item: CycleItem): ActionOutcome<never> => ({
    ok: false,
    why: "stage",
    message: `Item "${item.id}" is at ${item.stage}; only staged or scheduled items can be published or given a slot`,
  });

  async function publishNowOnce(itemId: string, actor: string): Promise<ActionOutcome<PublishNowDoc>> {
    const now = deps.now();
    const at = now.toISOString();
    const item = await store.cycleItem(itemId);
    if (!item) return { ok: false, why: "not_found", message: "Item not found" };
    if ((item.stage !== "staged" && item.stage !== "scheduled") || !item.link) return stageRefusal(item);
    const linked = item as Linked;

    // From staged, the item is first given the slot "now" (scheduled), so it is published from there;
    // if the publisher fails it stays scheduled at now for the next run.
    const late = item.kind === "event" && item.event ? eventDue(slots, item.event, now).late : false;
    const assign =
      item.stage === "staged"
        ? { slot: at, record: () => recordSlot(linked, at, "person", late, { actor, at, reason: "Publish now" }) }
        : undefined;
    const decision = await decide(linked, actor, at, "Publish now: ", assign);
    if (decision.kind === "withdrawn") return { ok: false, why: "withdrawn", message: decision.reason };
    if (decision.kind === "failed") {
      return { ok: false, why: decision.cause === "publisher" ? "publisher" : "stage", message: decision.error };
    }
    const { collection, entryId } = linked.link;
    return { ok: true, doc: { itemId: item.id, externalId: item.externalId, stage: "published", collection, entryId } };
  }

  async function moveToSlotOnce(itemId: string, target: Date, actor: string): Promise<ActionOutcome<MoveSlotDoc>> {
    const now = deps.now();
    const at = now.toISOString();
    const item = await store.cycleItem(itemId);
    if (!item) return { ok: false, why: "not_found", message: "Item not found" };
    if ((item.stage !== "staged" && item.stage !== "scheduled") || !item.link) return stageRefusal(item);
    const linked = item as Linked;
    const slot = target.toISOString();

    let late = false;
    if (item.kind === "event" && item.event) {
      const startsAt = Date.parse(item.event.startsAt);
      if (target.getTime() <= now.getTime() || target.getTime() >= startsAt) {
        return { ok: false, why: "invalid", message: `${slot} is not a future time before the event starts (${item.event.startsAt})` };
      }
      late = eventDue(slots, item.event, target).late;
    } else {
      if (target.getTime() <= now.getTime() || !isSlot(slots, timeZone, target)) {
        return { ok: false, why: "invalid", message: `${slot} is not a future news slot` };
      }
      const taken = occupancy(await store.cycleWork(), item.id);
      if ((taken.get(slot) ?? 0) >= slots.news.capacity) {
        return { ok: false, why: "full", message: `Slot ${slot} already holds ${slots.news.capacity} items` };
      }
    }

    const old = item.stage === "scheduled" ? item.link.slot : null;
    const reason = old ? `Moved from slot ${old} to slot ${slot}` : `Moved to slot ${slot}`;
    const recorded = await recordSlot(linked, slot, "person", late, { actor, at, reason });
    if (!recorded.ok) return { ok: false, why: "stage", message: recorded.message };
    try {
      await mirror(linked, now);
    } catch {
      // The next cycle run mirrors it again.
    }
    return {
      ok: true,
      doc: { itemId: item.id, externalId: item.externalId, stage: "scheduled", slot, local: localText(target, timeZone) },
    };
  }

  return {
    run: (actor) => locked(() => runOnce(actor)),
    publishNow: (itemId, actor) => locked(() => publishNowOnce(itemId, actor)),
    moveToSlot: (itemId, at, actor) => locked(() => moveToSlotOnce(itemId, at, actor)),
    clearStaleMirrors: () =>
      locked(async () => {
        try {
          await clearStale(await store.cycleWork());
        } catch {
          // Never rejects: the next cycle run clears what is left.
        }
      }),
  };
}

const calendarItem = (row: CalendarRow): CalendarItem => ({
  itemId: row.itemId,
  externalId: row.externalId,
  title: row.title,
  stage: row.stage as CalendarItem["stage"],
  late: row.late,
});

/** The calendar of `[from, to)`: every configured news slot, every other slot holding items, and the staged items. */
export async function readCalendar(
  store: ContentStore,
  config: { slots: SlotConfig; timeZone: string },
  from: Date,
  to: Date,
): Promise<CalendarDoc> {
  const { timeZone } = config;
  const bySlot = new Map<string, CalendarSlot>();
  const keyOf = (kind: string, at: number) => `${at}|${kind}`;
  for (const at of slotsBetween(config.slots, timeZone, from, to)) {
    bySlot.set(keyOf("news", at.getTime()), {
      kind: "news",
      at: at.toISOString(),
      local: localText(at, timeZone),
      capacity: config.slots.news.capacity,
      items: [],
    });
  }
  const { slotted, unscheduled } = await store.calendarItems(from.toISOString(), to.toISOString());
  for (const row of slotted) {
    const at = new Date(row.slot as string);
    const key = keyOf(row.kind, at.getTime());
    let slot = bySlot.get(key);
    if (!slot) {
      slot = { kind: row.kind, at: at.toISOString(), local: localText(at, timeZone), capacity: null, items: [] };
      bySlot.set(key, slot);
    }
    slot.items.push(calendarItem(row));
  }
  const slots = [...bySlot.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.kind.localeCompare(b.kind));
  return { timeZone, from: from.toISOString(), to: to.toISOString(), slots, unscheduled: unscheduled.map(calendarItem) };
}
