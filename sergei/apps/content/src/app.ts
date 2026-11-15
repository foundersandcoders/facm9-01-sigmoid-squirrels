/**
 * The content server's HTTP interface: input checks, per-item contract parsing, status codes and
 * `{ "error": ... }` answers. Every rule that needs stored data lives in the store.
 */
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import {
  parseBatchEnvelope,
  parseResearchBrief,
  parseResearchItem,
  SCHEMA_VERSION,
  type IngestResponse,
  type IngestResult,
} from "../../../packages/research-contract/src/index";
import {
  ACTOR_HEADER,
  FALLBACK_ACTOR,
  type BriefDoc,
  type CalendarDoc,
  type CheckRunDoc,
  type CycleRunDoc,
  type DraftRunDoc,
  type ErrorDoc,
  type ItemList,
  type MoveSlotDoc,
  type PublishNowDoc,
  type StatusDoc,
} from "./api";
import { runChecks } from "./check-run";
import { runDrafts } from "./draft-run";
import { isStage } from "./lifecycle";
import { createCycle, readCalendar, type ActionOutcome } from "./publication-cycle";
import type { Publisher } from "./publisher";
import { DEFAULT_SLOT_CONFIG, type SlotConfig } from "./slot-calendar";
import type { ContentStore, IngestEntry } from "./store";
import type { UrlChecker } from "./url-checker";

export interface AppDeps {
  now?: () => Date;
  newId?: () => string;
  /** How source URLs are asked. Without one, every URL answers an error, so the app never calls the network. */
  checkUrl?: UrlChecker;
  /** Where draft runs and the publication cycle write. Without one, those routes answer 503. */
  publisher?: Publisher;
  /** The slots per kind (default `DEFAULT_SLOT_CONFIG`). */
  slots?: SlotConfig;
  /** The region's time zone (default "UTC"). */
  timeZone?: string;
}

const NO_PUBLISHER = "No publisher configured: set EMDASH_TOKEN";
const DAY_MS = 24 * 3600 * 1000;
const DEFAULT_CALENDAR_DAYS = 7;
const MAX_CALENDAR_DAYS = 31;
/** ISO 8601 date-time with seconds and `Z` or an offset. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function instantOf(raw: unknown, name: string): Date {
  const value = typeof raw === "string" && INSTANT.test(raw) ? new Date(raw) : undefined;
  if (!value || Number.isNaN(value.getTime())) {
    throw new HttpError(400, `${name} must be an ISO 8601 date-time with seconds and Z or an offset`);
  }
  return value;
}

const STATUS_FOR = { not_found: 404, stage: 409, withdrawn: 409, full: 409, invalid: 400, publisher: 502 } as const;

function unwrap<T>(outcome: ActionOutcome<T>): T {
  if (!outcome.ok) throw new HttpError(STATUS_FOR[outcome.why], outcome.message);
  return outcome.doc;
}

const NO_URL_CHECKER: UrlChecker = async () => ({ error: "No URL checker configured" });
const MAX_REJECTIONS = 10;

const MAX_ACTOR = 64;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}

/** The trimmed actor header, or `unknown` when it is absent. Empty or too long is a 400. */
function actorOf(header: string | undefined): string {
  if (header === undefined) return FALLBACK_ACTOR;
  const actor = header.trim();
  if (actor === "") throw new HttpError(400, `${ACTOR_HEADER} must not be empty`);
  if (actor.length > MAX_ACTOR) throw new HttpError(400, `${ACTOR_HEADER} must be at most ${MAX_ACTOR} characters`);
  return actor;
}

