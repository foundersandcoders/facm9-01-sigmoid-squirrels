# Issue 6 tasks: CP-03 content server

Solution: `docs/designs/issue-6-solution.md`. Spec: `specs/content-platform.md`, "Content store" and "Interfaces". Terms: `GLOSSARY.md`, section "Content store" (written in this phase; keep it in the change).

Criterion numbers (C1 to C29) refer to the solution doc's acceptance criteria.

## Decisions already made (do not reopen)

| Point | Decision |
| --- | --- |
| Event start date in the dedupe key | The first ten characters of `startsAt`, as written. No region configuration in the content server |
| Scope of `externalId` | Unique across the whole store |
| Resend with identical content | Answer `accepted` / `updated`, write nothing, add no audit entry |
| Resend that changes `kind` | `invalid`, one issue at path `kind`; the stored item is unchanged |
| `content ingest` exit code | 0 when no item is `invalid`, 2 when any is. The result is still printed. Duplicates do not fail it |
| Tables | Only `items`, `sources`, `item_events`. `briefId` is stored unchecked |
| Audit log | Only changes to stored items. Duplicates and invalid items are not logged |

## Design

### Modules and seams

A new workspace member `apps/content/` (package name `content`). Four **modules**:

| Module | File | Interface | Depth |
| --- | --- | --- | --- |
| Dedupe key | `src/dedupe-key.ts` | `dedupeKey(item: ResearchItem): string` | Pure. Hides text normalisation and URL canonicalisation |
| Store | `src/store.ts` | `ContentStore.open`, `ingest`, `getItem`, `listItems`, `countByStage`, `close` | Deep. Hides DuckDB, SQL, the statement queue, the transaction, the schema, and every ingest rule that needs stored data (resend, duplicate, changed kind, repeated `externalId`, unchanged resend, audit entries) |
| App | `src/app.ts` | `createApp(store, deps): Hono` | The HTTP **interface**: input validation, per-item contract parsing, status codes, `{ "error": ... }` |
| CLI | `src/cli.ts` | `runCli(argv, io): Promise<number>` | Pure function; all I/O is injected |

Plus two thin entry files with no logic worth a test of their own beyond C28: `src/server.ts` (`startServer`) and `src/main.ts` / `src/bin.ts` (read the environment, call in).

**Seams** the tests go at, highest first:

1. **The HTTP interface of the app**, in process: `createApp(store, deps).request(...)` over `ContentStore.open(":memory:")`. This is the main test surface (C1 to C17, C19 to C22). Tests read only HTTP answers. No test queries DuckDB or calls a store method other than `open` and `close`.
2. **`runCli(argv, io)`**, with `io.fetch` routed to the in-process app and `io.readFile` returning fixture text (C23 to C27).
3. **`dedupeKey(item)`**, table-driven, for the normalisation cases (C5, C6).

Dependency categories (DEEPENING.md):

- DuckDB is **local-substitutable**: `:memory:` is the stand-in. So the store has no port and no fake **adapter**; the seam between app and store is internal to the member, and tests cross the app's HTTP interface with the real store behind it.
- The clock and the id source are in-process dependencies that vary between production and test (two adapters each: real and fixed), so they are injected through `createApp`'s `deps`.
- The CLI's network and file system are injected through `ContentIo` (two adapters: Node's, and the test's in-process ones), as `cli/factory.ts` does with `CliIo`.

The content server imports nothing from the factory's `server/`, `shared/`, `cli/` or `src/`. It imports `@content-platform/research-contract` only.

### Choices compared

