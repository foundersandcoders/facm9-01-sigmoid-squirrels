# Issue 7 tasks: CP-04 editorial checks and the content lifecycle

Solution: `docs/designs/issue-7-solution.md`. Spec: `specs/content-platform.md`, "Content lifecycle". Terms: `GLOSSARY.md`, section "Content store". The design phase could not edit `GLOSSARY.md` (the edit was refused), so the implementer adds the terms listed under "Glossary terms to add" below.

Criterion numbers (C1 to C37) refer to the solution doc's acceptance criteria.

## Decisions already made (do not reopen)

| Point | Decision |
| --- | --- |
| Brief window | Briefs are registered (`POST /api/briefs`, `briefs` table, `content brief <file>`). An event whose brief is not registered fails `event_window` with a message that names the `briefId`. Ingest does not refuse an unknown `briefId` |
| What starts a check run | Only `POST /api/checks` and `content check`. Nothing at ingest, no timer |
| "Not in the past" | `startsAt` earlier than now fails `event_not_past`; equal to now passes. The rule sits in one pure function |
| `published_duplicate` | A guard on the dedupe key only, tested on the pure check function only |
| Resend of a `withdrawn` item | Content is updated and an audit entry written; the stage stays `withdrawn` |
| Recheck command | Not in this ticket. The lifecycle allows `rejected` to `received` for a later one |

## Design

### Modules and seams

All in `apps/content/src/`. Three new pure or near-pure **modules**, one new **adapter**, and wider interfaces on the store, the app and the CLI.

| Module | File | Interface | Depth |
| --- | --- | --- | --- |
| Lifecycle | `lifecycle.ts` (new; replaces `stages.ts`) | `STAGES`, `Stage`, `isStage`, `decideMove(from, to)` | Pure, no imports. Hides the table of allowed moves; callers never read it |
| Editorial checks | `checks.ts` (new) | `CHECKS`, `checkItem(input): CheckFailure[]` | Pure. Hides seven rules, their order, messages, paths, instant comparison and the limits |
| Check run | `check-run.ts` (new) | `runChecks(store, deps): Promise<CheckRunDoc>` | Hides gathering inputs, asking each distinct URL once with a concurrency limit, a throwing checker, and the write guard |
| URL checker (real adapter) | `url-checker.ts` (new) | `createUrlChecker({ fetch, timeoutMs }): UrlChecker` | Hides `HEAD` then `GET`, no redirects, the timeout, scheme refusal, error text. Never throws |
| Store | `store.ts` | Adds `moveItem`, `checkWork`, `saveBrief`, `latestRejections` | Still the only place with SQL. Every stage write goes through `decideMove` inside a transaction with its audit entry |
| App | `app.ts` | Adds `POST /api/checks`, `POST /api/briefs`; `checkUrl` in `AppDeps` | Thin: the check route calls `runChecks` |
| CLI | `cli.ts` | Adds `check`, `brief <file>`; `status` prints rejections | Same command table |

**Seams** the tests go at, highest first:

1. **The HTTP interface of the app**, in process: `createApp(store, { now, newId, checkUrl })` over `ContentStore.open(":memory:")`, with a fixed clock and a fake URL checker. Main test surface (C16 to C24, C27 to C29, C31, C33, C34).
2. **`runCli(argv, io)`** with `io.fetch` routed to the in-process app (C25, C26, C32).
3. **`checkItem(input)`**, table-driven (C5 to C15). Its own seam because three checks cannot fail on an item that passed ingest and `published_duplicate` cannot be reached through the API yet.
4. **`decideMove(from, to)`**, table-driven over all 49 pairs (C1 to C4).
5. **`createUrlChecker` with a fake `fetch`** (C35). The seam is the injected `fetch`.
6. **`store.moveItem`** called directly, for C30 only (no endpoint asks for an arbitrary move in this ticket).

Dependency categories (DEEPENING.md):

- The network for source URLs is a **true external** dependency: a port (`UrlChecker`) with two adapters, the real one (`createUrlChecker`) and the test's map-backed fake. Two adapters, so the seam is real.
- The clock is the existing `now` in `AppDeps` (two adapters: real, fixed).
- DuckDB stays **local-substitutable** (`:memory:`); no port on the store.
- Lifecycle and checks are **in-process**; tested directly through their interfaces.

### Choices compared

