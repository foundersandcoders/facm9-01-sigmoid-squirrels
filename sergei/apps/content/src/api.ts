// The documents the content server returns. Types only, shared by the app, the store and the CLI.
import type { IngestResponse, Issue, ResearchItem, Source } from "../../../packages/research-contract/src/index";
import type { CheckFailure } from "./checks";
import type { Stage } from "./lifecycle";

/** The request header naming who made a change; recorded as the actor in the audit log. */
export const ACTOR_HEADER = "x-content-actor";
/** The actor recorded when a request names none. */
export const FALLBACK_ACTOR = "unknown";

export interface HistoryEntry {
  at: string;
  actor: string;
  stage: Stage;
  reason: string;
}

export interface StoredItem {
  id: string;
  externalId: string;
  kind: "event" | "news";
  stage: Stage;
  briefId: string;
  createdAt: string;
  updatedAt: string;
  /** The validated item as last sent. */
  research: ResearchItem;
  /** Read from the sources table, in position order. */
  sources: Source[];
  /** The failures of the last check run when the stage is rejected; otherwise empty. */
  failures: CheckFailure[];
}

/** The item's link to its EmDash entry, without the `_rev`. */
export interface PublicationDoc {
  collection: "events" | "news";
  entryId: string;
  state: "draft" | "conflict";
}

/** GET /api/items/:id */
export interface ItemDetail {
  item: StoredItem;
  history: HistoryEntry[];
  /** `null` when the item was never sent to EmDash. */
  publication: PublicationDoc | null;
}

export interface ItemSummary {
  id: string;
  externalId: string;
  kind: "event" | "news";
  title: string;
  stage: Stage;
  updatedAt: string;
}

/** GET /api/items */
export interface ItemList {
  items: ItemSummary[];
}

/** An item now at rejected, with the failures of the run that rejected it. */
export interface Rejection {
  id: string;
  externalId: string;
  title: string;
  rejectedAt: string;
  failures: CheckFailure[];
}

/** GET /api/status */
export interface StatusDoc {
  stages: Record<Stage, number>;
  total: number;
  /** At most 10 items now at rejected, newest first. */
  rejections: Rejection[];
}

export interface CheckResult {
  itemId: string;
  externalId: string;
  stage: "checked" | "rejected";
  failures: CheckFailure[];
}

/** POST /api/checks */
export interface CheckRunDoc {
  results: CheckResult[];
  checked: number;
  rejected: number;
}

export type DraftOutcome = "created" | "updated" | "conflict" | "failed";

export interface DraftResult {
  itemId: string;
  externalId: string;
  outcome: DraftOutcome;
  /** Absent only when a create failed. */
  collection?: "events" | "news";
  entryId?: string;
  /** Only when the outcome is "failed". */
  error?: string;
}

/** POST /api/drafts */
export interface DraftRunDoc {
  results: DraftResult[];
  created: number;
  updated: number;
  conflicts: number;
  failed: number;
}

/** POST /api/briefs */
export interface BriefDoc {
  briefId: string;
}

export interface ErrorDoc {
  error: string;
  issues?: Issue[];
}

export type { IngestResponse };