| Choice | Taken | Rejected | Why |
| --- | --- | --- | --- |
| Where the ingest rules live | Inside `store.ingest`, in one transaction | An ingest module in the app calling store primitives (`findByExternalId`, `findByDedupeKey`, `insertItem`, `updateItem`, `appendEvent`, `transaction`) | Depth and locality. The rejected shape gives the store a wide interface, exposes a way to write audit entries (against C17) and lets a caller forget the transaction (C19). With `ingest` the audit log cannot be written except as part of a change |
| What `store.ingest` receives | Only the items that passed `parseResearchItem`, each with its batch `index`; it returns one `IngestResult` per entry | The raw envelope, with the store parsing items | The store stays free of HTTP and parse concerns; the app merges the store's results with the `invalid` ones by `index` |
| Clock and id source | `createApp` deps, passed into `store.ingest` per call (`at`, `newId`) | Given to the store at `open` | The store keeps no ambient time; C19 injects a throwing `newId` through the same seam the app tests already use |
| Times in DuckDB | `VARCHAR` holding `Date.toISOString()` (UTC, fixed width) | `TIMESTAMPTZ` | The value read back is the value written, with no formatting step; fixed-width UTC text sorts in time order. A later ticket can cast it |
| Unchanged-resend comparison | Canonical JSON text of the validated item (keys sorted recursively) compared with the stored text | Field-by-field compare; a content hash column | One helper, and the stored text is also the "raw JSON" the spec asks for |
| Indexes | `items.id` primary key, `items.external_id` unique. No index on `dedupe_key`, no key on `sources` | An index on `dedupe_key`; primary key `(item_id, position)` on `sources` | DuckDB checks index constraints eagerly inside a transaction: deleting and re-inserting the same key (which a resend does to `sources`) raises a false violation, and an update of an indexed column is a delete plus insert. A scan on `dedupe_key` is enough at this size. This departs from the solution doc's "indexed column" in wording only; behaviour is the same |
| Actor header | The content server's own `x-content-actor` | Importing the factory's `shared/actor` | The member shares no code with the factory |
| Test file layout | `apps/content/src/*.test.ts` | A `test/` folder | The root vitest include already covers `apps/*/{src,scripts}`; no root config change |
| Server start | `startServer(options)` returning `{ port, address, close }` | Top-level `serve` in the entry file, as `server/index.ts` | C28 needs to start it on a free port and close it |

No ADR. None of these passes all three tests: the store-wide `externalId` and the written-date dedupe key are recorded in the solution doc and can be recomputed from the stored JSON; the rest are cheap to change behind the store's interface.

### Interfaces

`src/stages.ts`

```ts
export const STAGES = ["received", "checked", "staged", "scheduled", "published", "rejected", "withdrawn"] as const;
export type Stage = (typeof STAGES)[number];
```

`src/api.ts` (documents the app returns; types only, shared by app, store and CLI)

```ts
import type { IngestResponse, Issue, ResearchItem, Source } from "@content-platform/research-contract";

export const ACTOR_HEADER = "x-content-actor";
export const FALLBACK_ACTOR = "unknown";

export interface HistoryEntry { at: string; actor: string; stage: Stage; reason: string }
export interface StoredItem {
  id: string; externalId: string; kind: "event" | "news"; stage: Stage; briefId: string;
  createdAt: string; updatedAt: string;
  research: ResearchItem;      // the validated item as last sent
  sources: Source[];           // read from the sources table, in position order
}
export interface ItemDetail { item: StoredItem; history: HistoryEntry[] }      // GET /api/items/:id
export interface ItemSummary { id: string; externalId: string; kind: "event" | "news"; title: string; stage: Stage; updatedAt: string }
export interface ItemList { items: ItemSummary[] }                             // GET /api/items
export interface StatusDoc { stages: Record<Stage, number>; total: number }    // GET /api/status
export interface ErrorDoc { error: string; issues?: Issue[] }
export type { IngestResponse };
```

`src/dedupe-key.ts`

```ts
export function dedupeKey(item: ResearchItem): string;
```

`src/store.ts`

```ts
export interface IngestEntry { index: number; item: ResearchItem }
export interface IngestContext { briefId: string; actor: string; at: string; newId: () => string }

export class ContentStore {
  static open(path: string): Promise<ContentStore>;          // ":memory:" or a file; runs the schema statements
  ingest(entries: IngestEntry[], ctx: IngestContext): Promise<IngestResult[]>;  // one result per entry, same order
  getItem(id: string): Promise<ItemDetail | undefined>;
  listItems(filter: { stage?: Stage; limit: number }): Promise<ItemSummary[]>;
  countByStage(): Promise<Record<Stage, number>>;
  close(): void;
}
```

Facts that are part of the store's interface:

- `ingest` is one transaction. If anything throws, nothing from the call is stored and the error is rethrown.
- Calls are serialised; two concurrent `ingest` calls never interleave.
- There is no method that changes or deletes an audit entry, and none that runs SQL (C17). The connection and the queue are `private`.
- `open` may be called on a file that already has the schema.

`src/app.ts`

```ts
export interface AppDeps { now?: () => Date; newId?: () => string }   // defaults: () => new Date(), randomUUID
export function createApp(store: ContentStore, deps?: AppDeps): Hono;
```

`src/cli.ts`

```ts
export interface ContentIo {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readFile: (path: string) => Promise<string>;
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
}
export const EXIT = { ok: 0, failed: 1, invalid: 2, notFound: 3, conflict: 4, refused: 5 } as const;
export const DEFAULT_URL = "http://127.0.0.1:8788";
export function runCli(argv: string[], io: ContentIo): Promise<number>;
```

`src/server.ts`

```ts
export const DEFAULT_PORT = 8788;
export const DEFAULT_DB = "data/content.duckdb";
export function startServer(options: { port: number; dbPath: string }): Promise<{ port: number; address: string; close: () => Promise<void> }>;
```

### HTTP interface

All answers are JSON. Errors are `ErrorDoc`.

| Request | Answer |
| --- | --- |
| `POST /api/batches` | 200 `IngestResponse`. 400 `{ error: "Body is not JSON" }`. 400 `{ error: "Invalid batch", issues }` when `parseBatchEnvelope` fails |
| `GET /api/items/:id` | 200 `ItemDetail`. 404 `{ error: "Item not found" }` |
| `GET /api/items?stage=&limit=` | 200 `ItemList`, ordered by `updatedAt` newest first, then `id`. 400 for a `stage` not in `STAGES`, or a `limit` that is not a whole number from 1 to 500. Default `limit` 100 |
| `GET /api/status` | 200 `StatusDoc` with all seven stages |
| Any request with `x-content-actor` | The header is trimmed. Present but empty, or longer than 64 characters: 400. Absent: the actor is `unknown` |
| Unknown route | 404 `{ error: "Not found" }` |
| An uncaught error | 500 `{ error: <message> }` (`app.onError`) |

### Ingest rules (inside `store.ingest`)

For each entry in order, inside the one transaction, with a `Set` of `externalId`s seen in this call:

1. `externalId` already in the set: `invalid`, issues `[{ path: "externalId", message: "Repeated in this batch" }]`. Otherwise add it to the set. (Only items that passed the contract reach the store, so an item that failed parsing never counts as "seen".)
2. Compute `key = dedupeKey(item)`. Look up the stored item with this `external_id` (`existing`).
3. `existing` and `existing.kind !== item.kind`: `invalid`, issues `[{ path: "kind", message: "Cannot change the kind of a stored item" }]`.
4. Look up a stored item with `dedupe_key = key` and `id` different from `existing?.id`. Found: `duplicate`, `duplicateOf` its id. Nothing is written.
5. `existing` and the canonical JSON of `item` equals the stored `item` text: `accepted`, `updated`, `itemId: existing.id`. Nothing is written.
6. `existing`: update `brief_id`, `region_slug`, `title`, `dedupe_key`, `item`, `updated_at = ctx.at`, `stage = 'received'`; delete its `sources` rows and insert the new ones; insert an audit entry (`ctx.at`, `ctx.actor`, `received`, `Resent in brief <briefId>`). Answer `accepted`, `updated`. The `UPDATE` must not set `id` or `external_id`.
7. Otherwise: `id = ctx.newId()`; insert the item (`stage = 'received'`, `created_at = updated_at = ctx.at`), its sources and an audit entry (`Received in brief <briefId>`). Answer `accepted`, `created`.

Because the lookups run inside the transaction on the same connection, a later entry sees the earlier ones (C8).

The two fixed messages live in one place in `store.ts`.

### Dedupe key

- Event: `event|${norm(title)}|${event.startsAt.slice(0, 10)}|${norm(event.venue.name)}`.
- News: `news|${canonicalUrl(sources[0].url)}`.
- `norm(text)`: `text.normalize("NFKD")`, remove `\p{M}`, lower-case, replace every run matching `/[^\p{L}\p{N}]+/gu` with one space, trim.
- `canonicalUrl(url)`: `new URL(url)`; protocol `https:`; host lower-cased (the URL class does this); port dropped when it is 80 or 443 (after forcing the scheme, clear the port if it was the default of the original scheme); hash dropped; query parameters whose name, lower-cased, starts with `utm_` or is `fbclid` or `gclid` dropped; the rest sorted by name then value; trailing slashes dropped from the path (so `/` becomes empty); an empty query leaves no `?`. `www.` is kept.

