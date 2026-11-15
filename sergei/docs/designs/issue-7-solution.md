# Issue 7 solution: CP-04 editorial checks and the content lifecycle

Source: GitHub issue #7, spec `specs/content-platform.md` ("Content lifecycle" decisions, user stories 13, 18, 20, 25), parent #3. Builds on the content server (issue #6, `docs/designs/issue-6-solution.md`).

## Problem Statement

The content server stores every accepted research item at stage `received` and nothing moves it on. There is no rule for which stage may follow which, so the later tickets (drafts in EmDash, the publication cycle) have nothing to rely on. Nothing looks at an item's dates or its sources before it would go to the site: an event that has already started, an event outside the brief's window or an item whose source link is dead would pass straight through. An editor or operator cannot see why an item was stopped, because nothing stops one.

## Solution

Two things, both in the content server.

A **lifecycle**: a pure module that names the seven stages and says, for any pair of stages, whether the move is allowed. Every stage change in the store goes through it.

**Editorial checks**: plain, deterministic code that looks at each `received` item and moves it to `checked`, or to `rejected` with every check it failed. The checks are: required fields, length limits, end after start, event start inside the brief window, event start not in the past, every source URL reachable, and not a duplicate of a published item. An operator starts a check run with `content check` (or the API). A resent item returns to `received`, so the next run checks it again.

The reasons for a rejection are kept on the item. They show when reading the item through the API, and `content status` lists the latest rejections under the stage counts.

To know a brief's window, the content server now stores research briefs: an operator registers one with `content brief <file>`.

## User Stories

1. As an editor, I want to see why an item was rejected, so that I can fix the research or publish it myself.
2. As an editor, I want a rejected item to list every check it failed, not only the first, so that one correction round is enough.
3. As an operator, I want `content status` to show the latest rejections with their reasons, so that I can see the pipeline is healthy.
4. As an operator, I want `content check` to run the editorial checks on everything that is waiting, so that I decide when the server calls out to source URLs.
5. As an operator, I want to register a research brief, so that events are checked against its window.
6. As an operator, I want every stage change recorded with time, actor and reason, so that I can audit how an item was checked or rejected.
7. As a research agent, I want a corrected resend to be checked again, so that a rejected item can still reach the site.
8. As a reader, I do not want events that have already started, or items whose sources do not answer, so that I can trust the site.
9. As the developer of the publisher (CP-05) and the publication cycle (CP-09), I want one module that says which stage moves are allowed, so that no code path can publish a rejected item.
10. As a developer, I want the URL check and the clock passed in, so that tests need no network and no real date.

## Acceptance criteria

Criteria 1 to 4 are checked on the lifecycle module directly, 5 to 14 on the check function directly, the rest through the HTTP API in process over an in-memory DuckDB with a fake URL checker and a fixed clock, unless stated otherwise.

Lifecycle

1. The lifecycle module exports the seven stages and one decision function for a move from one stage to another. It imports no I/O module and reads no clock.
2. A table-driven test covers all 49 ordered pairs of stages. Exactly these moves are allowed; every other pair, including a stage to itself, is refused:
   - `received` → `checked`, `rejected`
   - `checked` → `staged`, `received`
   - `staged` → `scheduled`, `withdrawn`, `received`
   - `scheduled` → `published`, `staged`, `withdrawn`, `received`
   - `published` → `withdrawn`, `received`
   - `rejected` → `received`
   - `withdrawn` → none
3. A refused move answers with a refusal that names both stages; it does not throw for a pair of valid stages.
4. `rejected` cannot move to `staged`, `scheduled` or `published`, and nothing reaches `published` except from `scheduled` (asserted by name as well as by the table).

Editorial checks (pure function: item, its brief or none, the time now, URL answers, dedupe keys of published items)

