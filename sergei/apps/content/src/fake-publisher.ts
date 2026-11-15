/**
 * The fake publisher: the in-memory adapter of the publisher port, for tests. Holds entries with a
 * `_rev` per write, a status and a scheduled time, as EmDash does, and lets a test act as an editor.
 * Imports nothing from the test runner.
 */
import type { Collection } from "./entry-mapping";
import type {
  CreateDraftInput,
  CreatedDraft,
  EntryRef,
  EntryState,
  EntryWrite,
  Publisher,
  UpdateDraftInput,
  UpdatedDraft,
} from "./publisher";

export interface FakeEntry {
  entryId: string;
  collection: Collection;
  slug: string;
  status: "draft" | "scheduled" | "published";
  scheduledAt: string | null;
  data: Record<string, unknown>;
  rev: string;
  categories: string[];
  tags: string[];
}

export type FakeCall =
  | { op: "createDraft"; status: "draft"; input: CreateDraftInput }
  | { op: "updateDraft"; status: "draft"; input: UpdateDraftInput }
  | { op: "readEntry"; ref: EntryRef }
  | { op: "schedule"; ref: EntryRef; at: string }
  | { op: "clearSchedule"; ref: EntryRef }
  | { op: "publish"; ref: EntryRef }
  | { op: "unpublish"; ref: EntryRef };

export interface FakePublisher extends Publisher {
  /** Every call, in order, also ones that failed. */
  readonly calls: FakeCall[];
  /** Copies. */
  entries(collection?: Collection): FakeEntry[];
  entry(entryId: string): FakeEntry | undefined;
  /** As an editor: replace field values and give the entry a new `_rev`. */
  editAsEditor(entryId: string, data: Record<string, unknown>): void;
  /** As an editor: publish the entry (new `_rev`). */
  publishAsEditor(entryId: string): void;
  /** As an editor: unpublish the entry back to draft (new `_rev`). */
  unpublishAsEditor(entryId: string): void;
  /** As an editor: delete the entry. */
  deleteAsEditor(entryId: string): void;
  /** Runs before each call answers; may throw (a failure) or await something (a race). */
  beforeCall?: ((call: FakeCall) => void | Promise<void>) | undefined;
}

const SEED_TERMS = {
  category: ["music", "community", "transport"],
  tag: ["free", "family", "outdoors"],
};

function copy(entry: FakeEntry): FakeEntry {
  return structuredClone(entry);
}

export function createFakePublisher(options: { terms?: { category: string[]; tag: string[] } } = {}): FakePublisher {
  const terms = options.terms ?? SEED_TERMS;
  const known = {
    category: new Set(terms.category.map((t) => t.trim().toLowerCase())),
    tag: new Set(terms.tag.map((t) => t.trim().toLowerCase())),
  };
  const store = new Map<string, FakeEntry>();
  let entryCounter = 0;
  let revCounter = 0;
  const nextRev = () => `rev-${++revCounter}`;

  const split = (names: string[], taxonomy: "category" | "tag") => {
    const assigned = names.filter((n) => known[taxonomy].has(n.trim().toLowerCase()));
    const unassigned = names.filter((n) => !known[taxonomy].has(n.trim().toLowerCase()));
    return { assigned, unassigned };
  };

  const record = async (call: FakeCall) => {
    fake.calls.push(call);
    await fake.beforeCall?.(call);
  };

  const find = (ref: EntryRef) => {
    const entry = store.get(ref.entryId);
    return entry && entry.collection === ref.collection ? entry : undefined;
  };

  /** Applies a change to the entry and gives it a new `_rev`. */
  const change = (ref: EntryRef, apply: (entry: FakeEntry) => void): EntryWrite => {
    const entry = find(ref);
    if (!entry) return { outcome: "not_found" };
    apply(entry);
    entry.rev = nextRev();
    return { outcome: "done", rev: entry.rev };
  };

  const mustGet = (entryId: string) => {
    const entry = store.get(entryId);
    if (!entry) throw new Error(`No entry ${entryId}`);
    return entry;
  };

  const fake: FakePublisher = {
    calls: [],

    async createDraft(input: CreateDraftInput): Promise<CreatedDraft> {
      await record({ op: "createDraft", status: "draft", input: structuredClone(input) });
      const categories = split(input.categories, "category");
      const tags = split(input.tags, "tag");
      const entry: FakeEntry = {
        entryId: `entry-${++entryCounter}`,
        collection: input.collection,
        slug: input.slug,
        status: "draft",
        scheduledAt: null,
        data: structuredClone(input.data),
        rev: nextRev(),
        categories: categories.assigned,
        tags: tags.assigned,
      };
      store.set(entry.entryId, entry);
      return { entryId: entry.entryId, rev: entry.rev, unassigned: [...categories.unassigned, ...tags.unassigned] };
    },

    async updateDraft(input: UpdateDraftInput): Promise<UpdatedDraft> {
      await record({ op: "updateDraft", status: "draft", input: structuredClone(input) });
      const entry = store.get(input.entryId);
      if (!entry || entry.collection !== input.collection) return { outcome: "not_found" };
      if (entry.rev !== input.expectedRev) return { outcome: "conflict" };
      entry.data = structuredClone(input.data);
      entry.rev = nextRev();
      return { outcome: "updated", rev: entry.rev };
    },

    async readEntry(ref: EntryRef): Promise<EntryState> {
      await record({ op: "readEntry", ref: { ...ref } });
      const entry = find(ref);
      if (!entry) return { found: false };
      return { found: true, status: entry.status, scheduledAt: entry.scheduledAt, rev: entry.rev };
    },

    async schedule(ref: EntryRef, at: string): Promise<EntryWrite> {
      await record({ op: "schedule", ref: { ...ref }, at });
      return change(ref, (entry) => {
        entry.scheduledAt = at;
        if (entry.status !== "published") entry.status = "scheduled";
      });
    },

    async clearSchedule(ref: EntryRef): Promise<EntryWrite> {
      await record({ op: "clearSchedule", ref: { ...ref } });
      return change(ref, (entry) => {
        entry.scheduledAt = null;
        if (entry.status !== "published") entry.status = "draft";
      });
    },

    async publish(ref: EntryRef): Promise<EntryWrite> {
      await record({ op: "publish", ref: { ...ref } });
      return change(ref, (entry) => {
        entry.status = "published";
        entry.scheduledAt = null;
      });
    },

    async unpublish(ref: EntryRef): Promise<EntryWrite> {
      await record({ op: "unpublish", ref: { ...ref } });
      return change(ref, (entry) => {
        entry.status = "draft";
        entry.scheduledAt = null;
      });
    },

    entries(collection?: Collection): FakeEntry[] {
      return [...store.values()].filter((e) => collection === undefined || e.collection === collection).map(copy);
    },

    entry(entryId: string): FakeEntry | undefined {
      const entry = store.get(entryId);
      return entry ? copy(entry) : undefined;
    },

    editAsEditor(entryId: string, data: Record<string, unknown>): void {
      const entry = mustGet(entryId);
      entry.data = structuredClone(data);
      entry.rev = nextRev();
    },

    publishAsEditor(entryId: string): void {
      const entry = mustGet(entryId);
      entry.status = "published";
      entry.scheduledAt = null;
      entry.rev = nextRev();
    },

    unpublishAsEditor(entryId: string): void {
      const entry = mustGet(entryId);
      entry.status = "draft";
      entry.scheduledAt = null;
      entry.rev = nextRev();
    },

    deleteAsEditor(entryId: string): void {
      store.delete(entryId);
    },
  };
  return fake;
}
