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

/** The actor of cycle runs started by the content server's timer. */
export const SCHEDULER_ACTOR = "scheduler";

/** The item's link to its EmDash entry, without the `_rev`. */
export interface PublicationDoc {
  collection: "events" | "news";
  entryId: string;
  state: "draft" | "conflict";
  /** The item's slot as a UTC instant, or null. */
  slot: string | null;
  /** When the content server published the entry, or null. */
  publishedAt: string | null;
  /** An event staged after its deadline. */
  late: boolean;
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

export type DraftOutcome = "created" | "updated" | "conflict" | "skipped" | "failed";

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
  /** Items whose entry the content server published: not sent. */
  skipped: number;
  failed: number;
}

export type CycleAction = "assigned" | "published" | "archived" | "withdrawn" | "failed";

export interface CycleResult {
  itemId: string;
  externalId: string;
  action: CycleAction;
  /** The slot as a UTC instant, for assigned and published. */
  slot?: string;
  /** For events. */
  late?: boolean;
  /** The mirror call failed; the assignment holds. */
  mirror?: "failed";
  error?: string;
  reason?: string;
}

/** POST /api/cycle */
export interface CycleRunDoc {
  results: CycleResult[];
  assigned: number;
  published: number;
  archived: number;
  withdrawn: number;
  failed: number;
}

/** POST /api/items/:id/publish */
export interface PublishNowDoc {
  itemId: string;
  externalId: string;
  stage: "published";
  collection: "events" | "news";
  entryId: string;
}

/** POST /api/items/:id/slot */
export interface MoveSlotDoc {
  itemId: string;
  externalId: string;
  stage: "scheduled";
  slot: string;
  /** The slot as wall time in the region's zone with its offset. */
  local: string;
}

export interface CalendarItem {
  itemId: string;
  externalId: string;
  title: string;
  stage: "scheduled" | "published" | "staged";
  late: boolean;
}

export interface CalendarSlot {
  kind: "event" | "news";
  at: string;
  local: string;
  /** Null for a slot that is not a configured news slot. */
  capacity: number | null;
  items: CalendarItem[];
}

/** GET /api/calendar */
export interface CalendarDoc {
  timeZone: string;
  from: string;
  to: string;
  slots: CalendarSlot[];
  /** Staged items waiting for a cycle run. */
  unscheduled: CalendarItem[];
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