| Choice | Taken | Rejected | Why |
| --- | --- | --- | --- |
| Where the stage list lives | Move `STAGES`, `Stage`, `isStage` into `lifecycle.ts`; delete `stages.ts`; update the four imports | Keep `stages.ts` and re-export | One list in one file; the lifecycle module then has no import at all, which makes C1 trivially true |
| Shape of the lifecycle interface | One function `decideMove(from, to)` returning `{ ok: true }` or `{ ok: false, message }` | Exporting the table; `afterSuccess`-style functions as in `shared/lifecycle.ts` | Content moves are chosen by callers (checks, publisher, editor), not derived from one success path. One function, and the table stays private (locality) |
| Where the check run lives | Its own module `check-run.ts`, called by the route | In the route handler; inside the store | The route stays thin. The store must not hold a transaction across network calls, and must not know about URL checking. A later ticket (ingest, timer) can call the same function |
| How the run writes a result | The general `store.moveItem` with `ifUnchangedSince` | A special `store.applyCheckResult` | One write path for every stage change, so C30 and C21 are the same code. CP-05 and CP-09 reuse it |
| Store reads for a run | One method `checkWork()` returning the items at `received` (each with its registered brief or none) and the published dedupe keys, read in one transaction | `listReceived`, `getBrief`, `publishedKeys` as three methods | Smaller interface; one consistent read |
| Limits (140, 300, 500) | One `LIMITS` constant in `checks.ts`, pinned to the contract by a test (an item at the limit passes `parseResearchItem`, one over fails it) | Exporting the numbers from the research contract | The solution doc puts contract changes out of scope. The test fails if the two drift |
| Length measure | `String.length`, as zod's `.max()` does | Code points or graphemes | The check must agree with the contract on the same text |
| Default `checkUrl` in `createApp` | A checker that answers `{ error: "No URL checker configured" }` | Defaulting to the real one | An app built without the dependency (every CP-03 test) can never touch the network (C34). `startServer` passes the real adapter |
| `rejectedAt` | The item's `updated_at`: `moveItem` sets it, and a rejected item's row is not written again while it stays rejected | A sub-query on the audit log | One column, no join. If a later ticket writes a rejected row without moving it, switch to the audit log behind the same interface |
| Write guard token | `updated_at` as read (`ifUnchangedSince`) plus the lifecycle refusing the move if the stage changed | Comparing the stored item text | The solution doc names the update time; a changed resend always writes a new one |
| Brief upsert | No key on `briefs`; `DELETE` then `INSERT` in one transaction | Primary key with `INSERT OR REPLACE` | DuckDB checks index constraints eagerly inside a transaction (noted in the issue 6 tasks); delete plus insert on a keyed table can raise a false violation |
| Failures storage | A nullable JSON column `items.failures` | A `failures` table | Read and written whole, never queried by field |
| Test helpers | Local to each test file, as the CP-03 tests do | A shared helper file | Prior art; no non-test file for the test phase to own |

No ADR. Nothing here passes all three tests: `withdrawn` having no way out is a one-line table change, and the rest sit behind the store's or the check function's interface.

### Interfaces

`lifecycle.ts` (no imports, no `Date`)

```ts
export const STAGES = ["received", "checked", "staged", "scheduled", "published", "rejected", "withdrawn"] as const;
export type Stage = (typeof STAGES)[number];
export function isStage(value: string): value is Stage;

export type MoveDecision = { ok: true } | { ok: false; message: string };
/** Never throws for two valid stages. A refusal's message names both: `Cannot move from rejected to published`. */
export function decideMove(from: Stage, to: Stage): MoveDecision;
```

Private table (C2):

```ts
const MOVES: Record<Stage, readonly Stage[]> = {
  received: ["checked", "rejected"],
  checked: ["staged", "received"],
  staged: ["scheduled", "withdrawn", "received"],
  scheduled: ["published", "staged", "withdrawn", "received"],
  published: ["withdrawn", "received"],
  rejected: ["received"],
  withdrawn: [],
};
```

`checks.ts` (imports only types from the contract and `dedupeKey`)

```ts
export const CHECKS = [
  "required_fields", "length_limits", "end_after_start", "event_window",
  "event_not_past", "sources_reachable", "published_duplicate",
] as const;
export type CheckName = (typeof CHECKS)[number];
export interface CheckFailure { check: CheckName; message: string; path?: string }

/** What a URL answered: an HTTP status, or why there was none. */
export type UrlAnswer = { status: number } | { error: string };

export const LIMITS = { title: 140, summary: 300, excerpt: 500 } as const;

export interface CheckInput {
  item: ResearchItem;
  briefId: string;                          // the item does not carry it; needed for the C10 message
  brief: ResearchBrief | undefined;         // the registered brief, or none
  now: Date;
  urlAnswers: ReadonlyMap<string, UrlAnswer>;   // keyed by source url as written
  publishedKeys: ReadonlySet<string>;       // dedupe keys of other items at published
}
/** Every check runs. Failures come out in CHECKS order, then in field or source order. Empty means passed. */
export function checkItem(input: CheckInput): CheckFailure[];
```

