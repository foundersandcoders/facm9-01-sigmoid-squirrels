# Issue 6 solution: CP-03 content server (ingest research batches into DuckDB)

Source: GitHub issue #6, spec `specs/content-platform.md` ("Content store" and "Interfaces" decisions), parent #3. Builds on the research contract (issue #5, `docs/designs/issue-5-solution.md`).

## Problem Statement

Research agents can now produce a research batch that matches the research contract, but there is nowhere to send it. Nothing stores research items and their sources, nothing stops the same event or news story entering twice, an agent cannot correct an item it sent before, and an operator cannot see what has arrived or how an item got to its present state. The later tickets (editorial checks, publishing to EmDash, the publication cycle) have no store to work on.

## Solution

A **content server**: a small HTTP service bound to 127.0.0.1 that owns one DuckDB file. An agent or operator submits a research batch. The server checks the batch envelope, then checks each research item on its own against the research contract, and answers with an ingest response: one result per item, `accepted` (created or updated), `duplicate` (with the id of the item it matches) or `invalid` (with issues). Accepted items and their sources are stored at stage `received`, and every change is written to an add-only audit log.

The API can also return one item with its history, list items by stage and count items per stage. A `content` CLI wraps the API for operators and agents: `content ingest <file>` and `content status`, with `--json` output and the factory CLI's exit codes.

## User Stories

1. As a research agent, I want to submit a batch and get one result per item, so that one bad item does not reject its neighbours.
2. As a research agent, I want an `invalid` result to carry field paths and messages, so that I can correct my output.
3. As a research agent, I want a `duplicate` result to name the item it matches, so that I know the story is already in the store.
4. As a research agent, I want to resend an item with the same `externalId` and have it updated, so that corrections reach the site.
5. As an operator, I want a repeated batch to create nothing new, so that the pipeline is safe to re-run.
6. As an operator, I want every change to an item recorded with time, actor, stage and reason, so that I can audit how an article got onto the site.
7. As an operator, I want `content status` to show how many items are in each stage, so that I can see the pipeline is healthy.
8. As an operator, I want `content ingest <file>` to send a batch file and show the result per item, so that I can load fixtures or an agent's output by hand.
9. As an agent driving the CLI, I want `--json` output and stable exit codes, so that I can act on the result without parsing text.
10. As the developer of the editorial checks (CP-04), I want to list items by stage and read one item with its history, so that I can pick up `received` items and show why an item was rejected.
11. As a developer, I want the server's port and database path to come from configuration, so that it runs beside the factory and the site without a clash.
12. As a developer, I want the API to run in process against an in-memory database, so that tests are fast and need no network.

## Acceptance criteria

Each is checked by a test that calls the API in process against an in-memory DuckDB, unless stated otherwise. "Fixture" means the research contract package's fixtures.

Ingest

1. Submitting a valid fixture batch to an empty store answers HTTP 200 with a body that parses with the contract's `parseIngestResponse`. It has the batch's `briefId`, and one result per item in batch order with `index`, `status: "accepted"`, `outcome: "created"`, the item's `externalId` and a non-empty `itemId`. Each item has a different `itemId`.
2. In a batch of one valid item and one invalid item (for example `sources: []`), the valid item is `accepted` and stored, and the other is `invalid` with the same `{ path, message }` issues that `parseResearchItem` gives for it, with paths relative to the item (`sources`, not `items.1.sources`). The `invalid` result carries `externalId` when the item has a non-empty string there. Nothing is stored for the invalid item.
3. A body that is not JSON, or a batch envelope that fails (for example `schemaVersion: 2`, or `items` missing), answers HTTP 400 with `{ "error": <text>, "issues": [...] }` (issues present for an envelope failure) and stores nothing.
4. A batch with `items: []` answers 200 with `results: []`.

Duplicates