### Schema (`SCHEMA` constant in `store.ts`, run on every open)

```sql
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
  at VARCHAR NOT NULL,
  actor VARCHAR NOT NULL,
  stage VARCHAR NOT NULL,
  reason VARCHAR NOT NULL
);
```

- Later columns are added with `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` lines appended to the same constant (the "migrates in place" rule; prior art `server/db.ts`). None is needed yet.
- Connection handling follows `server/db.ts` lines 170 to 230: `DuckDBInstance.create(path)`, one connection, a promise queue (`exclusive`), `AsyncLocalStorage` to let statements inside a transaction run straight through, `BEGIN TRANSACTION` / `COMMIT` / `ROLLBACK`. Restate that code in `store.ts`; do not import it.
- Read rows with `runAndReadAll(sql, params).getRowObjectsJson()`. Pass the item as text to a `?::JSON` parameter. Counts: `CAST(count(*) AS INTEGER)`, so the value is a number.
- History order: `ORDER BY id` (the sequence), which is insertion order.
- If the resend tests (task 4) show a false unique-constraint error from DuckDB on the `UPDATE`, remove `UNIQUE` from `external_id` and rely on rule 2 (the store is the only writer and its calls are serialised, so the rule still holds). Do not change the interface or the tests.

## Files

New, under `apps/content/`:

| File | Holds |
| --- | --- |
| `package.json` | `name: "content"`, `private`, `type: "module"`; `dependencies`: `"@content-platform/research-contract": "workspace:*"`, `"@duckdb/node-api": "2.0.0-r.1"`, `"@hono/node-server": "^2.1.6"`, `"hono": "^4.13.16"`, `"zod": "^4.6.7"` (the root's versions; drop `zod` if no file in the member imports it) |
| `src/stages.ts` | `STAGES`, `Stage` |
| `src/api.ts` | The document types, `ACTOR_HEADER`, `FALLBACK_ACTOR` |
| `src/dedupe-key.ts` | `dedupeKey` |
| `src/store.ts` | `ContentStore`, the schema, the ingest rules |
| `src/app.ts` | `createApp` |
| `src/cli.ts` | `runCli`, `EXIT`, `DEFAULT_URL` |
| `src/server.ts` | `startServer`, `DEFAULT_PORT`, `DEFAULT_DB` |
| `src/main.ts` | Server entry: reads `CONTENT_PORT` and `CONTENT_DB`, creates the database folder, calls `startServer`, logs the address |
| `src/bin.ts` | CLI entry: Node adapters for `ContentIo`, sets `process.exitCode` (prior art `cli/bin.ts`) |
| `src/test-helpers.ts` | `openTestApp()`, `submit()`, item builders (see task 3). Not a test file |
| `src/dedupe-key.test.ts` | Seam 3 |
| `src/app.test.ts` | Seam 1 |
| `src/store-file.test.ts` | C18 |
| `src/cli.test.ts` | Seam 2 |
| `src/server.test.ts` | C28 |

Changed:

| File | Change |
| --- | --- |
| `package.json` (root) | Scripts `"content:server": "tsx apps/content/src/main.ts"` and `"content": "tsx apps/content/src/bin.ts"`. No dependency change |
| `pnpm-lock.yaml` | Only the new `apps/content` importer entry, produced by `pnpm install --offline` (every package is already in the store). The install also links the research contract into `apps/content/node_modules`, which the type-check and tests need |
| `GLOSSARY.md` | Section "Content store" (already written) |

Not changed: `tsconfig.json`, `vite.config.ts`, `pnpm-workspace.yaml` (their globs already cover `apps/content/src`), `.gitignore` (`/data/` already covers the default database path, because the root scripts run from the repository root), the research contract, anything under `server/`, `shared/`, `cli/`, `src/`.

Expected risk: high (test files, root `package.json`, lockfile, over 400 lines). A person merges it.

## Tasks

Work test-first, one task at a time. Start every test file with `// @vitest-environment node` (the root default is jsdom). Run `pnpm lint`, `pnpm typecheck` and `pnpm test` after each task.

### 1. Member skeleton (C29)

- Create `apps/content/package.json`, `src/stages.ts`, `src/api.ts`. Add the two root scripts. Run `pnpm install --offline` and check the lockfile diff is only the new importer.
- Test (`src/dedupe-key.test.ts`, first case of task 2) proves the root test run picks the member up and that `@content-platform/research-contract` resolves.

### 2. Dedupe key (C5, C6, C7)

Write `src/dedupe-key.ts`. Tests in `src/dedupe-key.test.ts`, through `dedupeKey` only. Build items from `validBatches()` (import from `@content-platform/research-contract/fixtures`): take the first event and the first news item of the `mixed` batch and change one field.

- Events, equal keys (`it.each`): title in upper case; title with leading, trailing and doubled spaces; title with added punctuation (`!`, a comma, quotes, a hyphen in place of a space); title with an accent added to a letter; the same four changes on `event.venue.name`; `startsAt` with a different time of day on the same written date.
- Events, different keys: one title word changed; `startsAt` on the next written date; a different venue name.
- An event's key does not change with `summary`, `body`, `sources`, `externalId` or `event.venue.address`.
- News, equal keys: `http` for `https`; host in upper case; a trailing slash; `#section`; `?utm_source=a&utm_medium=b`; `?fbclid=x`; `?gclid=x`; `?b=2&a=1` against `?a=1&b=2`; an explicit `:443`.
- News, different keys: a different path; `?page=2` against `?page=3`; `www.` added to the host.
- News: changing `sources[1].url` does not change the key; changing `title` does not change the key.
- C7: an event and a news item built with the same title have different keys (one starts `event|`, the other `news|`).

### 3. Store, app and ingest of new items (C1 to C4, C15 to C17, C20 to C22)

Write `src/store.ts` (open, schema, queue, transaction, `ingest` rules 2 and 7 first, `getItem`, `listItems`, `countByStage`, `close`) and `src/app.ts`.

In `app.ts`, `POST /api/batches`:

1. Read the body with `c.req.text()` and `JSON.parse` in a `try`; failure is 400.
2. `parseBatchEnvelope`; failure is 400 with its issues.
3. For each `items[i]`: `parseResearchItem`. Failure gives `{ index: i, status: "invalid", issues, externalId? }`, with `externalId` set only when the raw item is an object whose `externalId` is a non-empty string. Success goes into the `IngestEntry[]`.
4. `store.ingest(entries, { briefId, actor, at: now().toISOString(), newId })`.
5. Merge both lists, sort by `index`, answer `{ schemaVersion: SCHEMA_VERSION, briefId, results }`.

`src/test-helpers.ts`:

```ts
export async function openTestApp(overrides?: AppDeps): Promise<{ app: Hono; store: ContentStore; close: () => void }>;
// default deps: now = a clock that starts at 2030-06-01T00:00:00.000Z and adds one second per call;
//               newId = "item-1", "item-2", ...
export function submit(app: Hono, batch: unknown, actor?: string): Promise<Response>;   // POST /api/batches
export function eventItem(changes?: object): ResearchItem;   // first event of the "mixed" fixture, copied, with changes
export function newsItem(changes?: object): ResearchItem;    // first news item of the "mixed" fixture
export function batchOf(...items: unknown[]): { schemaVersion: 1; briefId: string; items: unknown[] };
```

Each test opens its own app and closes it in `afterEach`.

Tests (`src/app.test.ts`):

- C1: submit the `mixed` fixture batch. 200; the body passes `parseIngestResponse`; `briefId` matches; results are in batch order with `index`, `accepted`, `created`, the item's `externalId` and `itemId`s `item-1`, `item-2`. Repeat with the `optional-fields` fixture on a fresh app (every item `accepted`).
- C2: `batchOf(eventItem(), newsItem({ sources: [] }))`. Result 0 is `accepted`; result 1 is `invalid` with issues equal to `parseResearchItem(thatItem).issues` (so path `sources`) and carries `externalId`. An item with `externalId: ""` or no `externalId`, and an item that is `null` or a string, give `invalid` without `externalId`. `GET /api/items` lists one item.
- C3: body `not json` gives 400 with `error` and no `issues`; `schemaVersion: 2` gives 400 with `issues` `[{ path: "schemaVersion", message: "Must be 1" }]`; a batch without `items` gives 400 with an issue at `items`. After each, `GET /api/status` has total 0.
- C4: `items: []` gives 200 and `results: []`.
- C15 (created): `GET /api/items/item-1` after one batch: `history` has one entry, `at` equal to the fixed clock's first value, `stage: "received"`, and a `reason` that contains the `briefId`.
- C16: submit with header `x-content-actor: events-scout`; the history entry's `actor` is `events-scout`. Submit with no header on a fresh app; `actor` is `unknown`. A header of only spaces, or of 65 characters, gives 400 and stores nothing.
- C17: a type-level and runtime check on the store's interface: `Object.getOwnPropertyNames(ContentStore.prototype)` sorted equals `["close", "constructor", "countByStage", "getItem", "ingest", "listItems"]`. (This is the one test that names the store's methods; it pins the interface, not the implementation.)
- C20: `GET /api/items/item-1` returns `item` with `id`, `externalId`, `kind`, `stage: "received"`, `briefId`, `createdAt`, `updatedAt`, `research` equal to the item sent (`toEqual`), `sources` equal to the item's `sources`; `history` oldest first. `GET /api/items/nope` gives 404 with `error`.
- C21: after two batches sent one after the other, `GET /api/items?stage=received` returns summaries with exactly the keys `id`, `externalId`, `kind`, `title`, `stage`, `updatedAt`, items of the later batch first. `?stage=published` gives `{ items: [] }`. `?stage=done` gives 400. No `stage` returns all. `?limit=1` returns one; `limit` of `0`, `501`, `1.5` and `abc` give 400; `limit=500` is accepted.
- C22: `GET /api/status` on an empty store has all seven stages at 0 and `total: 0`; after the `mixed` batch, `received: 2`, `total: 2`, the other six 0.
- An unknown route gives 404 with `error`.