Rules, paths and messages (messages are fixed text plus the values shown):

| Check | Fails when | `path` | Message |
| --- | --- | --- | --- |
| `required_fields` | `title`, `summary` or `body` is not a string or is empty after `trim()`; `sources` is empty. One failure per field | `title`, `summary`, `body`, `sources` | `Required` |
| `length_limits` | `title.length > 140`, `summary.length > 300`, a source `excerpt.length > 500` | `title`, `summary`, `sources.<i>.excerpt` | `Longer than <limit> characters` |
| `end_after_start` | Event with `endsAt` and `Date.parse(endsAt) <= Date.parse(startsAt)` | `event.endsAt` | `Must be after startsAt` |
| `event_window` | Event and no brief | none | `Brief "<briefId>" is not registered, so the window cannot be checked` |
| `event_window` | Event, brief known, `startsAt < window.from` or `startsAt >= window.to` (instants) | `event.startsAt` | `Outside the brief window (<from> to <to>)` |
| `event_not_past` | Event and `Date.parse(startsAt) < now.getTime()` | `event.startsAt` | `Starts in the past` |
| `sources_reachable` | For each source: the answer is missing, is an error, or its status is outside 200 to 399. One failure per failing source | `sources.<i>.url` | `<url> answered <status>` or `<url> did not answer: <error>` |
| `published_duplicate` | `publishedKeys.has(dedupeKey(item))` | none | `Duplicate of a published item` |

News items skip the three event checks. `bookingUrl` and image URLs are not looked at.

`url-checker.ts`

```ts
export type UrlChecker = (url: string) => Promise<UrlAnswer>;
export const DEFAULT_URL_TIMEOUT_MS = 10_000;
export function createUrlChecker(options: { fetch: typeof fetch; timeoutMs: number }): UrlChecker;
```

- Protocol other than `http:` or `https:` (or a URL that does not parse): `{ error: "Not an http or https URL" }`, `fetch` is not called.
- `fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) })`. Status 405 or 501: one more call with `method: "GET"`, and that answer is the answer (cancel its body: `res.body?.cancel()`).
- A rejected `fetch` whose error name is `TimeoutError` or `AbortError`: `{ error: "Timed out after <timeoutMs> ms" }`. Any other rejection: `{ error: <message> }`. The returned function never rejects.
- This file is the only one in `apps/content/src` (outside `bin.ts`) that names `fetch`.

`check-run.ts`

```ts
export interface CheckRunDeps { now: () => Date; checkUrl: UrlChecker; actor: string }
export function runChecks(store: ContentStore, deps: CheckRunDeps): Promise<CheckRunDoc>;
```

Steps:

1. `const { items, publishedKeys } = await store.checkWork()`. No items: return `{ results: [], checked: 0, rejected: 0 }` without calling `checkUrl` or `now` more than once.
2. `const at = deps.now()`, read once; every item is judged against it and every move is stamped with it.
3. Collect the distinct source URLs of all items. Ask each once, at most 4 at a time (`URL_CONCURRENCY = 4`), into a `Map<string, UrlAnswer>`. A `checkUrl` that throws or rejects gives `{ error: <message> }` for that URL.
4. For each item, in the order `checkWork` gave: `failures = checkItem(...)`; `to = failures.length ? "rejected" : "checked"`; `store.moveItem(item.id, { to, actor, at: at.toISOString(), reason, failures, ifUnchangedSince: item.updatedAt })`.
   - Reason for `checked`: `Passed the editorial checks`. For `rejected`: `Failed the editorial checks: ` then each `<check>: <message>` joined with `; `.
   - `moveItem` answers `{ ok: false }` (resent or moved meanwhile): the result is dropped; the item is not in `results`.
5. Return `results` (one `CheckResult` per written move) and the two counts.

`store.ts` (additions)

```ts
export interface MoveRequest {
  to: Stage; actor: string; at: string; reason: string;
  failures?: CheckFailure[];       // stored only when `to` is "rejected"; any other move clears the column
  ifUnchangedSince?: string;       // refuse unless the item's updatedAt still equals this
}
export type MoveResult = { ok: true } | { ok: false; message: string };
export interface CheckCandidate {
  id: string; externalId: string; briefId: string; updatedAt: string;
  research: ResearchItem; brief: ResearchBrief | undefined;
}

class ContentStore {
  moveItem(id: string, move: MoveRequest): Promise<MoveResult>;
  checkWork(): Promise<{ items: CheckCandidate[]; publishedKeys: string[] }>;   // items at received, oldest updatedAt first, then id
  saveBrief(brief: ResearchBrief, at: string): Promise<void>;                  // replaces a stored brief with the same briefId
  latestRejections(limit: number): Promise<Rejection[]>;                       // items now at rejected, newest first, then id
}
```