5. Events: an item with a new `externalId` is `duplicate`, with `duplicateOf` equal to the stored item's id, when its normalised title, start date and normalised venue name all equal a stored event's. Titles and venue names that differ only in letter case, surrounding or repeated white space, punctuation or accents count as equal. Changing any one of the title's words, the start date or the venue name makes the item `accepted`.
6. News: an item with a new `externalId` is `duplicate` when the canonical URL of its first source equals a stored news item's. URLs that differ only in scheme (`http`/`https`), host letter case, a trailing slash, a fragment, tracking parameters (`utm_*`, `fbclid`, `gclid`) or the order of query parameters count as equal. A different path, or a different non-tracking query parameter, makes the item `accepted`. Only the first source counts: sharing a later source does not make a duplicate.
7. An event and a news item never match each other.
8. Two items in one batch with different `externalId` and the same dedupe key: the first is `accepted`, the second is `duplicate` of the first.
9. A duplicate changes nothing: the stored item, its sources and its history are the same before and after.

Resends

10. Sending an item again with the same `externalId` and a changed field (for example `summary`) is `accepted` with `outcome: "updated"` and the same `itemId` as before. Reading the item returns the new content and the new sources, and listing shows one item, not two.
11. Sending the same batch twice gives `outcome: "updated"` for every item the second time, the item count does not change, and no audit entry is added for an item whose content did not change.
12. A resend that changes the item's dedupe key to one held by another stored item is `duplicate` of that other item, and the stored item is not changed.
13. A resend that changes `kind` is `invalid` with one issue at path `kind`, and the stored item is not changed.
14. The same `externalId` twice in one batch: the first is handled normally, each later one is `invalid` with one issue at path `externalId`.

Storage and audit log