function limitOf(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_LIMIT;
  const limit = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new HttpError(400, `limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }
  return limit;
}

/** The raw item's externalId, when it is an object with a non-empty string there. */
function rawExternalId(raw: unknown): string | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const value = (raw as Record<string, unknown>).externalId;
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function createApp(store: ContentStore, deps: AppDeps = {}): Hono {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  const checkUrl = deps.checkUrl ?? NO_URL_CHECKER;
  const slots = deps.slots ?? DEFAULT_SLOT_CONFIG;
  const timeZone = deps.timeZone ?? "UTC";
  const cycle = deps.publisher ? createCycle(store, { now, publisher: deps.publisher, slots, timeZone }) : undefined;
  const needCycle = () => {
    if (!cycle) throw new HttpError(503, NO_PUBLISHER);
    return cycle;
  };
  const app = new Hono();

  app.post("/api/checks", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    return c.json<CheckRunDoc>(await runChecks(store, { now, checkUrl, actor }));
  });

  app.post("/api/drafts", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    if (!deps.publisher) throw new HttpError(503, NO_PUBLISHER);
    return c.json<DraftRunDoc>(await runDrafts(store, { now, publisher: deps.publisher, actor }));
  });

  app.post("/api/cycle", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    return c.json<CycleRunDoc>(await needCycle().run(actor));
  });

  app.post("/api/items/:id/publish", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    return c.json<PublishNowDoc>(unwrap(await needCycle().publishNow(c.req.param("id"), actor)));
  });

  app.post("/api/items/:id/slot", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    const active = needCycle();
    let input: unknown;
    try {
      input = JSON.parse(await c.req.text());
    } catch {
      throw new HttpError(400, "Body is not JSON");
    }
    const raw = input !== null && typeof input === "object" ? (input as Record<string, unknown>).at : undefined;
    const at = instantOf(raw, "at");
    return c.json<MoveSlotDoc>(unwrap(await active.moveToSlot(c.req.param("id"), at, actor)));
  });

  app.get("/api/calendar", async (c) => {
    actorOf(c.req.header(ACTOR_HEADER));
    const rawFrom = c.req.query("from");
    const rawTo = c.req.query("to");
    const from = rawFrom === undefined ? now() : instantOf(rawFrom, "from");
    const to = rawTo === undefined ? new Date(from.getTime() + DEFAULT_CALENDAR_DAYS * DAY_MS) : instantOf(rawTo, "to");
    if (to.getTime() <= from.getTime()) throw new HttpError(400, "to must be after from");
    if (to.getTime() - from.getTime() > MAX_CALENDAR_DAYS * DAY_MS) {
      throw new HttpError(400, `The range must be at most ${MAX_CALENDAR_DAYS} days`);
    }
    return c.json<CalendarDoc>(await readCalendar(store, { slots, timeZone }, from, to));
  });

  app.post("/api/briefs", async (c) => {
    actorOf(c.req.header(ACTOR_HEADER));
    let input: unknown;
    try {
      input = JSON.parse(await c.req.text());
    } catch {
      return c.json<ErrorDoc>({ error: "Body is not JSON" }, 400);
    }
    const parsed = parseResearchBrief(input);
    if (!parsed.ok) return c.json<ErrorDoc>({ error: "Invalid brief", issues: parsed.issues }, 400);
    await store.saveBrief(parsed.value, now().toISOString());
    return c.json<BriefDoc>({ briefId: parsed.value.briefId });
  });

  app.post("/api/batches", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    let input: unknown;
    try {
      input = JSON.parse(await c.req.text());
    } catch {
      return c.json<ErrorDoc>({ error: "Body is not JSON" }, 400);
    }
    const envelope = parseBatchEnvelope(input);
    if (!envelope.ok) return c.json<ErrorDoc>({ error: "Invalid batch", issues: envelope.issues }, 400);
    const { briefId, items } = envelope.value;

    const invalid: IngestResult[] = [];
    const entries: IngestEntry[] = [];
    items.forEach((raw, index) => {
      const parsed = parseResearchItem(raw);
      if (parsed.ok) {
        entries.push({ index, item: parsed.value });
        return;
      }
      const externalId = rawExternalId(raw);
      invalid.push({ index, status: "invalid", ...(externalId ? { externalId } : {}), issues: parsed.issues });
    });

    const stored = await store.ingest(entries, { briefId, actor, at: now().toISOString(), newId });
    // A changed resend takes an item off its slot: clear its EmDash schedule now, not at the next run.
    if (cycle) await cycle.clearStaleMirrors();
    const results = [...invalid, ...stored].sort((a, b) => a.index - b.index);
    return c.json<IngestResponse>({ schemaVersion: SCHEMA_VERSION, briefId, results });
  });

  app.get("/api/items/:id", async (c) => {
    actorOf(c.req.header(ACTOR_HEADER));
    const detail = await store.getItem(c.req.param("id"));
    if (!detail) throw new HttpError(404, "Item not found");
    return c.json(detail);
  });

  app.get("/api/items", async (c) => {
    actorOf(c.req.header(ACTOR_HEADER));
    const stage = c.req.query("stage");
    if (stage !== undefined && !isStage(stage)) throw new HttpError(400, `Unknown stage "${stage}"`);
    const limit = limitOf(c.req.query("limit"));
    const items = await store.listItems({ ...(stage ? { stage } : {}), limit });
    return c.json<ItemList>({ items });
  });

  app.get("/api/status", async (c) => {
    actorOf(c.req.header(ACTOR_HEADER));
    const stages = await store.countByStage();
    const total = Object.values(stages).reduce((sum, n) => sum + n, 0);
    const rejections = await store.latestRejections(MAX_REJECTIONS);
    return c.json<StatusDoc>({ stages, total, rejections });
  });

  app.notFound((c) => c.json<ErrorDoc>({ error: "Not found" }, 404));
  app.onError((error, c) => {
    if (error instanceof HttpError) return c.json<ErrorDoc>({ error: error.message }, error.status);
    return c.json<ErrorDoc>({ error: error.message || "Internal error" }, 500);
  });

  return app;
}