Facts that are part of the store's interface:

- `moveItem` is one transaction: read the item's stage and `updated_at`; unknown id, a changed `updated_at`, or `decideMove(current, to)` refusing gives `{ ok: false, message }` and writes nothing (C30). Otherwise it sets `stage`, `failures` and `updated_at = at`, and inserts the audit entry (`at`, `actor`, `to`, `reason`).
- `moveItem` and the resend path in `ingest` are the only code that writes `stage`, and both ask `decideMove`. There is still no method that changes or deletes an audit entry or runs SQL.
- `ingest`, changed resend (rule 6 of the issue 6 tasks), now reads the stored `stage`:
  - stage is `received`: as before (stays `received`).
  - `decideMove(stage, "received")` allows: stage becomes `received`.
  - refused (`withdrawn`): the stage stays; the audit entry carries that stage and the reason `Resent in brief <briefId>; stays withdrawn`.
  - In every case the content, sources and `updated_at` are written and `failures` is cleared. `#audit` takes the stage as a parameter.
- An identical resend still writes nothing (CP-03 C11), so a rejected item keeps its failures (C29).
- `getItem` returns `item.failures`: the stored list when the stage is `rejected`, otherwise `[]`.

Schema, appended to `SCHEMA` (C36):

```sql
ALTER TABLE items ADD COLUMN IF NOT EXISTS failures JSON;
CREATE TABLE IF NOT EXISTS briefs (
  brief_id VARCHAR NOT NULL,
  brief JSON NOT NULL,
  stored_at VARCHAR NOT NULL
);
```

`api.ts` (additions; `Stage` now imported from `./lifecycle`, `CheckFailure` from `./checks`, both as types)

```ts
export interface StoredItem { /* as before */ failures: CheckFailure[] }
export interface Rejection { id: string; externalId: string; title: string; rejectedAt: string; failures: CheckFailure[] }
export interface StatusDoc { stages: Record<Stage, number>; total: number; rejections: Rejection[] }   // at most 10
export interface CheckResult { itemId: string; externalId: string; stage: "checked" | "rejected"; failures: CheckFailure[] }
export interface CheckRunDoc { results: CheckResult[]; checked: number; rejected: number }   // POST /api/checks
export interface BriefDoc { briefId: string }                                                // POST /api/briefs
```

`app.ts`

```ts
export interface AppDeps { now?: () => Date; newId?: () => string; checkUrl?: UrlChecker }
```

| Request | Answer |
| --- | --- |
| `POST /api/checks` (no body) | 200 `CheckRunDoc`. The actor header is validated as elsewhere and recorded on each move |
| `POST /api/briefs` | 200 `{ briefId }`. 400 `{ error: "Body is not JSON" }`. 400 `{ error: "Invalid brief", issues }` when `parseResearchBrief` fails. Stored with `now().toISOString()` |
| `GET /api/items/:id` | `item.failures` added |
| `GET /api/status` | `rejections` added: `store.latestRejections(10)` |

`server.ts` and `main.ts`

```ts
startServer(options: { port: number; dbPath: string; urlTimeoutMs?: number })
// builds createUrlChecker({ fetch: globalThis.fetch, timeoutMs: urlTimeoutMs ?? DEFAULT_URL_TIMEOUT_MS }) and passes it as checkUrl
```

`main.ts` reads `CONTENT_URL_TIMEOUT_MS` (default 10000; not a whole number above 0: print an error and exit 1, as for `CONTENT_PORT`).

`cli.ts`

- A shared helper reads a file and parses JSON (exit 2 on a read error or text that is not JSON, before any request); `ingest` and `brief` both use it.
- `content brief <file>`: `POST /api/briefs`. Text: `Registered brief <briefId>`. `--json`: the document. A 400 from the server is exit 2 through the existing `exitFor`.
- `content check`: `POST /api/checks`. Exit 0 always on a 200. Text, one line per item, each failure indented under it, then a count line:
  ```
  <externalId>  checked
  <externalId>  rejected
    event_window: Outside the brief window (...) (event.startsAt)
    sources_reachable: https://... answered 404 (sources.1.url)
  2 items: 1 checked, 1 rejected
  ```
  The ` (<path>)` suffix is left off when a failure has no path.
