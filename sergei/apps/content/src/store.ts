/**
 * The content store: items, their sources and the audit log in DuckDB.
 *
 * The content server is the only writer. Every ingest rule that needs stored data (resend, duplicate,
 * changed kind, repeated externalId, unchanged resend, audit entries) lives in `ingest`, which runs
 * as one transaction. There is no way to write the audit log except as part of a change to an item.
 * Every stage write (`moveItem`, `recordDraft`, the resend path in `ingest`) asks the lifecycle first.
 * Links to EmDash entries live in `publications`; only `recordDraft` writes them.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import type {
  IngestResult,
  Issue,
  ResearchBrief,
  ResearchItem,
  Source,
} from "../../../packages/research-contract/src/index";
import type { HistoryEntry, ItemDetail, ItemSummary, Rejection } from "./api";
import type { CheckFailure } from "./checks";
import { dedupeKey } from "./dedupe-key";
import type { Collection } from "./entry-mapping";
import { decideMove, STAGES, type Stage } from "./lifecycle";

// Later columns: append `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ...;` lines (migrates in place).
const SCHEMA = `
CREATE SEQUENCE IF NOT EXISTS item_event_seq;
CREATE TABLE IF NOT EXISTS items (
  id VARCHAR PRIMARY KEY,
  external_id VARCHAR NOT NULL UNIQUE,
  kind VARCHAR NOT NULL,
  stage VARCHAR NOT NULL,
  brief_id VARCHAR NOT NULL,
  region_slug VARCHAR NOT NULL,
  title VARCHAR NOT NULL,
  dedupe_key VARCHAR NOT NULL,
  item JSON NOT NULL,
  created_at VARCHAR NOT NULL,
  updated_at VARCHAR NOT NULL
);
CREATE TABLE IF NOT EXISTS sources (
  item_id VARCHAR NOT NULL,
  position INTEGER NOT NULL,
  url VARCHAR NOT NULL,
  title VARCHAR NOT NULL,
  publisher VARCHAR NOT NULL,
  retrieved_at VARCHAR NOT NULL,
  excerpt VARCHAR NOT NULL
);
CREATE TABLE IF NOT EXISTS item_events (
  id BIGINT PRIMARY KEY DEFAULT nextval('item_event_seq'),
  item_id VARCHAR NOT NULL,
  "at" VARCHAR NOT NULL,
  actor VARCHAR NOT NULL,
  stage VARCHAR NOT NULL,
  reason VARCHAR NOT NULL
);
ALTER TABLE items ADD COLUMN IF NOT EXISTS failures JSON;
CREATE TABLE IF NOT EXISTS briefs (
  brief_id VARCHAR NOT NULL,
  brief JSON NOT NULL,
  stored_at VARCHAR NOT NULL
);
CREATE TABLE IF NOT EXISTS publications (
  item_id VARCHAR NOT NULL,
  collection VARCHAR NOT NULL,
  entry_id VARCHAR NOT NULL,
  rev VARCHAR NOT NULL,
  state VARCHAR NOT NULL,
  slot VARCHAR,
  written_at VARCHAR NOT NULL
);
`;

const REPEATED_IN_BATCH: Issue = { path: "externalId", message: "Repeated in this batch" };
const KIND_CHANGED: Issue = { path: "kind", message: "Cannot change the kind of a stored item" };

export interface IngestEntry {
  index: number;
  item: ResearchItem;
}

export interface IngestContext {
  briefId: string;
  actor: string;
  at: string;
  newId: () => string;
}

/** A move of one item to another stage, recorded in the audit log. */
export interface MoveRequest {
  to: Stage;
  actor: string;
  at: string;
  reason: string;
  /** Stored only when `to` is "rejected"; any other move clears them. */
  failures?: CheckFailure[];
  /** Refuse unless the item's updatedAt still equals this. */
  ifUnchangedSince?: string;
}

export type MoveResult = { ok: true } | { ok: false; message: string };

/** An item at received with what a check run needs to judge it. */
export interface CheckCandidate {
  id: string;
  externalId: string;
  briefId: string;
  updatedAt: string;
  research: ResearchItem;
  /** The registered brief, or none. */
  brief: ResearchBrief | undefined;
}

export type LinkState = "draft" | "conflict";

/** What the store keeps about an item's EmDash entry: the `_rev` is that of the publisher's last write. */
export interface Link {
  collection: Collection;
  entryId: string;
  rev: string;
  state: LinkState;
}

/** An item at checked with what a draft run needs: its content and its link, if any. */
export interface DraftCandidate {
  id: string;
  externalId: string;
  updatedAt: string;
  research: ResearchItem;
  link: Link | undefined;
}

type Row = Record<string, unknown>;
type Param = string | number | boolean | null;

