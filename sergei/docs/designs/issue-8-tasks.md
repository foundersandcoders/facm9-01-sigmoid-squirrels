# Issue 8 tasks: CP-05 publish checked items to EmDash as drafts

Solution: `docs/designs/issue-8-solution.md`. Spec: `specs/content-platform.md`, "CMS (EmDash)". Terms: `GLOSSARY.md`, section "Content store". The implementer adds publisher, draft run, link and conflict (see "Glossary").

Criterion numbers (C1 to C34) refer to the solution doc's acceptance criteria.

## Decisions already made (do not reopen)

| Point | Decision |
| --- | --- |
| After a conflict | Permanent hands-off. The link keeps state `conflict` and the old `_rev`; later runs send no write for that entry (C21, C22). A hand-back is a later ticket and needs no data change |
| Entry deleted by an editor | A conflict. Not created again; the item moves to `staged` with a `Conflict` reason that says the entry was not found (C23) |
| Taxonomy terms | Only existing terms are assigned. Unknown names are left out and listed in the audit reason. The publisher never creates a term |
| What starts a draft run | Only `content draft` and `POST /api/drafts`. Not chained to a check run, no timer (CP-10) |

## Checked against the installed EmDash 0.1.1

Read from `node_modules/.pnpm/emdash@0.1.1_*/node_modules/emdash/src` (routes under `astro/routes/api`, handlers under `api/handlers`). The site was not running in this phase.

| Fact | Where |
| --- | --- |
| Create: `POST /_emdash/api/content/{collection}`, body `{ data, slug?, status? }`, answers **201** `{ "data": { "item": { "id", ... }, "_rev": "..." } }` | `content/[collection]/index.ts`, `schemas/content.ts` |
| Update: `PUT /_emdash/api/content/{collection}/{id}`, body `{ data?, slug?, status?, _rev? }`, answers 200 with the same envelope | `content/[collection]/[id].ts` |
| Errors: `{ "error": { "code", "message" } }`. A stale `_rev` is code `CONFLICT`, status 409. A missing entry is `NOT_FOUND`, 404 (the route reads the entry before the update) | `api/error.ts`, `handlers/content.ts` line 503 |
| `_rev` is `base64("<version>:<updatedAt>")` of the content item. A `PUT` without `_rev` is a blind write | `api/rev.ts` |
| Set terms: `POST /_emdash/api/content/{collection}/{id}/terms/{taxonomy}`, body `{ "termIds": [...] }`. It replaces the entry's terms of that taxonomy and writes only the taxonomy tables, so it does **not** change the entry's `_rev` | `content/[collection]/[id]/terms/[taxonomy].ts` |
| List terms: `GET /_emdash/api/taxonomies/{name}/terms` (needs `taxonomies:read`). The answer is `{ data: ... }` from `handleTermList`; for a hierarchical taxonomy it is a tree. The implementer reads `api/handlers/taxonomies.ts` for the exact field names (`terms`, `children`) before fixing the adapter's private types | `taxonomies/[name]/terms/index.ts` |
| A Markdown converter exists (`markdownToPortableText` in `emdash/client`), but `apps/content` does not depend on `emdash` | `dist/client/index.mjs` |

Consequence of the `_rev` fact: an editor who changes **only** an entry's terms does not change its `_rev`, so the publisher cannot see that edit. See "Terms are set at create only" below.

## Design

### Modules and seams

All in `apps/content/src/`.

| Module | File | Interface | Depth |
| --- | --- | --- | --- |
| Entry mapping | `entry-mapping.ts` (new) | `mapItem(item, itemId): EntryDraft` | Pure. Hides the field names, UTC writing, price text, the slug rule and the Markdown converter |
| Publisher (port) | `publisher.ts` (new) | `Publisher` with `createDraft`, `updateDraft`; types only | The seam between the content server and EmDash. No way to ask for a status other than draft |
| EmDash publisher (real adapter) | `emdash-publisher.ts` (new) | `createEmdashPublisher({ fetch, baseUrl, token }): Publisher` | Hides paths, the bearer header, `status: "draft"`, the envelope, 409 and 404, term lookup and assignment, error text without the token |
| Fake publisher (test adapter) | `fake-publisher.ts` (new) | `createFakePublisher(options?): FakePublisher` | In-memory entries with a `_rev` per write; lets a test act as an editor |
| Draft run | `draft-run.ts` (new) | `runDrafts(store, deps): Promise<DraftRunDoc>` | Hides the choice of create, update or skip per link state, reasons, the failure rule and the write guard |
| Store | `store.ts` | Adds `draftWork`, `recordDraft`; `getItem` returns `publication` | Still the only place with SQL. The link and the move are one transaction |
| App | `app.ts` | Adds `POST /api/drafts`; `publisher` in `AppDeps` | Thin: the route calls `runDrafts` |
| CLI | `cli.ts` | Adds `draft` | Same command table |

**Seams** the tests go at, highest first:

1. **The HTTP interface of the app**, in process: `createApp(store, { now, newId, checkUrl, publisher })` over `ContentStore.open(":memory:")` with a fixed clock, a fake URL checker and the fake publisher. Assertions read HTTP answers and the fake's entries and calls only. C10 to C27.
2. **`runCli(argv, io)`** with `io.fetch` routed to the in-process app. C28 to C30.
3. **`mapItem(item, itemId)`**, table-driven over fixture items. C1 to C9.
4. **`createEmdashPublisher` with a fake `fetch`**. The seam is the injected `fetch`; no socket. C31, and the token part of C32.
5. **`createEmdashPublisher` against a local EmDash** (real `fetch`), skipped unless `EMDASH_URL` and `EMDASH_TOKEN` are set. C33.
6. **The app over a database file made with the old schema**. C34.

Dependency categories (DEEPENING.md):

- EmDash is **remote but owned**: a port (`Publisher`) with two adapters, HTTP for production and in-memory for tests. Two adapters, so the seam is real.
- DuckDB stays **local-substitutable** (`:memory:`); no port on the store.
- Mapping is **in-process**; tested through `mapItem`. The Markdown converter is an internal function of the mapping module, tested only through `mapItem` (C3).
- The clock and the URL checker are the existing dependencies.

### Choices compared

| Choice | Taken | Rejected | Why |
| --- | --- | --- | --- |
| Markdown to rich text | A small converter inside `entry-mapping.ts` (paragraphs, headings, bullet and numbered lists, links, bold, italic) | Importing `markdownToPortableText` from `emdash/client` | `apps/content` has no `emdash` dependency. Adding it changes a manifest and the lockfile and pulls the site's runtime (Astro, Kysely) into the content server's import graph. The body is plain research prose; the subset covers it and unknown syntax stays as text |
| Where the draft run lives | Its own module `draft-run.ts` | In the route; in the store | Same reason as the check run: the store must not hold a transaction across network calls, and CP-10 can call the function |
| How the link and the move are written | One store method `recordDraft(itemId, link, move)`: one transaction that always writes the link, then applies the move only if the item is unchanged | `saveLink` then `moveItem` as two calls | A crash or a refused move between two calls could leave a move without a link or lose the link. One method keeps the invariant "EmDash has an entry, so the link is stored" in one place (C25) |
| Store reads for a run | One method `draftWork()`: items at `checked`, each with its link or none | `listItems` plus a link read per item | Smaller interface, one consistent read; mirrors `checkWork` |
| Port shape | Two operations with "draft" in their names; `updateDraft` returns a union (`updated`, `conflict`, `not_found`); anything else throws | One `write(entry, status)`; conflict as a thrown error | The interface cannot express "publish" (C11). Conflict and not found are expected outcomes the run branches on; a throw means "try again next run" |
| Terms are set at create only | `createDraft` takes category and tag names; `updateDraft` does not | Setting terms on every update, as the solution doc's interface sketch has it | Setting terms replaces the entry's terms and is not guarded by `_rev` (see the table above). An update would overwrite an editor who retagged the draft, with no way to detect it. The ticket's rule is "without ever overwriting a person's edit". Cost: a resend that changes only categories or tags does not change the entry's terms. Easy to reverse later: add the names to `updateDraft` |
| A failed terms request after a successful create | Not a failure: the names are returned as unassigned and listed in the audit reason | Throwing | The entry exists. Throwing would leave it without a link and the next run would create a second entry |
| Result for an item resent during the run | Kept in `results` with its outcome (`created`, `updated`, `conflict`), though the item stays at `received` | Dropped, as the check run does | The write to EmDash happened and the operator should see it. The item document shows the stage |
| `publications` key | No primary key; `DELETE` then `INSERT` in the transaction | `PRIMARY KEY (item_id)` with upsert | DuckDB checks index constraints eagerly inside a transaction (issue 7 tasks, brief upsert) |
| Where the fake lives | `apps/content/src/fake-publisher.ts`, a non-test module | Local to each test file | Three test files need it (draft run, CLI, store file). It is the second adapter of the port, so it has its own interface, written out below |
| `publication` in the item document | Top level of `ItemDetail`, next to `item` and `history`; `null` when there is no link | Inside `item` | It is not part of the research item's stored state; CP-09 adds to it |
| One time per run | `now()` read once per run, as the check run does | Once per item | Same pattern; every move of a run carries one time |

No ADR. Hands-off after a conflict and terms at create only are both reversible without a data change, so the "hard to reverse" test fails for each.

### Interfaces

`entry-mapping.ts` (imports only types from the contract; no I/O, no `Date.now`, no clock)

```ts
export type Collection = "events" | "news";
export interface EntryDraft {
  collection: Collection;
  slug: string;
  /** Field values keyed by the seed's field identifiers. An absent optional value has no key. */
  data: Record<string, unknown>;
  categories: string[];   // the item's names, unchanged
  tags: string[];
}
export function mapItem(item: ResearchItem, itemId: string): EntryDraft;
```