- `content status`: the count rows as now. When `rejections` is not empty, add an empty line, `Latest rejections`, then per item `<id>  <externalId>  <title>  <rejectedAt>` and the same indented failure lines. With no rejections the text is byte-for-byte what it is today.
- One function formats a failure line; `check` and `status` share it.

## Files

New, under `apps/content/src/`:

| File | Holds |
| --- | --- |
| `lifecycle.ts` | Stages and `decideMove` |
| `checks.ts` | `checkItem`, `CHECKS`, `LIMITS`, `CheckFailure`, `UrlAnswer` |
| `url-checker.ts` | `UrlChecker`, `createUrlChecker`, `DEFAULT_URL_TIMEOUT_MS` |
| `check-run.ts` | `runChecks` |
| `lifecycle.test.ts` | Seam 4 |
| `checks.test.ts` | Seam 3 |
| `url-checker.test.ts` | Seam 5 |
| `check-run.test.ts` | Seams 1 and 6 |

Changed:

| File | Change |
| --- | --- |
| `stages.ts` | Deleted; its contents move to `lifecycle.ts` |
| `api.ts`, `app.ts`, `cli.ts`, `store.ts` | Import stages from `./lifecycle`; the additions above |
| `server.ts`, `main.ts` | Build and pass the real URL checker; `CONTENT_URL_TIMEOUT_MS` |
| `app.test.ts` | C17 method list becomes `checkWork, close, constructor, countByStage, getItem, ingest, latestRejections, listItems, moveItem, saveBrief`; the two `GET /api/status` `toEqual` assertions gain `rejections: []` |
| `cli.test.ts` | Harness takes `now` and `checkUrl`; new cases for C25, C26, C32 |
| `store-file.test.ts` | New case for C36 |
| `GLOSSARY.md` | The terms under "Glossary terms to add" |

Not changed: the research contract, root `package.json`, the lockfile, anything outside `apps/content` except the glossary and the two design docs.

Expected risk: high (test files, over 400 lines). A person merges it.

## Glossary terms to add

In `GLOSSARY.md`, section "Content store", after **Stage**. No implementation detail in the glossary.

- **Lifecycle**: The rule that says which stage may follow which. Every stage change goes through it; a move it does not allow is refused. _Avoid_: workflow, state machine
- **Move**: A change of an item's stage, recorded in the audit log. _Avoid_: transition
- **Editorial check**: One fixed rule an item must meet before it can go on to the site: required fields, length limits, end after start, event window, event not in the past, sources reachable, not a duplicate of a published item. No model is involved. _Avoid_: validation (that is the research contract's, at ingest)
- **Check run**: One pass of every editorial check over every item at received. Each item moves to checked, or to rejected with its failures. An operator starts it.
- **Failure**: One editorial check an item did not meet: the check's name, a message and, where it applies, the path of the field. A rejected item keeps every failure of its last check run. _Avoid_: issue (a fault found when parsing), error
- **Registered brief**: A research brief the content server has stored, so that events sent for it can be checked against its window. An event whose brief is not registered is rejected.
- Sharpen **Resend**: add "A resend that changes the item sends it back to received, to be checked again; a withdrawn item stays withdrawn."

## Tasks

Work test-first, one task at a time. Start every test file with `// @vitest-environment node`. Import the contract by relative path, as the existing files do. Run `pnpm lint`, `pnpm typecheck` and `pnpm test` after each task.

Test data: items from `validBatches()` (`mixed`: one event starting `2030-05-10T18:00:00+01:00`, one news item), the brief from `demoBrief()` (window `2030-05-01T00:00:00+01:00` to `2030-06-01T00:00:00+01:00`). The new tests' clock starts at `2030-05-02T09:00:00.000Z` and adds one second per call, so the fixture event is inside the window and not in the past. (The CP-03 tests' clock starts on 1 June 2030; do not reuse it for check tests.) The fake URL checker is built from a `Record<string, UrlAnswer>`, answers `{ status: 200 }` for a URL it does not list, and records every URL it is asked.

### 1. Lifecycle (C1 to C4)

Write `lifecycle.ts`; delete `stages.ts`; fix the four imports.

Tests (`lifecycle.test.ts`), through `decideMove` and `STAGES` only:

- `STAGES` equals the seven names in order.
- C2: an `ALLOWED` list of the 14 pairs written out in the test. `it.each` over all 49 ordered pairs of `STAGES`: `decideMove(from, to).ok` equals whether the pair is in `ALLOWED`. Assert the cross product has 49 pairs and 14 are allowed.
- C3: for a refused pair (`rejected`, `published`) the answer is `{ ok: false, message }` and the message contains both stage names. No pair of valid stages throws (the loop above runs without a `try`). Each stage to itself is refused.
- C4, by name: `rejected` to `staged`, `scheduled`, `published` are refused; the only `from` for which `to = "published"` is allowed is `scheduled`; `withdrawn` allows nothing.
- C1: read `lifecycle.ts` as text (`readFileSync` next to the test) and assert it has no `import` statement and does not contain `Date`.