/** JSON text with object keys sorted at every level, so equal items give equal text. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Row).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, sortKeys(v)]));
  }
  return value;
}

function failuresOf(row: Row): CheckFailure[] {
  if (row.stage !== "rejected" || row.failures === null || row.failures === undefined) return [];
  return JSON.parse(String(row.failures)) as CheckFailure[];
}

function summaryOf(row: Row): ItemSummary {
  return {
    id: String(row.id),
    externalId: String(row.external_id),
    kind: row.kind as ItemSummary["kind"],
    title: String(row.title),
    stage: row.stage as Stage,
    updatedAt: String(row.updated_at),
  };
}

export class ContentStore {
  /**
   * One connection: statements wait their turn in a queue, so concurrent requests never interleave.
   * A transaction holds the turn until it ends; statements inside it (tracked by AsyncLocalStorage)
   * run straight through.
   */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly inTx = new AsyncLocalStorage<true>();

  private constructor(
    private readonly instance: DuckDBInstance,
    private readonly conn: DuckDBConnection,
  ) {}

  /** `path` is a DuckDB file, or ":memory:". Runs the schema, which may already be there. */
  static async open(path: string): Promise<ContentStore> {
    const instance = await DuckDBInstance.create(path);
    const conn = await instance.connect();
    await conn.run(SCHEMA);
    return new ContentStore(instance, conn);
  }

  close(): void {
    this.conn.closeSync();
    this.instance.closeSync();
  }

  // Helpers are #private so the prototype carries only the public interface.
  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inTx.getStore()) return fn();
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  #all(sql: string, params: Param[] = []): Promise<Row[]> {
    return this.#exclusive(async () => (await this.conn.runAndReadAll(sql, params)).getRowObjectsJson() as Row[]);
  }

  #exec(sql: string, params: Param[] = []): Promise<void> {
    return this.#exclusive(async () => void (await this.conn.run(sql, params)));
  }

  #tx<T>(fn: () => Promise<T>): Promise<T> {
    return this.#exclusive(() =>
      this.inTx.run(true, async () => {
        await this.conn.run("BEGIN TRANSACTION");
        try {
          const out = await fn();
          await this.conn.run("COMMIT");
          return out;
        } catch (err) {
          await this.conn.run("ROLLBACK");
          throw err;
        }
      }),
    );
  }

  /** One result per entry, in the same order. One transaction: if anything throws, nothing is stored. */
  ingest(entries: IngestEntry[], ctx: IngestContext): Promise<IngestResult[]> {
    return this.#tx(async () => {
      const seen = new Set<string>();
      const results: IngestResult[] = [];
      for (const { index, item } of entries) {
        const { externalId } = item;
        if (seen.has(externalId)) {
          results.push({ index, status: "invalid", externalId, issues: [REPEATED_IN_BATCH] });
          continue;
        }
        seen.add(externalId);

        const key = dedupeKey(item);
        const [existing] = await this.#all(
          "SELECT id, kind, stage, CAST(item AS VARCHAR) AS item FROM items WHERE external_id = ?",
          [externalId],
        );
        if (existing && existing.kind !== item.kind) {
          results.push({ index, status: "invalid", externalId, issues: [KIND_CHANGED] });
          continue;
        }

        const existingId = existing ? String(existing.id) : null;
        const [match] = await this.#all("SELECT id FROM items WHERE dedupe_key = ? AND id IS DISTINCT FROM ? ORDER BY id LIMIT 1", [
          key,
          existingId,
        ]);
        if (match) {
          results.push({ index, status: "duplicate", externalId, duplicateOf: String(match.id) });
          continue;
        }

        const text = canonicalJson(item);
        if (existingId) {
          if (canonicalJson(JSON.parse(String(existing?.item))) !== text) {
            // A changed resend goes back through the checks, unless the lifecycle refuses (withdrawn).
            const current = existing?.stage as Stage;
            const back = current === "received" || decideMove(current, "received").ok;
            const stage: Stage = back ? "received" : current;
            const reason = back ? `Resent in brief ${ctx.briefId}` : `Resent in brief ${ctx.briefId}; stays ${current}`;
            await this.#exec(
              `UPDATE items SET brief_id = ?, region_slug = ?, title = ?, dedupe_key = ?, item = ?::JSON,
                 updated_at = ?, stage = ?, failures = NULL WHERE id = ?`,
              [ctx.briefId, item.regionSlug, item.title, key, text, ctx.at, stage, existingId],
            );
            await this.#exec("DELETE FROM sources WHERE item_id = ?", [existingId]);
            await this.#insertSources(existingId, item.sources);
            await this.#audit(existingId, ctx.at, ctx.actor, stage, reason);
          }
          results.push({ index, status: "accepted", outcome: "updated", externalId, itemId: existingId });
          continue;
        }

        const id = ctx.newId();
        await this.#exec(
          `INSERT INTO items (id, external_id, kind, stage, brief_id, region_slug, title, dedupe_key, item, created_at, updated_at)
           VALUES (?, ?, ?, 'received', ?, ?, ?, ?, ?::JSON, ?, ?)`,
          [id, externalId, item.kind, ctx.briefId, item.regionSlug, item.title, key, text, ctx.at, ctx.at],
        );
        await this.#insertSources(id, item.sources);
        await this.#audit(id, ctx.at, ctx.actor, "received", `Received in brief ${ctx.briefId}`);
        results.push({ index, status: "accepted", outcome: "created", externalId, itemId: id });
      }
      return results;
    });
  }

  async #insertSources(itemId: string, sources: Source[]): Promise<void> {
    for (const [position, s] of sources.entries()) {
      await this.#exec(
        "INSERT INTO sources (item_id, position, url, title, publisher, retrieved_at, excerpt) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [itemId, position, s.url, s.title, s.publisher, s.retrievedAt, s.excerpt],
      );
    }
  }

  async #audit(itemId: string, at: string, actor: string, stage: Stage, reason: string): Promise<void> {
    await this.#exec(`INSERT INTO item_events (item_id, "at", actor, stage, reason) VALUES (?, ?, ?, ?, ?)`, [
      itemId,
      at,
      actor,
      stage,
      reason,
    ]);
  }

  /**
   * Moves one item to another stage and records it, in one transaction. Refused, with nothing
   * written, for an unknown id, an item changed since `ifUnchangedSince`, or a move the lifecycle
   * does not allow.
   */
  moveItem(id: string, move: MoveRequest): Promise<MoveResult> {
    return this.#tx(() => this.#move(id, move));
  }

  /** The one stage write for moves; runs inside a transaction. */
  async #move(id: string, move: MoveRequest): Promise<MoveResult> {
    const [row] = await this.#all("SELECT stage, updated_at FROM items WHERE id = ?", [id]);
    if (!row) return { ok: false, message: `Item "${id}" not found` };
    if (move.ifUnchangedSince !== undefined && String(row.updated_at) !== move.ifUnchangedSince) {
      return { ok: false, message: `Item "${id}" changed since it was read` };
    }
    const decision = decideMove(row.stage as Stage, move.to);
    if (!decision.ok) return decision;
    const failures = move.to === "rejected" ? JSON.stringify(move.failures ?? []) : null;
    await this.#exec("UPDATE items SET stage = ?, failures = CAST(? AS JSON), updated_at = ? WHERE id = ?", [
      move.to,
      failures,
      move.at,
      id,
    ]);
    await this.#audit(id, move.at, move.actor, move.to, move.reason);
    return { ok: true };
  }

  /**
   * One transaction: stores the item's link (replacing any it had), then applies the move as
   * `moveItem` does. A refused move is returned as `{ ok: false }` and the link stays stored.
   * An unknown item id writes nothing.
   */
  recordDraft(itemId: string, link: Link, move: MoveRequest): Promise<MoveResult> {
    return this.#tx(async (): Promise<MoveResult> => {
      const [row] = await this.#all("SELECT id FROM items WHERE id = ?", [itemId]);
      if (!row) return { ok: false, message: `Item "${itemId}" not found` };
      await this.#exec("DELETE FROM publications WHERE item_id = ?", [itemId]);
      await this.#exec(
        "INSERT INTO publications (item_id, collection, entry_id, rev, state, written_at) VALUES (?, ?, ?, ?, ?, ?)",
        [itemId, link.collection, link.entryId, link.rev, link.state, move.at],
      );
      return this.#move(itemId, move);
    });
  }

  /** Items at checked (oldest updatedAt first, then id), each with its link or none. */
  async draftWork(): Promise<DraftCandidate[]> {
    const rows = await this.#all(
      `SELECT i.id, i.external_id, i.updated_at, CAST(i.item AS VARCHAR) AS item,
         p.collection, p.entry_id, p.rev, p.state
       FROM items i LEFT JOIN publications p ON p.item_id = i.id
       WHERE i.stage = 'checked' ORDER BY i.updated_at, i.id`,
    );
    return rows.map(
      (row): DraftCandidate => ({
        id: String(row.id),
        externalId: String(row.external_id),
        updatedAt: String(row.updated_at),
        research: JSON.parse(String(row.item)) as ResearchItem,
        link:
          row.entry_id === null || row.entry_id === undefined
            ? undefined
            : {
                collection: row.collection as Collection,
                entryId: String(row.entry_id),
                rev: String(row.rev),
                state: row.state as LinkState,
              },
      }),
    );
  }

  /** Items at received (oldest updatedAt first, then id), each with its registered brief, and the published dedupe keys. */
  checkWork(): Promise<{ items: CheckCandidate[]; publishedKeys: string[] }> {
    return this.#tx(async () => {
      const rows = await this.#all(
        `SELECT i.id, i.external_id, i.brief_id, i.updated_at, CAST(i.item AS VARCHAR) AS item, CAST(b.brief AS VARCHAR) AS brief
         FROM items i LEFT JOIN briefs b ON b.brief_id = i.brief_id
         WHERE i.stage = 'received' ORDER BY i.updated_at, i.id`,
      );
      const published = await this.#all("SELECT dedupe_key FROM items WHERE stage = 'published'");
      return {
        items: rows.map(
          (row): CheckCandidate => ({
            id: String(row.id),
            externalId: String(row.external_id),
            briefId: String(row.brief_id),
            updatedAt: String(row.updated_at),
            research: JSON.parse(String(row.item)) as ResearchItem,
            brief: row.brief === null || row.brief === undefined ? undefined : (JSON.parse(String(row.brief)) as ResearchBrief),
          }),
        ),
        publishedKeys: published.map((row) => String(row.dedupe_key)),
      };
    });
  }

  /** Stores a registered brief, replacing one with the same briefId. */
  saveBrief(brief: ResearchBrief, at: string): Promise<void> {
    return this.#tx(async () => {
      await this.#exec("DELETE FROM briefs WHERE brief_id = ?", [brief.briefId]);
      await this.#exec("INSERT INTO briefs (brief_id, brief, stored_at) VALUES (?, ?::JSON, ?)", [
        brief.briefId,
        canonicalJson(brief),
        at,
      ]);
    });
  }

  /** Items now at rejected, newest first, then id. */
  async latestRejections(limit: number): Promise<Rejection[]> {
    const rows = await this.#all(
      `SELECT id, external_id, title, stage, updated_at, CAST(failures AS VARCHAR) AS failures
       FROM items WHERE stage = 'rejected' ORDER BY updated_at DESC, id LIMIT ?`,
      [limit],
    );
    return rows.map((row) => ({
      id: String(row.id),
      externalId: String(row.external_id),
      title: String(row.title),
      rejectedAt: String(row.updated_at),
      failures: failuresOf(row),
    }));
  }

  async getItem(id: string): Promise<ItemDetail | undefined> {
    const [row] = await this.#all(
      `SELECT id, external_id, kind, stage, brief_id, created_at, updated_at, CAST(item AS VARCHAR) AS item,
         CAST(failures AS VARCHAR) AS failures
       FROM items WHERE id = ?`,
      [id],
    );
    if (!row) return undefined;
    const sources = await this.#all(
      "SELECT url, title, publisher, retrieved_at, excerpt FROM sources WHERE item_id = ? ORDER BY position",
      [id],
    );
    const events = await this.#all('SELECT "at", actor, stage, reason FROM item_events WHERE item_id = ? ORDER BY id', [id]);
    const [link] = await this.#all("SELECT collection, entry_id, state FROM publications WHERE item_id = ?", [id]);
    return {
      item: {
        id: String(row.id),
        externalId: String(row.external_id),
        kind: row.kind as "event" | "news",
        stage: row.stage as Stage,
        briefId: String(row.brief_id),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        research: JSON.parse(String(row.item)) as ResearchItem,
        sources: sources.map((s) => ({
          url: String(s.url),
          title: String(s.title),
          publisher: String(s.publisher),
          retrievedAt: String(s.retrieved_at),
          excerpt: String(s.excerpt),
        })),
        failures: failuresOf(row),
      },
      history: events.map(
        (e): HistoryEntry => ({ at: String(e.at), actor: String(e.actor), stage: e.stage as Stage, reason: String(e.reason) }),
      ),
      publication: link
        ? { collection: link.collection as Collection, entryId: String(link.entry_id), state: link.state as LinkState }
        : null,
    };
  }

  /** Newest `updatedAt` first, then `id`. */
  async listItems(filter: { stage?: Stage; limit: number }): Promise<ItemSummary[]> {
    const where = filter.stage ? "WHERE stage = ?" : "";
    const params: Param[] = filter.stage ? [filter.stage, filter.limit] : [filter.limit];
    const rows = await this.#all(
      `SELECT id, external_id, kind, title, stage, updated_at FROM items ${where} ORDER BY updated_at DESC, id LIMIT ?`,
      params,
    );
    return rows.map(summaryOf);
  }

  async countByStage(): Promise<Record<Stage, number>> {
    const rows = await this.#all("SELECT stage, CAST(count(*) AS INTEGER) AS n FROM items GROUP BY stage");
    const counts = Object.fromEntries(STAGES.map((stage) => [stage, 0])) as Record<Stage, number>;
    for (const row of rows) {
      const stage = row.stage as Stage;
      if (stage in counts) counts[stage] = Number(row.n);
    }
    return counts;
  }
}