5. A valid fixture event with its fixture brief, a time before its start, every URL answering 200 and no published items has no failures.
6. Required fields: an item with an empty or white-space-only `title`, `summary` or `body`, or with no sources, fails `required_fields`, with one failure per field, each naming its path.
7. Length limits: `title` over 140 characters, `summary` over 300 or a source `excerpt` over 500 fails `length_limits`, naming the path. Exactly at the limit passes.
8. End after start: an event whose `endsAt` is the same instant as `startsAt` or earlier fails `end_after_start`. No `endsAt` passes.
9. Brief window: an event whose `startsAt` is before the brief's `window.from`, or at or after `window.to`, fails `event_window`. `startsAt` equal to `from` passes. Instants are compared, so a different offset for the same instant gives the same answer.
10. An event whose brief is not known fails `event_window` with a message that names the `briefId`.
11. Not in the past: an event whose `startsAt` is an earlier instant than the time now fails `event_not_past`. Equal to now passes.
12. News items are not given the three event checks (`end_after_start`, `event_window`, `event_not_past`); a news item with an unknown brief and an old `happenedAt` has no failures.
13. Sources reachable: a source URL passes when its answer has a status from 200 to 399. Any other status, a network error or a timeout fails `sources_reachable`, with one failure per failing source that names the path (`sources.1.url`), the URL and the status or the error. An item with three sources of which two fail has two such failures.
14. Published duplicate: an item whose dedupe key is in the given set of published items' keys fails `published_duplicate`.
15. Every check runs on every item: an event that is outside the window, in the past and has one dead source is rejected with all three failures.

Check run

16. `POST /api/checks` checks every item at `received` and answers 200 with one result per item (`itemId`, `externalId`, the new stage, its failures) and the counts of checked and rejected. With nothing at `received` it answers 200 with no results.
17. An item with no failures moves to `checked`; its history gains one entry with stage `checked`, the fixed clock's time and the request's actor. `GET /api/status` counts it under `checked`.
18. An item with failures moves to `rejected`; its history gains one entry with stage `rejected` whose reason names every failed check.
19. A second run right after the first changes nothing: no result, no new history entry, and the fake URL checker is not called.
20. Within one run the same URL is requested once, even when several items share it. Items at other stages cause no URL request.
21. If an item is resent with changed content while a run is waiting for its URLs, the run's result for it is not written: the item stays at `received` with the new content, and the next run checks the new content.
22. A URL checker that throws is treated as a failed source for that URL; the run still completes for every item.

Reasons in the API and the CLI

23. `GET /api/items/:id` for a rejected item returns its failures as a list of `{ check, message, path? }`, in a fixed check order. For an item at any other stage the list is empty.
24. `GET /api/status` returns, besides the counts, the latest rejections: up to 10 items now at `rejected`, newest first, each with id, `externalId`, title, the time it was rejected and its failures.
25. `content status` prints the counts as before and, when there are rejected items, a "Latest rejections" section with one line per item and one line per failure. With `--json` it prints the status document. With no rejected items the text output is the same as before this ticket.
26. `content check` runs the checks and prints one line per item with its new stage, each failure on its own line, and a count line; with `--json` it prints the run's document. It exits 0 whether or not any item was rejected.

Resends

27. A rejected item resent with corrected content returns to `received` with an empty failure list; the next run moves it to `checked`. Its history shows `received`, `rejected`, `received`, `checked` in order.
28. A `checked` item resent with content that now fails moves to `received`, then to `rejected` on the next run.
29. An identical resend of a rejected item changes nothing: it stays `rejected` with the same failures (as CP-03 criterion 11).
30. The store changes stage only by a move the lifecycle allows: asking the store for a refused move (for example `rejected` to `published`) fails and leaves the item and its history unchanged.

Briefs

31. `POST /api/briefs` with a fixture brief answers 200 and stores it; a body that fails the contract's brief parse answers 400 with `{ "error", "issues" }` and stores nothing. Sending a brief with a stored `briefId` replaces it.
32. `content brief <file>` sends a brief file. It exits 0 on success and 2 for a missing argument, an unreadable file, a file that is not JSON or a brief the server refuses.
33. An event ingested under a registered brief is checked against that brief's window (one case inside, one outside, through the API).

Interfaces and build

34. The app takes the URL checker and the clock as dependencies. The test suite makes no network request and no assertion depends on today's date.
35. The real URL checker is the only code that calls the network. It asks only `http` and `https` URLs, does not follow redirects (a 3xx answer is the answer), and gives up after a timeout taken from configuration.
36. Opening a database file made before this ticket adds what the ticket needs without losing items, sources or history (a temporary-file test, as CP-03 criterion 18).
37. `pnpm lint`, `pnpm typecheck` and `pnpm test` at the repository root pass.