### 2. Editorial checks (C5 to C15)

Write `checks.ts`.

Tests (`checks.test.ts`), through `checkItem` only. A helper `input(changes)` builds a `CheckInput` from the fixture event, `demoBrief()`, `now = 2030-05-02T09:00:00Z`, a map with `{ status: 200 }` for each of the item's source URLs and an empty key set.

- C5: the fixture event has `[]`. The fixture news item with its URLs at 200 has `[]`.
- C6: `title` `""`, `title` `"   "`, the same for `summary` and `body`, `sources: []`: each gives exactly one `required_fields` failure with the field's path. All four at once give four failures.
- C7: `title` of 141 characters fails `length_limits` at `title`; 140 passes. `summary` 301 fails, 300 passes. Second source `excerpt` of 501 fails at `sources.1.excerpt`; 500 passes.
- Limits pinned to the contract: for each of the three fields, the item at `LIMITS` passes `parseResearchItem` and the item one character over fails it.
- C8: `endsAt` equal to `startsAt`, and earlier, fail `end_after_start` at `event.endsAt`. The same instant written with another offset also fails. No `endsAt` passes.
- C9: `startsAt` one second before `window.from` fails `event_window` at `event.startsAt`; equal to `from` passes; equal to `to` fails; one second before `to` passes. `from` written as `2030-04-30T23:00:00Z` (same instant, other offset) gives the same answers. (Use a `now` before the start so `event_not_past` stays quiet, and drop `endsAt`.)
- C10: `brief: undefined` gives one `event_window` failure whose message contains the `briefId`.
- C11: `now` one second after `startsAt` fails `event_not_past`; `now` equal to `startsAt` passes; `now` before passes.
- C12: the news item with `brief: undefined`, `news.happenedAt` in 2020 and `now` in 2031 has `[]`.
- C13: statuses 200, 204, 301, 399 pass; 199, 400, 404, 500 fail; `{ error: "ECONNREFUSED" }` and `{ error: "Timed out after 10000 ms" }` fail; a URL missing from the map fails. Each failure has path `sources.<i>.url` and a message containing the URL and the status or error text. An item with three sources of which the second and third fail has exactly two failures, paths `sources.1.url` and `sources.2.url`.
- C14: `publishedKeys` containing `dedupeKey(item)` gives one `published_duplicate`; a set with another key gives none.
- C15: an event before the window, in the past and with one dead source has exactly `event_window`, `event_not_past`, `sources_reachable`, in that order. An input that fails all seven checks lists them in `CHECKS` order.

### 3. Real URL checker (C35)

Write `url-checker.ts`.

Tests (`url-checker.test.ts`), with a fake `fetch` that records `(url, init)` and returns `new Response(null, { status })` or rejects. No socket.

- 200, 301 and 404 come back as `{ status }`; each made one call with `method: "HEAD"`, `redirect: "manual"` and a `signal`.
- 405 then 200: two calls, the second `GET`; answer `{ status: 200 }`. 501 behaves the same. `GET` answering 405 again gives `{ status: 405 }` (two calls, no loop).
- `fetch` rejecting with `new TypeError("fetch failed")` gives `{ error }` containing `fetch failed`.
- `fetch` rejecting with a `DOMException` named `TimeoutError` gives an error that contains `Timed out` and the configured `timeoutMs`.
- `ftp://files.example/a` and `not a url` give `{ error }` and no call.
- The checker's promise never rejects in any case above.

### 4. Store: moves, briefs, schema; app: briefs and failures (C30, C31, C36, part of C23)

Extend `store.ts` (schema lines, `moveItem`, `saveBrief`, `checkWork`, `latestRejections`, `failures` in `getItem`, the resend path through `decideMove`). Add `POST /api/briefs`. Update the C17 list and the two status assertions in `app.test.ts`.

Tests (`check-run.test.ts`, describe blocks "briefs" and "store moves"):