Rules:

| Field | Rule |
| --- | --- |
| `title`, `summary` | As in the item |
| `body` | Markdown to blocks, see below |
| `starts_at`, `ends_at`, `happened_at`, source `retrieved_at` | `new Date(x).toISOString()` with a trailing `.000Z` written as `Z` (the seed's form: `2027-06-25T23:30:00Z`) |
| `all_day` | `event.allDay` |
| `venue_name`, `venue_address` | `event.venue.name`, `event.venue.address` |
| `price` | `free` gives `Free`; equal `min` and `max` give `<min> <currency>`; otherwise `<min>–<max> <currency>` with U+2013 |
| `booking_url` | `event.bookingUrl` |
| `sources` | In order, each `{ url, title, publisher, retrieved_at, excerpt }` |
| Slug | `<title part>-<id part>`. Title part: lower case, NFKD with combining marks removed, every run of characters outside `a-z0-9` becomes one hyphen, trimmed of hyphens, cut to 60 characters and trimmed again. Id part: the first 8 characters of `itemId` after removing everything outside `a-z0-9` (lower-cased). An empty title part gives `<kind>-<id part>` |

Not mapped: `images`, `confidence`, `agent`, `researchedAt`, `organiser`, venue `lat`/`lng`, news `location`, `people`, `organisations`, `regionSlug`.

Markdown converter (private function in the same file). Output blocks have the seed's shape: `{ _type: "block", _key, style, markDefs, children: [{ _type: "span", _key, text, marks }] }`, plus `listItem` and `level: 1` for list items. Keys are counters (`b1`, `s1`, `l1`), so the same body gives the same blocks.

- Blocks are separated by blank lines. `#` to `######` plus a space: `style` `h1` to `h6`. A line starting `- ` or `* `: `listItem: "bullet"`. A line starting `<digits>. `: `listItem: "number"`. Each list line is one block. Anything else: one `normal` block, its lines joined with a space.
- Inline: `[text](http...)` gives a span with a mark whose `markDefs` entry is `{ _key, _type: "link", href }`; `**text**` gives mark `strong`; `*text*` or `_text_` gives `em`. Syntax that does not match stays as literal text. An empty body gives `[]`.

`publisher.ts` (types only)

```ts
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

/** Writes draft entries to EmDash. Every write is a draft; this interface cannot publish. */
export interface Publisher {
  createDraft(input: CreateDraftInput): Promise<CreatedDraft>;
  /** Refused, with the entry untouched, when its `_rev` is no longer `expectedRev`. Never changes the slug or the terms. */
  updateDraft(input: UpdateDraftInput): Promise<UpdatedDraft>;
}
```

Error mode: every other outcome (network error, 401, 403, 5xx, an answer without an id or `_rev`) rejects with an `Error`. The caller treats a rejection as "nothing is known to be written; try again next run".

`emdash-publisher.ts`

```ts
export const DEFAULT_EMDASH_URL: string;   // the site on localhost at its default port; take the port from apps/site (site-env.ts / start.ts)
export function createEmdashPublisher(options: { fetch: typeof fetch; baseUrl: string; token: string }): Publisher;
```

- Every request: `Authorization: Bearer <token>`, `content-type: application/json` when there is a body, `baseUrl` with trailing slashes removed.
- `createDraft`: `POST /_emdash/api/content/{collection}` with `{ data, slug, status: "draft" }`. A 2xx answer must hold `data.item.id` and `data._rev` (strings), otherwise reject. Then, for `category` (from `categories`) and `tag` (from `tags`), only when the list is not empty: `GET /_emdash/api/taxonomies/{name}/terms`, flatten the tree, match each name to a term whose `slug` or `label` equals it ignoring case and surrounding white space, and `POST .../content/{collection}/{id}/terms/{name}` with `{ termIds }` when at least one matched. Names with no match go to `unassigned`. If the list or the set request fails, all names of that taxonomy go to `unassigned`; `createDraft` still resolves.
- `updateDraft`: `PUT /_emdash/api/content/{collection}/{entryId}` with `{ data, status: "draft", _rev: expectedRev }`. 2xx: `{ outcome: "updated", rev: data._rev }`. 409: `conflict`. 404: `not_found`. No `slug` key in the body. No terms request.
- Any other non-2xx rejects with `EmDash answered <status> to <METHOD> <path>` plus the answer's `error.code` when there is one. The message never contains the token or the `Authorization` header; a rejected `fetch` is rethrown as `EmDash did not answer: <message>`.
- Path segments go through `encodeURIComponent`.

`fake-publisher.ts`

```ts
export interface FakeEntry {
  entryId: string; collection: Collection; slug: string; status: "draft";
  data: Record<string, unknown>; rev: string; categories: string[]; tags: string[];
}
export type FakeCall =
  | { op: "createDraft"; status: "draft"; input: CreateDraftInput }
  | { op: "updateDraft"; status: "draft"; input: UpdateDraftInput };

export interface FakePublisher extends Publisher {
  readonly calls: FakeCall[];                       // every call, in order, also ones that failed
  entries(collection?: Collection): FakeEntry[];    // copies
  entry(entryId: string): FakeEntry | undefined;
  /** As an editor: replace field values and give the entry a new `_rev`. */
  editAsEditor(entryId: string, data: Record<string, unknown>): void;
  /** As an editor: delete the entry. */
  deleteAsEditor(entryId: string): void;
  /** Runs before each call answers; may throw (a failure) or await something (a race). */
  beforeCall?: (call: FakeCall) => void | Promise<void>;
}
export function createFakePublisher(options?: { terms?: { category: string[]; tag: string[] } }): FakePublisher;
```

- Entry ids are `entry-1`, `entry-2`...; revs are `rev-1`, `rev-2`... from one counter, so every write and every editor edit has a new one.
- `updateDraft` with a rev that is not current: `{ outcome: "conflict" }`, entry untouched. Unknown id: `{ outcome: "not_found" }`.
- Default known terms are the seed's (`music`, `community`, `transport`; `free`, `family`, `outdoors`), matched ignoring case; other names come back in `unassigned`.
- Imports nothing from vitest.

`draft-run.ts`

```ts
export interface DraftRunDeps { now: () => Date; publisher: Publisher; actor: string }
export function runDrafts(store: ContentStore, deps: DraftRunDeps): Promise<DraftRunDoc>;
```

Steps:

1. `const items = await store.draftWork()`. None: return the empty document without calling the publisher.
2. `const at = deps.now().toISOString()`, read once.
3. For each item, one at a time, in the order given. `guard = { actor, at, to: "staged", ifUnchangedSince: item.updatedAt }`.

| Link | Publisher call | Store write | Outcome | Reason |
| --- | --- | --- | --- | --- |
| None | `createDraft(mapItem(research, id))` | `recordDraft` with link `{ collection, entryId, rev, state: "draft" }` | `created` | `Draft created in <collection> as entry <entryId>`, plus `; terms not assigned: a, b` when `unassigned` is not empty |
| `draft` | `updateDraft({ collection, entryId, data, expectedRev: link.rev })` answers `updated` | `recordDraft` with the link and the new `rev` | `updated` | `Draft updated in <collection>, entry <entryId>` |
| `draft` | answers `conflict` | `recordDraft` with the link, `state: "conflict"`, the **old** `rev` | `conflict` | `Conflict: entry <entryId> in <collection> was changed in EmDash since the last write; the editor's version is kept` |
| `draft` | answers `not_found` | the same | `conflict` | `Conflict: entry <entryId> in <collection> was not found in EmDash; it is not created again` |
| `conflict` | none | `moveItem` | `conflict` | `Not sent: entry <entryId> in <collection> is in conflict; the editor's version is kept` |
| any | the call rejects | none | `failed` with `error` | none; the item stays at `checked` |

4. A refused move (item resent meanwhile) does not change the result; the link was written all the same.
5. Return `{ results, created, updated, conflicts, failed }`, counts taken from the results.

`store.ts` (additions)

```ts
export type LinkState = "draft" | "conflict";
export interface Link { collection: Collection; entryId: string; rev: string; state: LinkState }
export interface DraftCandidate {
  id: string; externalId: string; updatedAt: string;
  research: ResearchItem;
  link: Link | undefined;
}

class ContentStore {
  /** Items at checked (oldest updatedAt first, then id), each with its link or none. */
  draftWork(): Promise<DraftCandidate[]>;
  /** One transaction: stores the link (replacing the item's link), then applies the move as moveItem does.
   *  A refused move is returned as { ok: false } and the link stays stored. */
  recordDraft(itemId: string, link: Link, move: MoveRequest): Promise<MoveResult>;
}
```

Facts that are part of the store's interface:

- `recordDraft` and `moveItem` share one private move function, so every stage write still asks `decideMove` and writes its audit entry. `recordDraft` for an unknown item id writes nothing.
- `getItem` returns `publication: { collection, entryId, state } | null`. The `rev` never leaves the store except through `draftWork`.
- `ingest` does not touch `publications`: a changed resend of a `staged` item goes back to `received` and keeps its link.
- Still no method that runs SQL from outside or changes the audit log.

Schema, appended to `SCHEMA` (C34):

```sql
CREATE TABLE IF NOT EXISTS publications (
  item_id VARCHAR NOT NULL,
  collection VARCHAR NOT NULL,
  entry_id VARCHAR NOT NULL,
  rev VARCHAR NOT NULL,
  state VARCHAR NOT NULL,
  slot VARCHAR,
  written_at VARCHAR NOT NULL
);
```

`written_at` is the move's `at`. `slot` stays `NULL` until CP-09.

`api.ts` (additions)

```ts
export interface PublicationDoc { collection: "events" | "news"; entryId: string; state: "draft" | "conflict" }
export interface ItemDetail { item: StoredItem; history: HistoryEntry[]; publication: PublicationDoc | null }

export type DraftOutcome = "created" | "updated" | "conflict" | "failed";
export interface DraftResult {
  itemId: string; externalId: string; outcome: DraftOutcome;
  collection?: "events" | "news"; entryId?: string;   // absent only when a create failed
  error?: string;                                      // only when outcome is "failed"
}
/** POST /api/drafts */
export interface DraftRunDoc { results: DraftResult[]; created: number; updated: number; conflicts: number; failed: number }
```

`app.ts`

```ts
export interface AppDeps { now?: () => Date; newId?: () => string; checkUrl?: UrlChecker; publisher?: Publisher }
```

| Request | Answer |
| --- | --- |
| `POST /api/drafts` (no body) | 200 `DraftRunDoc`. The actor header is validated as elsewhere and recorded on each move. With no `publisher`: 503 `{ error: "No publisher configured: set EMDASH_TOKEN" }`, before the store is read |
| `GET /api/items/:id` | `publication` added |

`HttpError`'s status type gains 503. The CLI's `exitFor` already maps 503 to exit 1.

`server.ts` and `main.ts`

```ts
startServer(options: { port: number; dbPath: string; urlTimeoutMs?: number; emdash?: { url: string; token: string } })
// with `emdash`: createEmdashPublisher({ fetch: globalThis.fetch, baseUrl: emdash.url, token: emdash.token }) passed as `publisher`
```

`main.ts` reads `EMDASH_TOKEN` (no default; empty counts as unset) and `EMDASH_URL` (default `DEFAULT_EMDASH_URL`). With a token it passes `emdash`; without one the server starts and logs `EmDash publisher: not configured (set EMDASH_TOKEN)`. With one it logs `EmDash publisher: <url>`. The token is never logged. These two files are the only readers of the two variables besides the integration test.

`cli.ts`

- `content draft`: `POST /api/drafts`. Text, one line per item then a count line:
  ```
  <externalId>  created   events  entry-1
  <externalId>  conflict  news    entry-2
  <externalId>  failed    EmDash answered 401 to POST /_emdash/api/content/events
  3 items: 1 created, 0 updated, 1 conflict, 1 failed
  ```
- Exit 1 when `failed > 0` (the document is still printed, also with `--json`); otherwise 0. A 503 is exit 1 through `exitFor`.

## Files

New, under `apps/content/src/`:

| File | Holds |
| --- | --- |
| `entry-mapping.ts` | `mapItem`, `Collection`, `EntryDraft`, the private Markdown converter |
| `publisher.ts` | The port's types |
| `emdash-publisher.ts` | `createEmdashPublisher`, `DEFAULT_EMDASH_URL` |
| `fake-publisher.ts` | `createFakePublisher` |
| `draft-run.ts` | `runDrafts` |
| `entry-mapping.test.ts` | Seam 3 |
| `draft-run.test.ts` | Seam 1 |
| `emdash-publisher.test.ts` | Seam 4 |
| `emdash-publisher.integration.test.ts` | Seam 5 |

Changed:

| File | Change |
| --- | --- |
| `api.ts`, `app.ts`, `store.ts`, `cli.ts`, `server.ts`, `main.ts` | The additions above |
| `app.test.ts` | The store's method list gains `draftWork` and `recordDraft`. Any `toEqual` on a whole `GET /api/items/:id` body gains `publication: null` |
| `cli.test.ts` | Harness takes `publisher`; cases for C28 to C30 |
| `store-file.test.ts` | Case for C34 |
| `GLOSSARY.md` | Publisher, draft run, link, conflict (see "Glossary" below) |
| The agent guide (`claude.md`, where the `CONTENT_*` variables are listed; if they are listed nowhere, the header comment of `main.ts`) | `EMDASH_URL`, `EMDASH_TOKEN`, and that a person creates the token in the EmDash admin with the Editor role |

Not changed: the research contract, the seed, `lifecycle.ts`, any `package.json`, the lockfile, anything under `apps/site`.

Expected risk: high (new test files, size). A person merges it.

## Glossary

The design phase could not edit `GLOSSARY.md` (the edit was refused), so the implementer adds these to the section "Content store", before **Dedupe key**. No implementation detail in the glossary.

- **Publisher**: The part of the content server that writes entries to EmDash. In this ticket it writes drafts only.
- **Draft run**: One pass that sends every item at checked to EmDash as a draft: a new entry, or an update of the item's entry. Each item moves to staged. An operator starts it.
- **Link**: What the content server keeps about an item's entry: the collection, the entry id, the `_rev` of the publisher's last write and a state (draft or conflict). _Avoid_: mapping, reference
- **Conflict**: An entry a person changed or deleted since the publisher last wrote it. The publisher leaves it as it is, records the conflict in the audit log and does not write that entry again. _Avoid_: clash, collision

## Tasks

Work test-first, one task at a time. Start every test file with `// @vitest-environment node`. Import the contract by relative path. Run `pnpm lint`, `pnpm typecheck` and `pnpm test` after each task.

Test data: `validBatches()` (`mixed`: one event, one news item) and `demoBrief()`. The clock starts at `2030-05-02T09:00:00.000Z` and adds one second per call, as in `check-run.test.ts`. Items reach `checked` the real way: register the brief, ingest, `POST /api/checks` with a fake URL checker answering 200. A helper `openTestApp()` returns `{ app, store, publisher }`; `stageAll(app)` posts `/api/drafts` and returns the body; `resend(app, item, changes)` ingests a changed copy and runs the checks again.

### 1. Entry mapping (C1 to C9)

Write `entry-mapping.ts`.

Tests (`entry-mapping.test.ts`), through `mapItem` only:

- C1: the fixture event (with `endsAt`, `venue.address`, a price range and `bookingUrl` set on a copy where the fixture lacks them) maps to `collection: "events"` and `data` with exactly the eleven keys, each equal to the item's value under the rules.
- C2: the fixture news item maps to `news` with exactly `title`, `summary`, `body`, `happened_at`, `sources`.
- C3: body `"## What to bring\n\nRead the [programme](https://example.org/p).\n\n- A blanket\n- A warm layer"` gives four blocks: style `h2` with text `What to bring`; a `normal` block whose spans' texts join to `Read the programme.`, with one span marked by a `markDefs` link to the URL; two blocks with `listItem: "bullet"` and those texts. `**bold**` and `*italic*` give `strong` and `em` marks. The same body twice gives equal blocks. An unclosed `[text](` stays literal.
- C4: `startsAt` `2030-05-10T18:00:00+02:00` gives `starts_at` `2030-05-10T16:00:00Z`; the same for `ends_at`, `happened_at` and a source's `retrieved_at`.
- C5: two sources come out in order with the five snake-case keys and no others.
- C6: `free` gives `Free`; `{ min: 5, max: 10, currency: "GBP" }` gives `5–10 GBP`; `{ min: 5, max: 5 }` gives `5 GBP`; no price gives no `price` key.
- C7: an event without `endsAt`, `venue.address`, `price`, `bookingUrl`: `"ends_at" in data` and the other three are false.
- C8: `categories` and `tags` equal the item's arrays.
- C9: the slug matches `/^[a-z0-9]+(-[a-z0-9]+)*$/`; two calls give the same slug; two items with the same title and different ids give different slugs; a title of only punctuation still gives a valid slug; a 140-character title gives a slug of at most 69 characters.

### 2. Port and fake publisher

Write `publisher.ts` and `fake-publisher.ts`. No test file of their own: the fake is exercised through seam 1, and task 5's first tests fail if it is wrong.

### 3. Store: links and schema (C13, C34)

Add the `publications` table, `draftWork`, `recordDraft`, `publication` in `getItem`; extract the shared private move. Update `app.test.ts` as listed.

Tests:

- C13 (empty case, `draft-run.test.ts`): `GET /api/items/:id` of an item never sent has `publication: null`.
- C34 (`store-file.test.ts`): make a database file with the schema as it is on the base branch (copied into the test) and insert one item at `checked`, one source and two audit rows by SQL; close it. `ContentStore.open(path)`: `GET /api/items/:id` returns the item, source, history and `publication: null`; `POST /api/drafts` with the fake publisher answers `created`; reopening the file again shows `publication` with the entry id and stage `staged`.

### 4. Draft run: creating (C10 to C15, C27)

Write `draft-run.ts`, `POST /api/drafts`, `publisher` in `AppDeps`.

Tests (`draft-run.test.ts`):

- C10: brief, `mixed` batch, checks, then `POST /api/drafts`: 200; two results with `itemId`, `externalId`, `outcome: "created"`, `collection`, `entryId`; `created: 2`, the other counts 0. `publisher.entries("events")` has one entry whose `data` equals `mapItem(event, itemId).data`, and the same for `news`. The entry's slug equals the mapping's.
- C11: every element of `publisher.calls` has `status: "draft"`; every entry has `status: "draft"`. (The port has no status parameter; the real adapter's request body is asserted in task 7.)
- C12: each item is at `staged`; its history gained exactly one entry `{ stage: "staged", at: <the run's clock value>, actor: <the header> }` whose reason contains the collection and the entry id.
- C13: `publication` equals `{ collection, entryId, state: "draft" }` and has no `rev` key.
- Unknown terms: an item with category `Music` and tag `nonexistent-tag` gets an entry with `categories: ["Music"]` assigned and a history reason that contains `nonexistent-tag`.
- C14: items at `received`, `rejected` and `staged` only: 200, `results: []`, `publisher.calls` unchanged in length.
- C15: a second `POST /api/drafts` right after the first: no results, no new history entry, no new call, still one entry per item.
- C27: `GET /api/status` has `stages.staged` equal to the number staged and `checked: 0`.

### 5. Draft run: updating and conflicts (C16 to C23)

Tests (`draft-run.test.ts`):

- C16: stage the event; resend it with a new `summary`; checks; draft run. The result is `updated` with the same `entryId`; the entry's `data.summary` is the new one; the last call is `updateDraft` with `expectedRev` equal to the rev the fake held after the create; `publisher.entries()` still has one entry for the item.
- C17: the item is at `staged`; history stages are `received`, `checked`, `staged`, `received`, `checked`, `staged`. A third round (resend, checks, draft run) is `updated` again, which shows the new rev was stored.
- C18: after an update with a changed `title`, the entry's `slug` is unchanged.
- Terms on update: after an update whose resend changed `tags`, the entry's `tags` in the fake are those of the create.
- C19: stage; `publisher.editAsEditor(entryId, { ...data, title: "Editor's title" })`; resend, checks, draft run. The entry's `data` deep-equals what the editor set and its `rev` is the editor's.
- C20: the result is `outcome: "conflict"`, `conflicts: 1`; the newest history entry's reason starts with `Conflict` and contains the collection and the entry id.
- C21: the item is at `staged`; `publication.state` is `conflict`. Stored rev unchanged: see the next case, where no write is attempted at all.
- C22: resend again, checks, draft run: `publisher.calls` did not grow; the result is `conflict`; the item is at `staged`; the newest reason contains `editor's version is kept` and does not start with `Conflict:` a second time (it starts with `Not sent`).
- C23: stage; `publisher.deleteAsEditor(entryId)`; resend, checks, draft run: the result is `conflict`; no `createDraft` call was made in this run; `publisher.entries()` is empty; the reason starts with `Conflict` and contains `not found`; the item is at `staged` with `publication.state: "conflict"`.

### 6. Failures, races, no publisher (C24 to C26)

Tests (`draft-run.test.ts`):

- C24: `beforeCall` throws `new Error("fetch failed")` for the event's create only. The run answers 200; the event's result is `{ outcome: "failed", error }` with the text and no `entryId`; the news item is `created`; `failed: 1`. The event is at `checked` with no new history entry and `publication: null`. With `beforeCall` cleared, the next run creates it.
- C25: `beforeCall`, on the first create, submits a changed resend of that item through `app` and then lets the call answer. After the run: the item is at `received` with the new content; `publication` is `{ ..., state: "draft" }` with the entry id; its history has no `staged` entry. Then checks and a draft run: the result is `updated`, the entry holds the new content, and `publisher.entries()` has one entry for the item.
- C26: an app built with no `publisher`: `POST /api/drafts` answers 503 with `error` containing `EMDASH_TOKEN`; the checked items' documents equal their snapshots from before.

### 7. EmDash publisher (C31, C32)

Write `emdash-publisher.ts`.

Tests (`emdash-publisher.test.ts`), with a fake `fetch` that records `(url, init)` and answers from a queue. Token in tests: `ec_pat_test_secret`.

- Create: one `POST` to `<base>/_emdash/api/content/events` with `authorization: Bearer ec_pat_test_secret`, a JSON body with `status: "draft"`, the `slug` and the `data`; a 201 answer `{ data: { item: { id: "e1" }, _rev: "r1" } }` gives `{ entryId: "e1", rev: "r1", unassigned: [] }` (no names, so no terms request).
- Create with names: after the `POST`, a `GET` to `/_emdash/api/taxonomies/category/terms` and a `POST` to `/_emdash/api/content/events/e1/terms/category` with the matched `termIds`; `Music` matches a term with slug `music`; a name with no term is in `unassigned` and not in `termIds`. A 500 on the terms list still resolves, with that taxonomy's names in `unassigned`.
- Update: one `PUT` to `/_emdash/api/content/events/e1` with `status: "draft"`, `_rev: "r1"`, `data`, and no `slug` key; 200 gives `{ outcome: "updated", rev: "r2" }`. No terms request follows.
- 409 gives `{ outcome: "conflict" }`; 404 gives `{ outcome: "not_found" }`.
- 401, 403 and 500 on create and on update reject; the message contains the status and does not contain `ec_pat_test_secret`. A rejected `fetch` rejects with a message that contains its text and not the token. A 2xx answer without `_rev` rejects.
- A base URL with a trailing slash gives the same request URLs.
- C32: the token is absent from every history reason, response body and `DraftResult.error` in the C24-style case run with the real adapter over a fake `fetch` answering 401 (one test at seam 1 that builds the app with `createEmdashPublisher`).

### 8. Integration test against a local EmDash (C33)

`emdash-publisher.integration.test.ts`: `describe.skipIf(!process.env.EMDASH_URL || !process.env.EMDASH_TOKEN)`. Real `fetch`.

1. `createDraft` for the fixture event mapped by `mapItem`, with the title prefixed `Integration test: ` and a slug suffixed with `Date.now()` (the one place a test uses the real time; it is skipped in the gate).
2. `GET /_emdash/api/content/events/{id}` with the token: `data.item.status` is `draft` and `data.item.data` has the mapped `title`, `summary`, `starts_at`, `venue_name`, `price`, `sources`.
3. `updateDraft` with the returned rev and a new summary: `updated` with a different rev.
4. A raw `PUT` with no `_rev` (a blind write, as a person's edit) setting another title.
5. `updateDraft` with the rev from step 3: `conflict`; a `GET` shows the title from step 4.
6. `afterAll`: `DELETE /_emdash/api/content/events/{id}`, ignoring a refusal.

The test also answers two things this phase could not run: that `ends_at` keeps its old value or not when an update leaves the key out (assert whichever the implementer finds and note it in the pull request), and that the Editor role's token may list taxonomy terms.

### 9. CLI (C28 to C30)

Extend `cli.ts`; the `cli.test.ts` harness takes `publisher`.

- C28: after ingest, brief and `check`, `draft` prints one line per item with the `externalId`, `created`, the collection and the entry id, and a count line matching `/2 items: 2 created, 0 updated, 0 conflict, 0 failed/`. `draft --json` prints one document with `results`, `created`, `updated`, `conflicts`, `failed`. The request is `POST /api/drafts` with the actor header.
- C29: exit 0 when all were created; exit 0 for a run whose only result is a conflict; exit 1 when the fake throws for one item (the lines are still printed, with `failed` and the error text); exit 1 with the error text when the app has no publisher.
- C30: `--help` contains `content draft`.

### 10. Server entry and guide (C32)

`server.ts` takes `emdash`; `main.ts` reads the two variables; the agent guide gets both names. No new test: the entry files hold no logic beyond reading the environment. The existing `server.test.ts` still passes (no `emdash` option, so no publisher).

### 11. Final gate (C34)

- `pnpm lint`, `pnpm typecheck`, `pnpm test` pass at the root, with `EMDASH_URL` and `EMDASH_TOKEN` unset (the integration test reports as skipped).
- `EMDASH_TOKEN` is read only in `main.ts` and the integration test. No `console` call, audit reason or response is built from the token.
- `"published"` and `"scheduled"` do not appear in `publisher.ts`, `emdash-publisher.ts` or `draft-run.ts`.
- `stage =` is still written in SQL only by the shared move, the insert of a new item and the resend path.
- No file under `apps/content/` imports `emdash` or anything from the factory's `server/`, `shared/`, `cli/` or root `src/`.
- The glossary terms match code and comments: publisher, draft run, link, conflict.

## Criterion to test map

| Criterion | Test file | Seam |
| --- | --- | --- |
| C1 to C9 | `entry-mapping.test.ts` | `mapItem` |
| C10 to C27 | `draft-run.test.ts` | App HTTP interface with the fake publisher |
| C28 to C30 | `cli.test.ts` | `runCli` |
| C31, C32 | `emdash-publisher.test.ts` | `createEmdashPublisher` with a fake `fetch` |
| C33 | `emdash-publisher.integration.test.ts` | `createEmdashPublisher` against a local EmDash |
| C34 | `store-file.test.ts`, the root gate | App HTTP interface over an old file |

Ticket criteria:

| Ticket criterion | Covered by |
| --- | --- |
| A checked event or news item becomes a draft in the right collection with every mapped field | C1 to C10 |
| Every write requests a draft | C11, C31 |
| Entry id and `_rev` stored; item moves to `staged` | C12, C13, C16, C17 |
| An editor's change is not overwritten; conflict in the audit log | C19 to C23 |
| An updated item updates its draft | C16 to C18 |
| Token from configuration; fake publisher; one integration test | C26, C31 to C33 |

## Browser plan

None. Drafts are hidden from the public pages and the admin needs a passkey, so nothing this ticket does is visible to the factory's browser check.

## Notes for the reviewer

- Every item of the decider's feedback is applied as decided; see the table at the top.
- **One change from the solution doc's sketch**: `updateDraft` does not take category and tag names. EmDash's set-terms request is not guarded by `_rev`, so setting terms on update could overwrite an editor's retagging unseen. Terms are assigned when the entry is created. No acceptance criterion depends on terms being set on update.
- The solution doc asked this phase to confirm that setting terms does not change `_rev`: confirmed from the source (terms live in the taxonomy tables; `_rev` is the content item's version and update time). The publisher stores the `_rev` of the entry write.
- Not run in this phase: EmDash itself. Two things rest on the integration test (task 8): whether an update that leaves out an optional key clears the old value, and whether an edit saved in the admin on a collection with revisions changes the item's `_rev` (the conflict rule depends on it; the test's blind `PUT` covers the REST path only). If an admin save does not change `_rev`, that needs a follow-up ticket before CP-09.
- A resend that removes an optional value (for example `endsAt`) sends no key for it. If EmDash merges field values on update, the old value stays on the entry. Left as it is until the integration test shows which; sending `null` for absent keys on update is a change inside `emdash-publisher.ts` only.
- The crash window between EmDash's answer and `recordDraft` (one local write) is as the solution doc describes; not closed in this ticket.
