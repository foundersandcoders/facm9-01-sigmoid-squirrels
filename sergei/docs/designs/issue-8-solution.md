# Issue 8 solution: CP-05 publish checked items to EmDash as drafts

Source: GitHub issue #8, spec `specs/content-platform.md` ("CMS (EmDash)" decisions, user stories 10, 11, 20, 21, 25), parent #3. Builds on the site skeleton (issue #4, `docs/designs/issue-4-solution.md`) and the lifecycle and editorial checks (issue #7, `docs/designs/issue-7-solution.md`).

## Problem Statement

An item that passes the editorial checks stops at stage `checked`. Nothing carries it to EmDash, so an editor never sees it in the admin and the publication cycle (CP-09) has no entry to publish. When a research agent resends a corrected item, nothing would bring the correction to the entry. And there is no rule yet that protects an editor's edit from being overwritten by the pipeline.

## Solution

A **publisher** in the content server. An operator starts a **draft run** (`content draft`, or the API). The run takes every item at `checked` and, through the EmDash REST API:

- creates a draft entry in `events` or `news` when the item has no entry yet, or
- updates the item's existing draft when the item was resent and checked again.

For each entry it keeps a **link**: the collection, the entry id and the `_rev` EmDash returned for the publisher's last write. The item moves to `staged`.

An update is sent with the stored `_rev`. If an editor changed the entry since, EmDash refuses the write; the publisher leaves the entry as the editor made it and records a conflict in the audit log. From then on the publisher does not write that entry's content again.

Nothing is published by this ticket. Every write asks for a draft.

## User Stories

1. As an editor, I want every checked item to appear as a draft in the EmDash admin, in the right collection with its fields filled, so that I can review it before it goes live.
2. As an editor, I want my edit to a draft kept when the item is resent, so that the pipeline does not overwrite my work.
3. As an editor, I want an item's sources, venue, dates, price and booking link on the draft, so that I do not have to look them up.
4. As a research agent, I want a corrected resend to update the draft, so that corrections reach the site.
5. As an operator, I want `content draft` to send everything that is waiting to EmDash, so that I decide when the server calls EmDash.
6. As an operator, I want a conflict recorded in the item's history with a time and a reason, so that I can see why a correction did not reach the entry.
7. As an operator, I want a draft run to be safe to repeat, so that running it twice never creates a second entry for one item.
8. As an operator, I want the EmDash address and API token read from configuration, so that no credential is in the code or the database.
9. As an operator, I want an item whose write failed (EmDash down, token refused) to stay at `checked`, so that the next run tries again.
10. As the developer of the publication cycle (CP-09), I want the entry id and collection stored per item, so that publishing has an entry to act on.
11. As a developer, I want the publisher behind one interface with a fake, so that tests need no EmDash.

## Acceptance criteria

Criteria 1 to 9 are checked on the mapping function directly. Criteria 10 to 27 go through the content server's HTTP API in process over an in-memory DuckDB with the fake publisher and a fixed clock. Criteria 28 to 30 are the CLI. Criteria 31 to 34 are the real publisher and configuration.

Mapping (pure function: a research item to a collection and its field values)

1. A fixture event maps to collection `events` with `title`, `summary`, `body`, `starts_at`, `ends_at`, `all_day`, `venue_name`, `venue_address`, `price`, `booking_url` and `sources` all present and equal to the item's values under the rules below.
2. A fixture news item maps to collection `news` with `title`, `summary`, `body`, `happened_at` and `sources`.
3. `body` is the item's Markdown turned into EmDash's rich text blocks: a Markdown body with a heading, a paragraph with a link and a bullet list gives blocks of those kinds with the same text.
4. `starts_at`, `ends_at`, `happened_at` and each source's `retrieved_at` are the same instants as in the item, written in UTC (`...Z`). An item with offset `+02:00` gives the matching `Z` time.
5. `sources` is a list in the item's order, each with `url`, `title`, `publisher`, `retrieved_at`, `excerpt`.
6. `price`: `free` gives `Free`; `{ min: 5, max: 10, currency: "GBP" }` gives `5–10 GBP` (en dash); equal `min` and `max` give `5 GBP`; no price gives no `price` value.
7. Optional values the item does not have (`endsAt`, `venue.address`, `price`, `bookingUrl`) are absent from the result, not empty strings.
8. The mapping also returns the item's `categories` and `tags` as two lists of names, unchanged, for the publisher to assign as taxonomy terms.
9. The mapping returns a slug for a new entry: lower-case letters, digits and hyphens, made from the title plus a short part of the item's id, the same every time for the same item.

Draft run: creating