- C31: `POST /api/briefs` with `demoBrief()` answers 200 `{ briefId }`. A brief with `maxItems: 0` answers 400 with `error` and `issues` equal to `parseResearchBrief(thatBrief).issues`; a later event for that `briefId` is still rejected as not registered (nothing was stored). Body `not json` answers 400. Sending the brief again with a narrower window answers 200, and a following check run uses the new window (the replace is seen through behaviour).
- C30: ingest the event, then `store.moveItem("item-1", { to: "published", actor: "t", at, reason: "x" })` answers `{ ok: false }` with a message naming `received` and `published`; `GET /api/items/item-1` equals its snapshot from before. `moveItem` with a wrong `ifUnchangedSince`, and for an unknown id, also answer `{ ok: false }` and change nothing. An allowed move (`received` to `checked`) answers `{ ok: true }`, and the item shows stage `checked` and a second history entry.
- C23 (empty case): a `received` item has `failures: []`.

Test (`store-file.test.ts`, C36): create a database file with `DuckDBInstance.create(path)` from `@duckdb/node-api`, run the CP-03 schema (the `SCHEMA` text as it is on the base branch, copied into the test) and insert one item row, one source row and one audit row by SQL; close it. Then `ContentStore.open(path)`: `GET /api/items/:id` returns the item, its source, its one history entry and `failures: []`; `POST /api/briefs` answers 200; `POST /api/checks` with a fake checker moves the item; `GET /api/status` has `rejections`. This is the one place a test writes SQL, because an old file cannot be made through the current interface.

### 5. Check run (C16 to C22, C33, C34)

Write `check-run.ts`, `POST /api/checks`, `checkUrl` in `AppDeps`, `rejections` in `GET /api/status`.

Tests (`check-run.test.ts`). A helper `openTestApp({ answers })` returns `{ app, store, asked }` with the May clock, sequential ids and the fake checker; `registerBrief(app)` posts `demoBrief()`; `runCheck(app, actor?)` posts `/api/checks` and returns the body.

