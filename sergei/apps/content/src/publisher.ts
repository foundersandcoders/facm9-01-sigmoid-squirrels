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
export interface Publisher {
  createDraft(input: CreateDraftInput): Promise<CreatedDraft>;
  /** Refused, with the entry untouched, when its `_rev` is no longer `expectedRev`. Never changes the slug or the terms. */
  updateDraft(input: UpdateDraftInput): Promise<UpdatedDraft>;
}