15. A created item's history has one entry with a time, the actor, stage `received` and a reason that names the brief. A resend that changes content adds one entry (stage `received`, a reason that says it was resent) and leaves earlier entries unchanged, in time order.
16. The actor comes from the request (the CLI's `--actor` flag or `CONTENT_ACTOR`, default `human`); the entry records it. A request without one is recorded with a fixed fallback actor.
17. The store's public interface has no way to change or delete an audit entry.
18. Opening a database file, ingesting a batch, closing it and opening it again (a temporary file, not in memory) keeps the items, sources and history, and a new batch can be ingested. Opening runs the schema statements again without error or data loss.
19. One batch is stored as one transaction: if storing fails part way, no item of that batch is stored.

Reading

20. `GET` of one item by id returns the item (id, `externalId`, `kind`, `stage`, `briefId`, created and updated times, the research item as last sent, its sources) and its history, oldest first. An unknown id answers 404 with `{ "error": ... }`.
21. Listing items with `stage=received` returns the stored items as summaries (id, `externalId`, `kind`, `title`, `stage`, updated time), newest update first. Listing with another valid stage (for example `published`) returns an empty list. A stage that is not one of the spec's seven answers 400. Listing without `stage` returns all items. `limit` caps the list (default 100, at most 500; out of range answers 400).
22. The status endpoint returns a count for each of the seven stages (zero when none) and the total.

CLI (tests run the CLI function against the in-process app through an injected `fetch`, as `cli/factory.test.ts` does)

23. `content ingest <file>` reads a batch file, submits it and prints one line per item with its status (and the matching id for a duplicate, the issues for an invalid item) plus a count line. With `--json` it prints exactly the ingest response as one JSON document.
24. `content ingest` exits 0 when no item is `invalid`, and 2 when at least one is; the result is still printed. A missing argument, an unreadable file or a file that is not JSON exits 2 without calling the API. An envelope the server refuses exits 2.
25. `content status` prints the count per stage and the total; with `--json` it prints the status document.
26. Errors follow the factory CLI: with `--json`, exactly one document `{ "error": ... }` on stdout; otherwise a message on stderr. Exit codes are the factory CLI's: 0 ok, 1 other or unreachable, 2 invalid input, 3 not found, 4 conflict, 5 refused. An unknown command exits 2; an unreachable server exits 1.
27. The CLI takes the server address from `--url`, then `CONTENT_URL`, then a default that matches the server's default port.

Server process

28. The server's start function listens on 127.0.0.1 only, on the port from `CONTENT_PORT` (default 8788), with the database at `CONTENT_DB` (default under `data/`, `:memory:` allowed). A test starts it on a free port and checks the bound address is 127.0.0.1.
29. `pnpm lint`, `pnpm typecheck` and `pnpm test` at the repository root cover the content server and pass. The tests use no network and no real clock value in assertions.

## Implementation Decisions

Placement

- A new workspace member for the content server under `apps/` (the name `content`, as `docs/PLAN.md` §5 lays out). Its source and tests sit in the member's `src` folder, which the root type-check and test configuration already cover, so neither configuration file changes.
- The member declares its own dependencies: Hono, the Hono Node server, the DuckDB Node API and zod at the versions the root already uses, and the research contract as a workspace dependency. The lockfile changes only by the new member's entries; no new third-party package is added.
- Root scripts start the server and run the CLI (`content`), like the factory's.
- The content server imports nothing from the factory's `server/`, `shared/`, `cli/` or `src/`. It follows their patterns, it does not share their code. The exit code values are restated in the content CLI.
- New test files, the root manifest and the lockfile are on the risk policy's always-human list, and the change is over 400 lines, so a person merges this pull request. Expected.

Modules

- **Store**: owns the DuckDB connection. One connection, a statement queue so concurrent requests do not interleave, transactions, and schema statements that run on every open (`CREATE ... IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`), as the factory's database module does. Its interface is small: ingest one validated batch, get an item with history, list by stage, count by stage, close. It never exposes SQL or an update of the audit log.
- **Dedupe key**: a pure function from a research item to a string key. No I/O.
- **App**: a function that builds the Hono app from a store, a clock and an id source. Validates every input; errors are `{ "error": ... }`.
- **CLI**: a pure function `(argv, io) => exit code` with all I/O (fetch, file reading, environment, output) injected, as the factory CLI is.
- **Entry point**: reads configuration from the environment, opens the store, serves on 127.0.0.1.

HTTP API (all under `/api`, loopback only, no auth of its own)

- `POST /api/batches`: body is a research batch. 200 with an ingest response; 400 for a body that is not JSON or an envelope that fails.
- `GET /api/items/:id`: the item and its history. 404 when unknown.
- `GET /api/items?stage=&limit=`: item summaries.
- `GET /api/status`: counts per stage and the total.
- The actor travels in a request header the content server names itself. It is a short non-empty string; an invalid value is a 400.

Ingest rules

- The envelope is parsed with the contract's batch-envelope parse; each item with the single-item parse. Issues are passed through unchanged.
- Items are handled in batch order inside one transaction, so a later item sees the earlier ones.
- Order of checks per valid item: (1) `externalId` already seen in this batch: `invalid`; (2) an item with this `externalId` exists: a resend; (3) otherwise a new item. For both (2) and (3) the dedupe key is compared against every other stored item, whatever its stage; a match gives `duplicate`.
- `externalId` identifies an item across the whole store (one deployment, one region), not per brief or per agent.
- A resend replaces the item's validated columns, raw JSON and source rows, keeps the id and creation time, sets the stage to `received` and adds an audit entry. A resend with identical content (compared on the validated item) writes nothing and still answers `updated`.
- The server's rules that the contract does not know (repeated `externalId` in a batch, changed `kind`) are reported as `invalid` with a fixed message, so the response still fits the contract.
- The item id is generated by the server and never changes.

Dedupe key

- Event: `event|<normalised title>|<start date>|<normalised venue name>`. News: `news|<canonical URL of sources[0]>`.
- Text normalisation: Unicode NFKD, combining marks removed, lower-cased, every run of characters that are not letters or digits turned into one space, trimmed.
- Start date: the calendar date as written in `startsAt` (the first ten characters, so in the offset the agent gave). The content server has no region configuration in this ticket; see Further Notes.
- Canonical URL: scheme set to `https`, host lower-cased, default port dropped, fragment dropped, `utm_*`, `fbclid` and `gclid` parameters dropped, remaining parameters sorted, trailing slash on the path dropped. The `www.` prefix is kept.
- The key is stored on the item in an indexed column and recomputed on every resend.

Schema (DuckDB, three tables in this ticket)

- `items`: id, external id (unique), kind, stage, brief id, region slug, title, dedupe key, the validated research item as JSON, created and updated times.
- `sources`: item id, position, url, title, publisher, retrieved time, excerpt. Rows show the item's current sources; a resend replaces them.
- `item_events`: sequence id, item id, time, actor, stage, reason. Insert only.
- `briefs`, `publications` and `settings` from the spec are left to the tickets that first use them. `briefId` is stored as given; it is not checked against a list of briefs.

Stages

- This ticket writes only the stage `received`. The seven stage names from the spec (`received`, `checked`, `staged`, `scheduled`, `published`, `rejected`, `withdrawn`) are declared once as a list, used to validate the `stage` filter and to shape the status counts. The lifecycle module with allowed moves is CP-04.

Configuration

- `CONTENT_PORT` (default 8788, next to the factory API's 8787), `CONTENT_DB` (default a file under `data/`), `CONTENT_URL` and `CONTENT_ACTOR` for the CLI. The clock and the id source are passed in, so tests fix them.

## Testing Decisions

- A good test here submits a batch through the HTTP API and reads only HTTP answers: the ingest response, the item with its history, the list, the status. It does not query DuckDB or call the store's internals.
- Seams, highest first:
  1. The Hono app in process (`app.request`) over a store opened on `:memory:`, with a fixed clock. Covers criteria 1 to 17 and 19 to 22. Prior art: `server/app.test.ts`.
  2. The CLI function with injected I/O whose `fetch` calls the in-process app and whose file reader returns fixture text. Covers criteria 23 to 27. Prior art: `cli/factory.test.ts`.
  3. The dedupe key function, table-driven, for the normalisation cases in criteria 5 and 6 (pairs that must be equal, pairs that must differ). The API tests keep one case of each kind; the table holds the rest.
- Two tests step outside in-memory: reopening a temporary database file (criterion 18) and starting the server on a free port to check the bound address (criterion 28). Both clean up after themselves.
- Criterion 19 (one transaction) is tested by making the store fail on a chosen item through an injected id source that throws, then checking nothing from the batch is listed.
- Batches come from the research contract's fixtures; a test changes one field of a fixture item to make a duplicate, a resend or an invalid item. No place name is written in content server code or tests beyond what the fixtures hold.
- Tests run in the root vitest run under the Node environment. No network, no real date in assertions.

## Out of Scope

- Editorial checks, the lifecycle module and any stage other than `received` being written (CP-04). Rejection reasons in `content status` come with CP-04.
- Checking `regionSlug` against the region, or `briefId` against a stored brief; creating or storing briefs.
- EmDash, the publisher, the `publications` table, the calendar, publish-now and move-to-slot endpoints (CP-05 onwards).
- One command that starts the site and the content server together (CP-10).
- Authentication. The server is reachable from loopback only.
- Pagination beyond `limit`, search and deleting items.
- Fuzzy duplicate detection (similar but not equal titles, the same story from two sources).
- Changing the research contract.

## Further Notes

- The ticket's wording "events: normalised title + start date + venue" leaves the normalisation and the date's time zone open. Suggested wording: "events: title and venue name compared without case, accents, punctuation or extra spaces, plus the calendar date written in `startsAt`".
- The start date uses the offset the agent wrote. Two agents writing the same late-evening event as `Z` and as a local offset would get different dates and both be accepted. Using the region's time zone would close that gap but needs the region configuration in the content server, which no ticket has given it yet.
- "Records every change in an audit log" is read as changes to stored items. Duplicates and invalid items change nothing and are not logged; the ingest response is their record.
- Suggested wording for the CLI criterion: "`content ingest <file>` exits 0 when no item is invalid and 2 when any is; duplicates do not fail it".
- Decisions made here that the spec leaves open are listed as questions for the decider: the start date's time zone, `externalId` scope, the unchanged resend, the changed `kind`, the ingest exit code, and which tables this ticket creates.