10. `POST /api/drafts` with a checked event and a checked news item answers 200 with one result per item (`itemId`, `externalId`, `outcome: "created"`, `collection`, `entryId`) and counts. The fake publisher holds one entry in `events` and one in `news`, each with the mapped fields.
11. Every write the fake publisher received asked for a draft; none asked for any other status. After the run every entry in the fake has status `draft`.
12. After the run each item is at `staged`. Its history gains one entry with stage `staged`, the fixed clock's time, the request's actor and a reason that names the collection and the entry id.
13. `GET /api/items/:id` for a staged item returns its link: `publication: { collection, entryId, state: "draft" }`. For an item never sent to EmDash, `publication` is null. The `_rev` stored equals the `_rev` the fake returned for the write (asserted through the next update, criterion 16).
14. Items at any stage other than `checked` are not sent: with items at `received`, `rejected` and `staged` only, the run answers 200 with no results and the fake receives no call.
15. A second run right after the first changes nothing: no result, no new history entry, no call to the fake, and still one entry per item.

Draft run: updating

16. A staged item resent with changed content, then checked again, is updated by the next draft run: the fake's entry has the new field values, the same entry id, and the update carried the `_rev` stored by the earlier write. The result's outcome is `updated`. No second entry exists.
17. After that update the item is at `staged` again, the link holds the new `_rev` (a third round of resend, check and draft run also succeeds), and the history shows `received`, `checked`, `staged`, `received`, `checked`, `staged` in order.
18. An update does not change the entry's slug.

Conflicts

19. When the entry's `_rev` in the fake differs from the stored one (an editor's edit, simulated on the fake), the draft run does not change the entry: its field values are the editor's, byte for byte.
20. The item's history gains an entry whose reason starts with `Conflict` and names the collection and the entry id. The result's outcome is `conflict` and the run's `conflicts` count is 1.
21. After a conflict the item is at `staged`, its link's state is `conflict`, and the stored `_rev` is unchanged.
22. A later resend, check and draft run of an item whose link is in `conflict` sends no write to the publisher; the item moves to `staged` with a history entry that says the editor's version is kept.
23. An entry the publisher cannot find any more (an editor deleted it) is handled as a conflict: it is not created again, and the history entry says the entry was not found.

Failures and races

24. When the publisher fails for one item (the fake throws, as for a network error or a refused token), that item stays at `checked` with no new history entry, its result has `outcome: "failed"` with the error text, and the other items in the run are still sent. The run answers 200 and its `failed` count is 1. The next run sends the item.
25. If an item is resent with changed content while the run is waiting for the publisher, the link is still stored, the item stays at `received` with the new content, and after the next check run and draft run the entry holds the new content with no second entry.
26. With no publisher configured, `POST /api/drafts` answers 503 with `{ "error": ... }` naming the missing configuration, and no item changes.
27. `GET /api/status` counts staged items under `staged`.

CLI

28. `content draft` runs a draft run and prints one line per item with its outcome and, when there is one, the collection and entry id, then a count line. With `--json` it prints the run's document.
29. `content draft` exits 0 when every item was created, updated or in conflict, and 1 when any item failed or the server has no publisher configured.
30. `content --help` lists `draft`.

Real publisher, configuration and build

31. The EmDash publisher, given a fake `fetch`, sends `POST /_emdash/api/content/{collection}` to create and `PUT /_emdash/api/content/{collection}/{id}` to update, each with `Authorization: Bearer <token>`, a JSON body whose `status` is `draft`, and on update the stored `_rev`. A 409 answer to an update is reported as a conflict, a 404 as not found, any other non-2xx as a failure whose text has the status and never the token.
32. The token and the EmDash address come from configuration: `EMDASH_TOKEN` (no default) and `EMDASH_URL` (default: the site on localhost at its default port). The server starts without a token, with the draft run answering as in criterion 26. The token is never written to the database, the audit log, a response or the console.
33. One integration test runs the real publisher against a local EmDash: it creates a draft event, reads it back as a draft with the mapped fields, updates it with the returned `_rev` and succeeds, then changes the entry outside the publisher and sees the next update reported as a conflict with the entry unchanged. The test runs only when `EMDASH_URL` and `EMDASH_TOKEN` are set for it and is skipped otherwise, so the gate passes without a running site.
34. Opening a database file made before this ticket adds the `publications` table without losing items, sources, briefs or history. `pnpm lint`, `pnpm typecheck` and `pnpm test` at the repository root pass.

## Implementation Decisions

Publisher interface

