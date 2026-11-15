// The documents the content server returns. Types only, shared by the app, the store and the CLI.
import type { IngestResponse, Issue, ResearchItem, Source } from "../../../packages/research-contract/src/index";
import type { Stage } from "./stages";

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
}

/** GET /api/items/:id */
export interface ItemDetail {
  item: StoredItem;
  history: HistoryEntry[];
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

/** GET /api/status */
export interface StatusDoc {
  stages: Record<Stage, number>;
  total: number;
}

export interface ErrorDoc {
  error: string;
  issues?: Issue[];
}

export type { IngestResponse };