### 4. Duplicates and resends (C5 to C14, C15 resend, C19)

Finish `store.ingest` (rules 1, 3, 4, 5, 6) and the canonical-JSON helper (private to `store.ts`).

Tests (`src/app.test.ts`). "Snapshot" means the bodies of `GET /api/items/:id`, `GET /api/items` and `GET /api/status`, compared with `toEqual` before and after.

- C5: store `eventItem()`. Then `eventItem({ externalId: "other", title: <same title in upper case with extra spaces> })` is `duplicate` with `duplicateOf: "item-1"`. `eventItem({ externalId: "other", title: <one word changed> })` is `accepted` / `created`. (The other normalisation cases are in the dedupe-key table.)
- C6: store `newsItem()`. A news item with a new `externalId` whose first source URL is the stored one plus `?utm_source=x#top` is `duplicate`. With a different path it is `accepted`. A news item whose first source is new and whose second source equals the stored item's first is `accepted`.
- C7: an event and a news item with the same title, different `externalId`: both `accepted`.
- C8: `batchOf(eventItem(), eventItem({ externalId: "other" }))`: result 0 `accepted`, result 1 `duplicate` with `duplicateOf` equal to result 0's `itemId`.
- C9: snapshot, submit a duplicate, snapshot: equal.
- C10: store `eventItem()`; submit `eventItem({ summary: "Changed." , sources: [<one new source>] })`: `accepted`, `updated`, `itemId: "item-1"`. `GET` shows the new `research.summary` and the new `sources` (one entry); the list has one item; `createdAt` is unchanged and `updatedAt` is later.
- C11: submit the `mixed` batch twice. Second time every result is `accepted` / `updated` with the first run's ids; status total is unchanged; each item's history still has one entry and `updatedAt` is unchanged.
- C12: store `eventItem()` and `eventItem({ externalId: "b", title: "Another title" })`. Resend `b` with the first item's title: `duplicate` with `duplicateOf: "item-1"`; snapshot of `item-2` is unchanged.
- C13: store `eventItem()`; send a news item with the same `externalId`: `invalid`, issues exactly `[{ path: "kind", message: "Cannot change the kind of a stored item" }]`; snapshot unchanged. The whole response passes `parseIngestResponse`.
- C14: `batchOf(eventItem(), eventItem({ summary: "Second." }))` (same `externalId`): result 0 `accepted` / `created`; result 1 `invalid`, issues exactly `[{ path: "externalId", message: "Repeated in this batch" }]`; the stored `summary` is the first one.
- C15 (resend): after C10's two submissions the history has two entries, in order, both `received`; the first is equal to what it was before the resend; the second has the later clock value, the resend's actor and a `reason` that contains `Resent`.
- A resend from a different actor records that actor on the new entry only.
- C19: open the app with a `newId` that returns `item-1` once and then throws. Submit a batch of two new items: the answer is 500 with `error`. `GET /api/items` is empty and status total is 0. A following batch with a working app on the same store is not needed; the empty list is the proof.