## Implementation Decisions

Lifecycle

- A pure module in the content server, modelled on the factory's lifecycle module but sharing no code with it. It owns the list of stages (the existing stage list moves into it or is re-exported from it, so there is one list) and the table of allowed moves.
- Its interface is one decision function: given a current stage and a wanted stage it answers allowed, or refused with a message. Callers never read the table.
- `received` is reachable from every stage except `withdrawn` and itself, because a resend with changed content sends an item back through the checks (spec: "An item updated by a resend goes back through the checks"). `withdrawn` has no way out: an entry an editor unpublished stays unpublished.
- The moves after `checked` are declared now and first used by CP-05 and CP-09. `scheduled` → `staged` is taking an item off its slot. Moving an item between slots is not a stage change.

Editorial checks

- A pure function. Input: the stored research item, its brief (or none), the time now, the answers for its source URLs and the dedupe keys of items now at `published`. Output: a list of failures, empty when the item passes. It does no I/O; the check run gathers the inputs.
- Seven checks with fixed names, reported in this order: `required_fields`, `length_limits`, `end_after_start`, `event_window`, `event_not_past`, `sources_reachable`, `published_duplicate`. No check stops another.
- A failure is `{ check, message, path? }`. `path` uses the contract's dot-joined form.
- `required_fields`, `length_limits` and `end_after_start` repeat rules the research contract already applies at ingest, so a stored item cannot fail them today. They stay as their own checks so the editorial rules are stated in one place and still hold if ingest or the contract changes. The limits come from the contract (140, 300, 500); the numbers are not written a second time if the design can avoid it.
- Window: `from` ≤ `startsAt` < `to`, compared as instants.
- Not in the past: `startsAt` earlier than now fails. An event that has started is refused even if it has not ended (the ticket's wording); see Further Notes.
- Source URLs: every source's `url` is asked, not only the first. `bookingUrl` and image URLs are not asked.
- Published duplicate: the item's dedupe key compared with the keys of other items at `published`. Ingest already refuses an equal key at any stage, so this check cannot fail through the API today; it guards the rule the spec states and is tested on the check function. See Further Notes.

Interfaces for the outside world

- **URL checker**: one function from a URL to its answer, either an HTTP status or an error text. The app receives it as a dependency next to the existing clock and id source. The real one uses the platform `fetch` with a `HEAD` request, falls back to `GET` when the answer is 405 or 501, does not follow redirects, and has a timeout (`CONTENT_URL_TIMEOUT_MS`, default 10000). The server entry point builds it.
- **Clock**: the app's existing `now` dependency. The check run reads it once per run, so every item in a run is judged against the same time.

Check run

- `POST /api/checks`, no body. It reads the items at `received`, asks each distinct source URL once (a small fixed number at a time), runs the check function per item, then writes each result.
- URL requests happen outside any database transaction. Each item's result is written in its own transaction and only if the item is still at `received` with the same update time it had when read; otherwise the result is dropped and the item waits for the next run.
- The server does not run checks on a timer or at ingest in this ticket. Ingest stays fast and free of network calls; CP-10 decides what starts a run in the full pipeline.
- The audit entry's reason is text: for `checked`, a fixed sentence; for `rejected`, the failed check names with their messages.

Store

- New store operations: move an item to a stage (through the lifecycle, with actor, time and reason, writing the audit entry in the same transaction; this also carries the failures for a rejection), list what a check run needs, store and read a brief, and read the latest rejections. The audit log stays insert-only.
- The existing resend path keeps setting the stage to `received`, now decided through the lifecycle, and clears the stored failures. A changed resend of a `withdrawn` item is the one case the lifecycle refuses: the content is updated and the audit entry written, but the stage stays `withdrawn`.
- Schema, migrated in place: `items` gains a nullable JSON column for the failures of the last check (empty unless the stage is `rejected`); a new `briefs` table holds the brief id, the brief as JSON and the time stored.

HTTP API additions

- `POST /api/checks`: `{ results: [{ itemId, externalId, stage, failures }], checked, rejected }`.
- `POST /api/briefs`: body is a research brief, parsed with the contract's brief parse. 200 with the `briefId`; 400 with issues.
- `GET /api/items/:id`: the item gains `failures`.
- `GET /api/status`: gains `rejections` (at most 10, newest first). The existing `stages` and `total` are unchanged.
- Item summaries in `GET /api/items` are unchanged; `stage=rejected` now returns items.

CLI additions

- `content check` and `content brief <file>`, in the existing command table with the existing flags and exit codes. `content status` gains the rejections section.

Risk

- New test files are on the risk policy's always-human list, so a person merges this pull request. No new package is needed.

## Testing Decisions

- A good test states an item, a brief, a time and URL answers, and reads only what a caller can see: the failures from the check function, or the HTTP answers (the run's document, the item with its history, the status). It does not query DuckDB or look at the moves table.
- Seams, highest first:
  1. The Hono app in process over a `:memory:` store, with a fixed clock and a fake URL checker (a map from URL to status or error, which also records its calls). Covers criteria 16 to 24, 27 to 31, 33 and 34. Prior art: `apps/content/src/app.test.ts`.
  2. The CLI function with injected I/O whose `fetch` calls the in-process app. Covers criteria 25, 26 and 32. Prior art: `apps/content/src/cli.test.ts`.
  3. The check function, table-driven, for criteria 5 to 15. It is its own seam because three checks cannot fail on an item that passed ingest, and the published-duplicate check cannot be reached through the API until CP-09 publishes items.
  4. The lifecycle decision function, table-driven over all 49 pairs, for criteria 1 to 4. Prior art: `shared/lifecycle.test.ts`.
- Criterion 30 calls the store's move operation directly on an in-memory store, since no endpoint in this ticket asks for an arbitrary move.
- Criterion 21 uses a fake URL checker that submits a resend through the app before it answers.
- Criterion 35 is tested by giving the real URL checker a fake `fetch` (statuses 200, 301, 404, 405 then 200, a rejected promise, an aborted request, a `ftp:` URL). No test opens a socket.
- Criterion 36 reopens a temporary database file, as `apps/content/src/store-file.test.ts` does.
- Items and briefs come from the research contract's fixtures; the fixed clock is set relative to the fixture brief's window (2030), never to today.

## Out of Scope

- EmDash, drafts and the stages after `checked` being written (CP-05, CP-09). This ticket declares those moves and writes only `received`, `checked` and `rejected`.
- What happens to a published entry when its item is resent and then rejected (CP-05 and CP-09 own the entry).
- Running checks on a timer, at ingest, or as part of one start command (CP-10).
- An operator command to check a rejected item again without a resend, or to override a rejection.
- Checking `regionSlug` against the brief's region, `kind` against the brief's kinds, or the number of items against `maxItems`.
- Fuzzy duplicates (similar titles, the same story from two sources).
- Checking `bookingUrl` and image URLs. A body length limit (the contract sets none).
- Blocking source URLs that point at private or loopback addresses.
- Changing the research contract.

## Further Notes

- The batch carries only `briefId`, and CP-03 stored no briefs, so "inside the brief window" needs the brief from somewhere. This doc adds brief registration. Suggested wording for the ticket: "event start inside the window of the item's registered brief; an event whose brief is not registered is rejected".
- "Not in the past" is read as `startsAt` before now. That rejects a festival sent on its second day, though the glossary counts a started event as an upcoming event. The alternative is to reject only an ended event, which needs the region's time zone for all-day events (available from the stored brief).
- "Not a duplicate of a published item" is already guaranteed by ingest, which refuses an equal dedupe key at every stage. The check is kept as a guard. Suggested wording: "not a duplicate (same dedupe key) of a published item".
- A source that is down for a minute rejects its item, and an identical resend changes nothing, so the item stays rejected until its content changes. A "check again" command would close that gap; it is left out to keep the ticket to its criteria.
- The content server will request URLs that agents supply. It listens on loopback only and reports only a status, but a URL aimed at an internal address would still be asked. Worth a rule before any public deployment.
- `content check` exits 0 when items are rejected: a rejection is a normal result of a run, unlike an invalid item at ingest.
- Decisions made here that the ticket leaves open are listed as questions for the decider.
