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
  type CheckRunDoc,
  type DraftRunDoc,
  type ErrorDoc,
  type ItemList,
  type StatusDoc,
} from "./api";
import { runChecks } from "./check-run";
import { runDrafts } from "./draft-run";
import { isStage } from "./lifecycle";
import type { Publisher } from "./publisher";
import type { ContentStore, IngestEntry } from "./store";
import type { UrlChecker } from "./url-checker";

export interface AppDeps {
  now?: () => Date;
  newId?: () => string;
  /** How source URLs are asked. Without one, every URL answers an error, so the app never calls the network. */
  checkUrl?: UrlChecker;
  /** Where draft runs write. Without one, `POST /api/drafts` answers 503. */
  publisher?: Publisher;
}

const NO_URL_CHECKER: UrlChecker = async () => ({ error: "No URL checker configured" });
const MAX_REJECTIONS = 10;

const MAX_ACTOR = 64;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 503,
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
  const app = new Hono();

  app.post("/api/checks", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    return c.json<CheckRunDoc>(await runChecks(store, { now, checkUrl, actor }));
  });

  app.post("/api/drafts", async (c) => {
    const actor = actorOf(c.req.header(ACTOR_HEADER));
    if (!deps.publisher) throw new HttpError(503, "No publisher configured: set EMDASH_TOKEN");
    return c.json<DraftRunDoc>(await runDrafts(store, { now, publisher: deps.publisher, actor }));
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