### 5. Reopening a database file (C18)

Test (`src/store-file.test.ts`): make a folder with `mkdtempSync(join(tmpdir(), "content-"))`; open a store on a file inside it; build an app; submit the `mixed` batch; `store.close()`. Open the same file again with a new app: `GET /api/items` lists the two items, `GET /api/items/:id` returns the sources and the one-entry history; submitting the `optional-fields` batch is accepted; resending the `mixed` batch gives `updated` with the first ids. Close and remove the folder in `afterEach` (`rmSync(..., { recursive: true, force: true })`).

If DuckDB keeps the file locked after `close()` within one process, also drop the instance reference in `close` (`closeSync` on the connection and the instance); the test decides.

### 6. CLI (C23 to C27)

Write `src/cli.ts` on the pattern of `cli/factory.ts`: `parseArgs` from `node:util` with `allowPositionals`, flags `--json`, `--url`, `--actor`, `--help`; a `CliError` carrying an exit code; `exitFor(status)` mapping 400 to 2, 403 to 5, 404 to 3, 409 to 4, anything else to 1; a `fetch` failure is exit 1 with `Cannot reach the content server at <url>`.

- Address: `--url`, then `CONTENT_URL`, then `DEFAULT_URL`. Actor: `--actor`, then `CONTENT_ACTOR`, then `human`; sent as `x-content-actor` on every request.
- `content ingest <file>`: `io.readFile`; a missing argument, a read error or text that is not JSON is exit 2 before any request. `POST /api/batches`. On 200 print the result and return 2 if any result is `invalid`, else 0. On another status, the error path.
  - Text: one line per result, then a count line.
    - `0  accepted   created  <externalId>  <itemId>`
    - `1  duplicate  <externalId>  of <duplicateOf>`
    - `2  invalid    <externalId or ->  <path>: <message>; <path>: <message>` (an empty path prints as `(item)`)
    - `3 items: 1 accepted (1 created, 0 updated), 1 duplicate, 1 invalid`
  - `--json`: `io.out(JSON.stringify(response))`, exactly once, also when the exit code is 2 for invalid items.
- `content status`: `GET /api/status`. Text: one line per stage in `STAGES` order (`received   2`), then `total      2`. `--json`: the status document.
- Errors: with `--json`, exactly one `io.out(JSON.stringify({ error }))` and nothing on `err`; otherwise one `io.err(message)` and nothing on `out`. No command, or `--help`: print usage, exit 0 for `--help` and 2 for no command. An unknown command or an unknown flag: exit 2.

Write `src/bin.ts`: `readFile: (path) => readFile(path, "utf8")` from `node:fs/promises`, the rest as `cli/bin.ts`.

Tests (`src/cli.test.ts`). A helper builds the io: `fetch` strips the origin and calls `app.request(path, init)` on an `openTestApp()` app, recording each URL and its headers; `readFile` reads from a `Record<string, string>` of fixture text and rejects for an unknown path; `out` and `err` push to arrays.