- C16: brief registered, `mixed` batch ingested, all URLs 200: 200 with two results (`itemId`, `externalId`, `stage: "checked"`, `failures: []`), `checked: 2`, `rejected: 0`. On an empty store: `{ results: [], checked: 0, rejected: 0 }`.
- C17: the event's history gains one entry `{ stage: "checked", actor: <the run's header>, at: <the clock value of the run> }`; status counts `checked: 2`, `received: 0`. All items of one run carry the same `at`.
- C18 and C15 through the API: an event with `startsAt` `2030-04-20T18:00:00+01:00` (no `endsAt`) and its second source at 404 is `rejected`; the result's failures are `event_window`, `event_not_past`, `sources_reachable` in order; the history entry has stage `rejected` and a reason containing all three names.
- Whitespace: an event whose `title` is `"   "` (the contract accepts it) is rejected with `required_fields` at `title`.
- C19: a second run answers no results; no history entry is added; `asked` did not grow.
- C20: two items that share one source URL plus one each: `asked` holds each distinct URL exactly once. With one item at `checked` and a new one at `received`, the next run asks only the new item's URLs.
- C21: a checker that, on its first call, submits a changed resend of the item through `app` before answering. The run's `results` do not include the item; it is at `received` with the new content and `failures: []`; its history has no `checked` or `rejected` entry. The next run (plain checker) gives a result for it.
- C22: a checker that throws for one URL and rejects for another: the run answers 200; those items are `rejected` with `sources_reachable`; the other items are `checked`.
- C33: with the brief registered, the fixture event is `checked`; an event with a new `externalId`, another title and `startsAt` `2030-06-02T10:00:00+01:00` is `rejected` with `event_window` at `event.startsAt`. With no brief registered the fixture event is `rejected` and the message contains the `briefId`; the news item in the same run is `checked`.
- C23: `GET /api/items/:id` of a rejected item has `failures` equal to the run's result for it, each with `check`, `message` and, where given, `path`.
- C24: `GET /api/status` has `rejections` with `id`, `externalId`, `title`, `rejectedAt` (the run's clock value) and `failures`. After 12 news items are rejected over two runs (a dead first source each; 6 per run), `rejections` has 10 entries, those of the later run first. With nothing rejected it is `[]`.
- `GET /api/items?stage=rejected` lists the rejected items.
- C34: an app built with no `checkUrl` rejects every item with `sources_reachable` (`No URL checker configured`), proving the default never reaches the network. No assertion in the file uses the real date.

### 6. Resends (C27 to C29)

Tests (`check-run.test.ts`):

- C27: event with a dead source is rejected; resend it with that source replaced by a live one: `accepted` / `updated`, stage `received`, `failures: []`; the next run moves it to `checked`. History stages in order: `received`, `rejected`, `received`, `checked`.
- C28: a `checked` event resent with `startsAt` outside the window is at `received`, then `rejected` after the next run.
- C29: an identical resend of a rejected item: the item document (stage, failures, history, `updatedAt`) equals its snapshot from before, and a following run returns no result for it.
- Withdrawn resend, through the store seam: ingest, `moveItem` along `checked`, `staged`, `withdrawn`; send a changed resend: `accepted` / `updated`; the item has the new content, stage `withdrawn`, and a new history entry with stage `withdrawn` whose reason contains `Resent`.

### 7. CLI (C25, C26, C32)

Extend `cli.ts`. Extend the harness in `cli.test.ts` so a test can pass `now` and `checkUrl` to the app. Use news items for rejections (a dead source), so the harness clock does not matter.

- C26: `check` after ingesting one news item with live sources and one with a dead first source: exit 0; a line with the first `externalId` and `checked`; a line with the second and `rejected`, followed by a line containing `sources_reachable` and the URL; a count line matching `/2 items: 1 checked, 1 rejected/`. `check --json`: one document equal in shape to `CheckRunDoc` (`results`, `checked`, `rejected`). `check` on an empty store: exit 0 and `0 items`. The request is `POST` and carries the actor header.
- C25: `status` with no rejections prints exactly the lines it printed before (seven stage lines and the total, nothing else). After the rejection above: the counts, then a line `Latest rejections`, a line with the item's `externalId` and title, and a line with `sources_reachable`. `status --json` equals `GET /api/status` and has `rejections`.
- C32: `brief brief.json` with `demoBrief()`: exit 0, output names the `briefId`, one `POST` to `/api/briefs`. `brief` with no file, an unknown path and a file of `not json`: exit 2 and no request. A brief with `maxItems: 0`: exit 2 and the error names `maxItems`. `brief --json`: one document `{ briefId }`.
- `--help` lists `check` and `brief <file>`.

### 8. Server entry (C35 configuration)

`server.ts` builds the real URL checker and passes it; `main.ts` reads `CONTENT_URL_TIMEOUT_MS`. The existing `server.test.ts` still passes (it never starts a check run). No new test: the entry files hold no logic beyond reading the environment.

### 9. Final gate (C37)

- `pnpm lint`, `pnpm typecheck`, `pnpm test` pass at the root.
- `fetch` is named only in `url-checker.ts`, `server.ts` (passing `globalThis.fetch`), `cli.ts` (`io.fetch`) and `bin.ts`. `new Date()` with no argument appears only as the `now` default in `app.ts`.
- `stage =` is written in SQL only by `moveItem`, the insert of a new item and the resend path.
- No file under `apps/content/` imports from the factory's `server/`, `shared/`, `cli/` or root `src/`.
- `GLOSSARY.md` has the terms under "Glossary terms to add", and they match code and comments: lifecycle, move, editorial check, check run, failure, registered brief.

## Criterion to test map

| Criterion | Test file | Seam |
| --- | --- | --- |
| C1 to C4 | `lifecycle.test.ts` | `decideMove` |
| C5 to C15 | `checks.test.ts` (C15 also in `check-run.test.ts`) | `checkItem` |
| C16 to C24, C27 to C29, C31, C33, C34 | `check-run.test.ts` | App HTTP interface |
| C30 | `check-run.test.ts` | `store.moveItem` |
| C25, C26, C32 | `cli.test.ts` | `runCli` |
| C35 | `url-checker.test.ts` | `createUrlChecker` with a fake `fetch` |
| C36 | `store-file.test.ts` | App HTTP interface over a file made with the old schema |
| C37 | The root gate (task 9) | |

Ticket criteria:

| Ticket criterion | Covered by |
| --- | --- |
| Pure lifecycle with tests for every allowed and refused move | C1 to C4 |
| The six checks | C5 to C15, C33 |
| A rejected item lists every failed check; reasons in the API and `content status` | C15, C18, C23 to C25 |
| A resent item goes through the checks again | C27, C28 |
| URL checks and the clock through interfaces | C34, C35 |

## Browser plan

None. The content server has no page; nothing in the local app changes.

## Notes for the reviewer

- Every item of the decider's feedback is applied as decided; see the table at the top.
- Two CP-03 assertions change because the interface grew, not because behaviour changed: the store's method list (C17 there) and the exact `GET /api/status` body, which gains `rejections: []`.
- The contract's `text` accepts a white-space-only string, so `required_fields` can fail through the API for a blank `title`, `summary` or `body`. That is intended and tested in task 5.
- `moveItem` sets `updatedAt`, so a checked or rejected item moves to the top of `GET /api/items`. An identical resend still leaves `updatedAt` alone.
- The limits are written once in `checks.ts` and pinned to the contract by a test, since the contract does not export them and is out of scope to change.
- DuckDB was not run in this phase. If `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` with a `JSON` type misbehaves on an old file, use `VARCHAR` for `failures` and parse it in the store; the interface and tests do not change.