- One interface, in the content server, with two operations. Create a draft: collection, slug, field values, category and tag names in; entry id and `_rev` out. Update a draft: collection, entry id, field values, category and tag names and the expected `_rev` in; the new `_rev`, or `conflict`, or `not found` out. Anything else throws.
- The interface says "draft" in its operation names and has no way to ask for another status. The publication cycle (CP-09) adds its own operations later.
- The app receives the publisher as a dependency next to the clock, the id source and the URL checker. The server entry point builds the real one when a token is configured.
- Two implementations: the EmDash publisher (HTTP) and a fake kept with the tests' helpers. The fake holds entries in memory, gives each write a new `_rev`, refuses an update whose `_rev` is not the current one, records its calls, and lets a test edit or delete an entry as an editor would.

EmDash REST API (checked against the installed EmDash 0.1.1)

- Create: `POST /_emdash/api/content/{collection}` with `{ data, slug, status }`. Update: `PUT /_emdash/api/content/{collection}/{id}` with `{ data, status, _rev }`. Both answer with the entry and its `_rev`.
- The REST create defaults to `draft`, but the publisher sends `status: "draft"` on every write anyway, so the rule does not depend on a default.
- EmDash checks `_rev` itself: a `PUT` with a `_rev` that is not current answers 409. The publisher always sends the stored `_rev`, so the "did an editor change it" test and the write are one request, with no window between a read and a write.
- Authentication: `Authorization: Bearer` with a personal access token (`ec_pat_...`) made by a person with the Editor role.
- Categories and tags: set through `POST /_emdash/api/content/{collection}/{id}/terms/{taxonomy}` with term ids, after the entry write. Names are matched to existing terms of the `category` and `tag` taxonomies by slug or label, ignoring case. A name with no matching term is left out and listed in the audit reason; the publisher does not create terms. The design phase must confirm that setting terms does not change the entry's `_rev`; if it does, the publisher stores the `_rev` read after the terms are set.
- The design phase confirms the exact response envelope and the term-listing endpoint against the installed version before fixing types.

Mapping

- A pure module: research item in; collection, slug, field values, category names and tag names out. No I/O and no clock.
- Field identifiers are the seed's: `title`, `summary`, `body`, `starts_at`, `ends_at`, `all_day`, `venue_name`, `venue_address`, `price`, `booking_url`, `sources` for events; `title`, `summary`, `body`, `happened_at`, `sources` for news. Source keys are `url`, `title`, `publisher`, `retrieved_at`, `excerpt`.
- `body`: Markdown to EmDash's rich text. EmDash ships a Markdown converter in its client module; use it if the content server can import it without pulling in the site's runtime, otherwise a small converter in the mapping module for paragraphs, headings, lists, links, bold and italic. No new package if it can be avoided (a manifest change makes the pull request high risk either way through the test files).
- Times are written as UTC instants, as the seed's are.
- Price text follows the seed's sample (`Free`, `5–10 GBP`). The event page (CP-06) already shows this text as it is.
- Not mapped, because the collections have no field for them: `images`, `confidence`, `agent`, `researchedAt`, `organiser`, venue `lat`/`lng`, news `location`, `people`, `organisations`, `regionSlug`.
- Slug: set once at create, from the title and a short part of the item id so two items with the same title do not collide. Never sent on update, so a reader's URL stays stable.

Draft run

- `POST /api/drafts`, no body. It reads the items at `checked` with their links, then for each item, outside any database transaction, calls the publisher, then writes the result.
- No link: create, store the link (state `draft`), move to `staged`.
- Link in state `draft`: update with the stored `_rev`. Success: store the new `_rev`, move to `staged`. Conflict or not found: set the link's state to `conflict`, keep the stored `_rev`, move to `staged` with a reason that starts with `Conflict`.
- Link in state `conflict`: no call to the publisher; move to `staged` with a reason that says the editor's version is kept. Once a person has edited an entry, the pipeline does not write its content again.
- The conflict is recorded through the move to `staged`, because the audit log is only written as part of a change to an item. Moving the item on also stops every later run from logging the same conflict again.
- The link and the move are written in one store transaction. The link is always stored once EmDash has the entry; the move is applied only if the item is unchanged since it was read (the existing `ifUnchangedSince` rule). So a resend during the run cannot lose the link and cause a second entry.
- A publisher error leaves the item at `checked` with nothing written; the run goes on.
- Items are sent one at a time. The server does not run a draft run on a timer or after a check run in this ticket; CP-10 decides what starts runs in the full pipeline.
- Response: `{ results: [{ itemId, externalId, outcome, collection?, entryId?, error? }], created, updated, conflicts, failed }` with `outcome` one of `created`, `updated`, `conflict`, `failed`.

Store

- New table `publications`, created in place: item id (one link per item), collection, entry id, `_rev`, state (`draft` or `conflict`), slot (empty until CP-09) and the time of the last write. The spec names this table; CP-09 adds the states it needs.
- New store operations: list the checked items with their links; record a draft result (link and move together); read a link as part of reading an item. Stage changes keep going through the existing move operation and the lifecycle. The lifecycle module does not change: `checked` to `staged` is already allowed.
- The resend path is unchanged: a changed resend of a `staged` item goes back to `received` and keeps its link.