- C23: `ingest batch.json` with the `mixed` batch: exit 0; `out` has one line per item containing `accepted` and the `externalId`, and a count line. With a batch of one new, one duplicate and one invalid item: the duplicate line contains the matching id, the invalid line contains the issue's path and message. With `--json`: `out` is one entry, and `JSON.parse` of it passes `parseIngestResponse` and equals the body the app returns for the same batch on a fresh app.
- C24: exit 0 for all accepted; exit 0 for accepted plus duplicate; exit 2 for a batch with one invalid item, with the result still on `out`. `ingest` with no file, with an unknown path and with a file holding `not json`: exit 2 and no fetch call recorded. A file with `schemaVersion: 2`: exit 2, the error names the fault.
- C25: `status` after the `mixed` batch: text has a line for each of the seven stages and a total of 2. `status --json`: one document equal to `GET /api/status`.
- C26: `status --json` with a `fetch` that throws: exit 1, `out` is exactly one `{ "error": ... }` document, `err` is empty. The same without `--json`: `err` has one message, `out` is empty. `nope`: exit 2. `exitFor` is covered through a `fetch` that returns 404, 409 and 403 with `{ error }`: exits 3, 4 and 5.
- C27: with `--url http://a.test` the recorded URL starts with it, even when `CONTENT_URL` is set; with only `CONTENT_URL` that is used; with neither, `http://127.0.0.1:8788`. `--actor scout` beats `CONTENT_ACTOR`; with neither the header is `human` and the stored history entry's actor is `human`.

### 7. Server process (C28)

Write `src/server.ts`: open the store, `createApp`, `serve({ fetch: app.fetch, port, hostname: "127.0.0.1" })` from `@hono/node-server`; resolve once listening with the bound `port` and `address` from `server.address()`; `close` stops the server and closes the store. The host name is a constant, not an option.

Write `src/main.ts`: `CONTENT_PORT` (default `DEFAULT_PORT`; not a whole number from 0 to 65535: print an error and exit 1), `CONTENT_DB` (default `DEFAULT_DB`); `mkdirSync(dirname(dbPath), { recursive: true })` unless the path is `:memory:`; log `content server on http://127.0.0.1:<port> (db: <path>)`.

Test (`src/server.test.ts`): `startServer({ port: 0, dbPath: ":memory:" })`; `address` is `127.0.0.1` and `port` is above 0; `fetch("http://127.0.0.1:<port>/api/status")` answers 200 with total 0 (loopback only, no outside network); `close()` in `afterEach`. `DEFAULT_URL` in `cli.ts` ends with `DEFAULT_PORT`.

### 8. Final gate (C29)

- `pnpm lint`, `pnpm typecheck`, `pnpm test` pass at the root.
- `git status` shows no database file and nothing under `data/`.
- No test asserts on the real date; every time in an assertion comes from the fixed clock or a fixture.
- No file under `apps/content/` imports from `server/`, `shared/`, `cli/` or the root `src/`, and none names a place (item data comes from the fixtures).
- `GLOSSARY.md` terms match the names in code and comments: content server, item, stage, dedupe key, duplicate, resend, audit log, history, actor.

## Criterion to test map

| Criterion | Test file | Seam |
| --- | --- | --- |
| C1 to C4, C15 to C17, C20 to C22 | `src/app.test.ts` | App HTTP interface |
| C5 to C14, C19 | `src/app.test.ts`, with the normalisation table in `src/dedupe-key.test.ts` | App HTTP interface; `dedupeKey` |
| C18 | `src/store-file.test.ts` | App HTTP interface over a file |
| C23 to C27 | `src/cli.test.ts` | `runCli` |
| C28 | `src/server.test.ts` | `startServer` |
| C29 | The root gate (task 8) | |

Ticket criterion "the server is the only writer": met by design (the CLI and agents reach the store only through HTTP; nothing else opens the file) and by the final gate's import check.

## Browser plan

None. The content server has no page; nothing in the local app changes.

## Notes for the reviewer

- Every item of the decider's feedback is applied as decided; see the table at the top. The start-date gap stays in the solution doc's Further Notes.
- One wording departure from the solution doc: `dedupe_key` has no index and `sources` has no key (see "Choices compared", Indexes). DuckDB's behaviour was not run in this phase; the resend tests in task 4 and the reopen test in task 5 pin it, and the fallback is stated in the Schema section.
- Times are stored as UTC ISO text, not `TIMESTAMPTZ`.
- The fallback actor for a request with no header is `unknown`; the CLI always sends one (default `human`).
