// The publisher port: the seam between the content server and EmDash. Types only.
import type { Collection } from "./entry-mapping";

export interface CreateDraftInput {
  collection: Collection;
  slug: string;
  data: Record<string, unknown>;
  categories: string[];
  tags: string[];
}

export interface CreatedDraft {
  entryId: string;
  rev: string;
  /** Names not assigned: no existing term matched, or the terms request failed. */
  unassigned: string[];
}

export interface UpdateDraftInput {
  collection: Collection;
  entryId: string;
  data: Record<string, unknown>;
  /** The `_rev` of the publisher's last write. */
  expectedRev: string;
}

export type UpdatedDraft = { outcome: "updated"; rev: string } | { outcome: "conflict" } | { outcome: "not_found" };

/**
 * Writes draft entries to EmDash. Every write is a draft; this interface cannot publish.
 * Any outcome other than the ones typed here (network error, refusal, a malformed answer) rejects.
 */
export interface DraftPublisher {
  createDraft(input: CreateDraftInput): Promise<CreatedDraft>;
  /** Refused, with the entry untouched, when its `_rev` is no longer `expectedRev`. Never changes the slug or the terms. */
  updateDraft(input: UpdateDraftInput): Promise<UpdatedDraft>;
}

export interface EntryRef {
  collection: Collection;
  entryId: string;
}

export type EntryState =
  | { found: true; status: "draft" | "scheduled" | "published"; scheduledAt: string | null; rev: string }
  | { found: false };

/** A write's outcome: the entry's new `_rev`, or not found. */
export type EntryWrite = { outcome: "done"; rev: string } | { outcome: "not_found" };

/**
 * The publication cycle's side of the port: the draft operations plus reading an entry, mirroring
 * a slot as its schedule, clearing it, publishing and unpublishing. None of them sends content.
 */
export interface Publisher extends DraftPublisher {
  readEntry(ref: EntryRef): Promise<EntryState>;
  schedule(ref: EntryRef, at: string): Promise<EntryWrite>;
  clearSchedule(ref: EntryRef): Promise<EntryWrite>;
  publish(ref: EntryRef): Promise<EntryWrite>;
  unpublish(ref: EntryRef): Promise<EntryWrite>;
}