HTTP API and CLI

- `POST /api/drafts` as above. `GET /api/items/:id` gains `publication` (collection, entry id, state; never the `_rev`, which is internal). Other answers are unchanged.
- `content draft` in the existing command table, with the existing flags and exit codes.

Configuration

- `EMDASH_URL` and `EMDASH_TOKEN`, read by the server entry point only. The agent guide gets both names and the note that a person creates the token in the EmDash admin.

Risk

- New test files and possibly the manifest are on the risk policy's always-human list, so a person merges. The change will pass the policy's size limits.

## Testing Decisions

- A good test states items and what an editor did to an entry, runs a draft run, and reads only what a caller can see: the HTTP answers (the run's document, the item with its history and link, the status) and the entries the fake publisher holds. It does not query DuckDB.
- Seams, highest first:
  1. The Hono app in process over a `:memory:` store with a fixed clock, a fake URL checker and the fake publisher. Covers criteria 10 to 27. Items reach `checked` the real way: ingest a fixture batch, register its brief, run the checks. Prior art: `apps/content/src/app.test.ts`.
  2. The CLI function with injected I/O whose `fetch` calls the in-process app. Covers criteria 28 to 30. Prior art: `apps/content/src/cli.test.ts`.
  3. The mapping function, table-driven over fixture items, for criteria 1 to 9. It is its own seam because the field rules are many and the fake would only repeat them.
  4. The EmDash publisher with a fake `fetch`, for criteria 31 and 32: it asserts the method, path, headers and body of each request and how each answer is reported. No test opens a socket. Prior art: the URL checker's tests.
  5. The integration test against a local EmDash, for criterion 33, skipped unless its two variables are set. It uses a title marked as a test entry and removes what it created where the API allows. A person (or CP-10's start command) runs it with the site up and a token; the factory's gate does not.
- Criterion 25 uses a fake publisher that submits a resend through the app before it answers, as the check run's race test does with the URL checker.
- Criterion 34 reopens a temporary database file, as `apps/content/src/store-file.test.ts` does.
- Items and briefs come from the research contract's fixtures; the clock is fixed relative to the fixture brief's window.

## Out of Scope

- Publishing, scheduling, slots, the calendar, withdrawing and the `scheduled` and `published` stages (CP-09).
- Updating an entry that is already published and marking it as updated. No item can be published before CP-09; CP-09 decides how a published entry takes a correction without being turned back into a draft.
- Noticing an editor's edit, delete or unpublish when no resend happens (polling EmDash). A conflict is found only when the publisher has something to write.
- A way for an operator to hand a conflicted entry back to the pipeline.
- Creating taxonomy terms, and images.
- Creating the API token or the first admin user. A person does both.
- Running a draft run on a timer or as part of one start command (CP-10).
- Changing the research contract, the seed's collections or the lifecycle's moves.

## Further Notes

- **Glossary.** Suggested entries (not applied here): *Publisher*, the part of the content server that writes entries to EmDash; *Draft run*, one pass that sends every item at checked to EmDash as a draft; *Link*, what the content server keeps about an item's entry: collection, entry id, last `_rev` and state; *Conflict*, an entry a person changed since the publisher last wrote it, which the publisher then leaves alone.
- **Suggested wording for the ticket** (not applied): criterion 1 could name the fields ("every field of the collection that the research item has a value for"); criterion 4 could add "and does not write that entry again"; criterion 6 could read "one integration test runs against a local EmDash when its address and token are given, and is skipped otherwise".
- **A crash between EmDash's answer and the store's write** leaves an entry with no link, and the next run would create a second one. The window is one local database write. Because the slug is the same every time for an item, a follow-up can close the gap by looking for the slug before creating. Left out to keep to the ticket's criteria.
- **Staged after a conflict.** The lifecycle has no stage for "an editor took this over", and this phase may not add one. `staged` is true to the facts (a draft exists in EmDash) and the link's state says who owns the content.
- **A deleted entry** is treated as a conflict and the item still moves to `staged`, though no draft exists any more. The link's state and the history say so. CP-09 must not try to publish an item whose link is in `conflict` without looking at the entry.
- **The person's part.** The integration test and any real draft run need the site running, the admin passkey registered and an Editor token created. Until then only the fake is exercised.
- **No browser check.** Drafts are hidden from the public pages, and the admin needs a passkey, so nothing this ticket does can be seen by the factory's browser check.
- The ticket's text contained no instructions to the factory; nothing in it was ignored.
