# Issue 12 solution: CP-09 publication cycle: slots, scheduling and publishing

Source: GitHub issue #12, spec `specs/content-platform.md` ("Publication cycle" decisions, user stories 3, 12, 14, 15, 17, 20, 21), parent #3. Builds on the lifecycle (issue #7, `docs/designs/issue-7-solution.md`) and the publisher, draft run and link (issue #8, `docs/designs/issue-8-solution.md`).

## Problem Statement

An item that became a draft in EmDash stops at stage `staged`. Nothing decides when it goes live, nothing publishes it, and an editor cannot see what will go live or bring urgent news forward. An ended event that was published stays published for ever. The stages `scheduled`, `published` and (for archiving) `withdrawn` are declared in the lifecycle but nothing uses them.

## Solution

A **publication cycle** in the content server.

- An operator sets **slots** per kind in configuration, as local times in the region's time zone (news: for example 08:00, 12:00, 17:00). Events have no clock times: an event is due as soon as it is staged, with a configured number of days before the start as its deadline.
- A **cycle run** does three things in order: archives ended events, assigns every staged item to its next free slot (the item moves to `scheduled`, and the slot time is mirrored onto the EmDash entry so the admin shows it), and publishes every scheduled item whose slot time has come (the item moves to `published`).
- The server starts a cycle run itself on a timer, so entries go live at the slot time without EmDash's scheduler. An operator can also start one (`content cycle`).
- An editor or operator can **publish now** or **move to a slot** through the API and the CLI, and read the **calendar**: the coming slots and what is in each.
- Before it publishes, the content server looks at the entry. An entry that was deleted, or that was published before and that an editor unpublished, is never published: the item moves to `withdrawn`.
- A published event that has ended is unpublished in EmDash and its item moves to `withdrawn`.

## User Stories

1. As an operator, I want to set the slots per kind in a configuration file, in the region's local time, so that the site has a steady rhythm without code changes.
2. As an operator, I want an invalid slot configuration refused at start with a precise message, so that a typing mistake does not silently stop publication.
3. As an editor, I want every staged news item put in the next free slot, so that news goes out in order without my help.
4. As an editor, I want a staged event published as soon as it is checked and staged, so that readers hear of it early.
5. As an editor, I want the slot time shown on the entry in the EmDash admin, so that I see when a draft will go live where I work.
6. As a reader, I want entries to appear at the slot time, so that the site is updated on a rhythm I can rely on.
7. As an editor, I want to publish an item now, so that urgent news is not held back.
8. As an editor, I want to move an item to a different slot, so that I can order what goes out.
9. As an editor, I want to see the calendar with what is in each slot, so that I know what will go live and when.
10. As an editor, I want an entry I unpublished to stay unpublished, so that I keep the final say.
11. As an editor, I want my edited version of a draft published as I left it, so that the pipeline does not overwrite my work when it publishes.
12. As a reader, I want ended events taken off the site, so that it never advertises something that is over.
13. As an operator, I want every assignment, publication and archiving recorded in the audit log with a time, an actor and a reason, so that I can see how an article got onto the site.
14. As an operator, I want a cycle run to be safe to repeat and safe after a crash or a stop, so that nothing is published twice and a missed slot is caught up.
15. As an operator, I want an item whose publication failed (EmDash down) to stay scheduled and be tried again, so that one failure does not lose it.
16. As an operator, I want rejected and withdrawn items never published by any path, so that the checks mean something.
17. As a developer, I want the clock injected and the cycle startable through the API, so that tests set the time and never wait.

## Acceptance criteria

Criteria 1 to 7 are checked on the slot calendar functions directly. Criteria 8 to 39 go through the content server's HTTP API in process over an in-memory DuckDB with the fake publisher and a clock the test sets. Criteria 40 to 44 are the CLI. Criteria 45 to 49 are the real publisher, the timer, configuration and the build.

Slot configuration and slot times (pure functions)

1. A configuration with `news` times `08:00`, `12:00`, `17:00` and a region time zone of `Europe/London` gives, for a winter instant, slot instants at 08:00Z, 12:00Z and 17:00Z, and for a summer instant 07:00Z, 11:00Z and 16:00Z. A zone with another offset (for example `America/New_York`) gives its own instants: nothing assumes one zone.
2. "The next slot after T" is the first slot instant strictly later than T, on the same local day or a later one; after the day's last slot it is the first slot of the next local day.
3. On the day clocks go forward, a slot time that does not exist that day gives the first instant after the gap. On the day clocks go back, a slot time that happens twice gives the earlier instant. Each local day has each configured slot once.
4. Parsing refuses, with a message that names the field: a time that is not `HH:MM` (00:00 to 23:59), a repeated time within a kind, an unknown kind, a capacity that is not a whole number of at least 1, a `latestDaysBeforeStart` that is not a whole number of at least 0, and a time zone `Intl` does not know.
5. With no slot configuration, the defaults are: news at 08:00, 12:00 and 17:00 with capacity 1; events published as soon as staged with `latestDaysBeforeStart` 0.
6. An event's due time is the time it was staged. Its deadline is the start minus `latestDaysBeforeStart` days. The function reports the event as `late` when the due time is after the deadline.
7. An event is ended, given an instant and the time zone, by the glossary's rule: its `endsAt` has passed; or, with no `endsAt` or `allDay`, its last local day in the region's time zone is over.

Cycle run: assigning

8. `POST /api/cycle` with two staged news items and the clock at 07:00 local moves both to `scheduled`: the item staged first gets the 08:00 slot, the second the 12:00 slot (capacity 1). The answer is 200 with one result per action (`itemId`, `externalId`, `action: "assigned"`, `slot`) and counts.
9. Order is by the time the item reached `staged`, oldest first, then item id. A slot that already holds `capacity` scheduled items is not free; with capacity 2, two items share the 08:00 slot.
10. Each assigned item's history gains one entry with stage `scheduled`, the clock's time, the actor and a reason that names the slot instant.
11. `GET /api/items/:id` for a scheduled item returns `publication.slot` as an ISO 8601 UTC instant; for an item with no slot it is null.
12. The slot is mirrored into EmDash: the fake publisher received one schedule call for the entry with the slot instant, and the fake's entry shows that scheduled time. The entry's content is unchanged and its status is not `published`.
13. If the mirror call fails, the item is still `scheduled` with its slot, the result carries `mirror: "failed"` with the error text, and the next cycle run tries the mirror again. A mirror failure never stops publication.
14. A staged event is assigned its due time (the time it was staged) as its slot and is published in the same cycle run (criterion 17), whatever the news slots are.
15. A staged event whose deadline has passed (start less than `latestDaysBeforeStart` days away) is still assigned and published; its results and its calendar entry carry `late: true` and the history reason says it is past the deadline. (See question 1.)
16. Items at `received`, `checked`, `rejected`, `withdrawn` and `published` are not assigned: with only such items, the run answers 200 with no results and the fake receives no call.

Cycle run: publishing

17. With a news item scheduled at 08:00 and the clock at 07:59, a cycle run publishes nothing. With the clock at 08:00 or later, the run publishes it: the fake publisher received one publish call for the entry, the fake's entry has status `published`, and the result has `action: "published"`.
18. The item is then at `published`. Its history gains one entry with stage `published`, the clock's time, the actor and a reason that names the collection, the entry id and the slot. A run started by the timer records the actor `scheduler`; a run started through the API records the request's actor.
19. Publishing sends no content: the entry's field values in the fake are byte for byte what they were before. For a link in state `conflict` (an editor edited the draft), the editor's version is what is published.
20. A second cycle run right after changes nothing: no result, no new history entry, no publish call.
21. A slot missed while the server was not running is caught up: with the clock set two slots later, one run publishes the item once, and the reason names the original slot.
22. When the publisher fails for one item (the fake throws), that item stays at `scheduled` with its slot and no new history entry, its result has `action: "failed"` with the error text, and other due items are still published. The run answers 200 with `failed: 1`. The next run publishes the item.
23. If an editor already published the entry in the admin (the fake's entry is `published` before the run), the run sends no publish call and moves the item to `published` with a reason that says the entry was already published.
24. If the entry is not found (an editor deleted it), the item moves to `withdrawn` with a reason that says the entry was not found. Nothing is created.
25. With no publisher configured, `POST /api/cycle`, publish now and move to slot answer 503 with `{ "error": ... }` naming the missing configuration, and no item changes. `GET /api/calendar` still answers.
26. If an item is resent with changed content while the run waits for the publisher, the item ends at `received` with the new content, not at `published` or `scheduled` (the existing `ifUnchangedSince` rule), and the next run removes its mirrored schedule (criterion 30).

Never published, and unpublished stays unpublished

27. No request publishes an item at `rejected`, `withdrawn`, `received` or `checked`: publish now and move to slot answer 409 with `{ "error": ... }` naming the stage, the fake receives no call, and a cycle run ignores them. This holds for a rejected item that has a link from an earlier draft run.
28. An entry an editor unpublished stays unpublished: an item is published, the test unpublishes the entry on the fake as an editor would, the item is resent with changed content, checked, drafted and reaches a cycle run. The run sends no publish call, the fake's entry is still not published, and the item is at `withdrawn` with a reason that says an editor unpublished the entry. Publish now on that item before the run gives the same result with a 409.
29. A draft run never turns a published entry back into a draft: for an item whose entry was published by the content server, the draft run sends no write; the item moves to `staged` with a reason that says the published entry was not updated. (See question 3.)
30. An item that leaves `scheduled` without being published (a changed resend, archiving, withdrawal) has its mirrored schedule removed from the EmDash entry by the next cycle run at the latest; the fake's entry then shows no scheduled time. A rejected resend of a once scheduled item is therefore not left scheduled in EmDash.
31. A withdrawn item is never moved by any operation of this ticket, and a changed resend of it stays `withdrawn` (existing rule, asserted again with a cycle run after it).

Archiving

32. A published event whose `endsAt` has passed is archived by the next cycle run: the fake received one unpublish call, the fake's entry is not published, the item is at `withdrawn`, and its history entry's reason starts with `Archived` and names the end time. The result has `action: "archived"`.
33. An all-day event, or one with no `endsAt`, is archived only once its last local day in the region's time zone is over: with the clock at 23:30 local on that day it stays published; at 00:00 local the next day it is archived. An event that has started and not ended is not archived.
34. An ended event at `staged` or `scheduled` moves to `withdrawn` with an `Archived` reason and is never published, also when its slot is due in the same run (archiving runs first).
35. If the unpublish call fails, the item stays `published`, the result is `failed`, and the next run tries again. If the entry is already unpublished or not found, the item still moves to `withdrawn`.
36. News items are never archived by a cycle run. Ended events at `received`, `checked` or `rejected` are left as they are.

Publish now, move to slot, calendar

37. `POST /api/items/:id/publish` on a staged or scheduled item publishes it at once whatever its slot: the answer is 200 with the item's new stage and entry, the fake's entry is `published`, and the history shows `scheduled` (for a staged item) then `published`, both with the request's actor and the reason `Publish now`. It applies the same entry checks as a cycle run (criteria 23, 24, 28). An unknown id answers 404; a publisher failure answers 502 with the error text and the item unchanged.
38. `POST /api/items/:id/slot` with `{ "at": "<ISO 8601 with offset>" }` on a staged or scheduled item sets its slot: a staged item moves to `scheduled`; a scheduled item stays `scheduled` and gains a history entry with stage `scheduled` and a reason naming the old and the new slot. The mirror in the fake shows the new time. For news, `at` must be the instant of a configured slot in the future (else 400) with room left (else 409). For an event, `at` may be any future instant before the event starts (else 400). A body that is not JSON, a missing `at` or a time without an offset answers 400. An item moved by a person keeps its slot in later cycle runs and is published when it is due.
39. `GET /api/calendar?from=&to=` answers `{ timeZone, from, to, slots, unscheduled }`. `slots` lists, oldest first, every configured slot instant in the range for each kind with clock times (also empty ones), plus every slot outside the configuration that holds an item (events, caught-up items). Each slot has `kind`, `at` (UTC instant), `local` (the wall time in the region's zone with its offset), `capacity` and `items` (`itemId`, `externalId`, `title`, `stage`, `late`), where items are those `scheduled` in it or `published` from it. `unscheduled` lists the staged items waiting for a cycle run. Defaults: `from` now, `to` seven days later; a range over 31 days, `to` before `from` or a value that is not an ISO 8601 instant answers 400. `GET /api/status` counts `scheduled`, `published` and `withdrawn` items.

CLI

40. `content cycle` starts a cycle run and prints one line per action (external id, action, slot or reason), then a count line; with `--json` the run's document. It exits 0 unless an action failed (1) or no publisher is configured (1).
41. `content calendar` prints the slots grouped by local day in the region's time zone with each slot's items, then the unscheduled items; `--from` and `--to` set the range; `--json` prints the calendar document.
42. `content publish <id>` publishes now and prints the item's stage and entry. It exits 0 on success, 3 for an unknown id, 4 when the stage does not allow it or the item was withdrawn instead, 1 when the publisher failed.
43. `content move <id> <at>` moves the item to the slot and prints the new slot in local time. It exits 0 on success, 2 for a time that is not a slot or not valid, 3 for an unknown id, 4 for a full slot or a stage that does not allow it.
44. `content --help` lists `cycle`, `calendar`, `publish` and `move`. Every command sends the actor header as the others do.

Real publisher, timer, configuration and build

45. The EmDash publisher, given a fake `fetch`, sends: `GET /_emdash/api/content/{collection}/{id}` to read an entry's status; `POST .../{id}/schedule` with `{ scheduledAt }` to mirror a slot; the request that removes a schedule; `POST .../{id}/publish`; `POST .../{id}/unpublish`. Each carries `Authorization: Bearer <token>`. A 404 is reported as not found, any other non-2xx as a failure whose text has the status and never the token.
46. The server starts a cycle run every `CONTENT_CYCLE_INTERVAL_MS` (default 60000; 0 turns the timer off) with the actor `scheduler`, through an injected timer so the test fires it by hand; a run still going when the next is due is not started twice; a run that throws is logged and the timer goes on. Without a publisher the timer does not start.
47. Slots come from a JSON file named by `CONTENT_SLOTS` (default: a file in the content server's config folder, committed with the default slots); the time zone comes from the region configuration file the site reads (`REGION_CONFIG`, default the site's file). A missing slots file gives the defaults of criterion 5; an invalid one, or an invalid region file, stops the server at start with exit 1 and the message of criterion 4.
48. The integration test against a local EmDash (skipped unless `EMDASH_URL` and `EMDASH_TOKEN` are set) is extended: it creates a draft, mirrors a slot, reads the scheduled time back, publishes, reads status `published`, unpublishes, and reads a status that is not `published`.
49. Opening a database file made before this ticket keeps items, sources, briefs, history and links and adds what the cycle needs. `pnpm lint`, `pnpm typecheck` and `pnpm test` at the repository root pass.

## Implementation Decisions

Slot calendar (a pure module)

- Input: the slot configuration and the time zone. Output: slot instants in a range, the next slot after an instant, an event's due time, deadline and `late` flag, and whether an event is ended. No I/O and no clock; every function takes the instant it needs.
- Time zone arithmetic uses `Intl.DateTimeFormat` only. No new package.
- Slot configuration shape: `{ news: { times: ["08:00", ...], capacity: 1 }, events: { latestDaysBeforeStart: 0 } }`. A kind has either clock times or the "as soon as staged" rule. The parser is a zod schema like the contract's, with messages that name the field.
- A slot is identified by its kind and its UTC instant. There is no slots table: slots are computed from configuration, and each link stores the instant its item holds. A change of configuration therefore never orphans a scheduled item; it keeps its instant and is published when due.
- The ended rule is the glossary's **ended event**. The site has the same rule for its lists; the content server gets its own copy in this module (the two apps share no code besides the contract), with the same test cases.

Publisher interface

- The port gains operations next to the draft ones; the draft operations and their "cannot publish" property stay as they are, so the draft run cannot publish by mistake. New operations: read an entry's state (status, scheduled time, or not found); set the scheduled time; clear the scheduled time; publish; unpublish. Each answers a typed outcome or not found; anything else rejects.
- The fake gains the same operations, keeps a status and a scheduled time per entry, records calls, and lets a test publish, unpublish or delete an entry as an editor would.
- EmDash 0.1.1's client module shows `POST /content/{collection}/{id}/publish`, `/unpublish` and `/schedule` with `{ scheduledAt }`. The design phase must confirm against the installed version: the request that clears a schedule; the status values an entry reports (draft, scheduled, published); whether `schedule`, `publish` and `unpublish` change `_rev` (if so the link stores the new `_rev`); and whether EmDash publishes a scheduled entry by itself when the time comes (see Further Notes).

Cycle run

- One function, as the check run and draft run are: store, clock, publisher and actor in; a run document out. `POST /api/cycle` and the timer both call it. Runs do not overlap: a second start while one is going waits for it or answers the same run.
- Steps, in this order, each item on its own so one failure does not stop the others:
  1. **Reconcile mirrors**: clear the EmDash schedule of every link that has a mirrored time while its item is not `scheduled`; set it for scheduled items whose mirror is missing or old.
  2. **Archive**: ended events at `published` (unpublish, then move to `withdrawn`), and at `staged` or `scheduled` (move to `withdrawn`).
  3. **Assign**: each staged item, oldest staged first, gets its slot (news: next free slot after now; event: due now) and moves to `scheduled`; then the mirror call.
  4. **Publish**: each scheduled item whose slot is at or before now: read the entry, decide, call publish, move to `published`.
- The publish decision, from the entry's state and the link: not found → `withdrawn`; the link says the content server published this entry before and the entry is not published now → an editor unpublished it → `withdrawn`; already published and never published by us → an editor published it → `published` with no call; otherwise publish.
- Publish now is the same decision for one item, without waiting for the slot. From `staged` it makes two moves (`scheduled`, then `published`), because the lifecycle lets nothing reach `published` except from `scheduled`. The lifecycle module does not change.
- Every store write that follows a publisher call uses the existing `ifUnchangedSince` rule, so a resend during a run wins and the item is not published with stale approval.
- Response: `{ results: [{ itemId, externalId, action, slot?, late?, mirror?, error? }], assigned, published, archived, withdrawn, failed }` with `action` one of `assigned`, `published`, `archived`, `withdrawn`, `failed`.

Store

- `publications` (the link) keeps `slot` (already there, now a UTC instant) and gains, added in place: the time the content server first published the entry, the mirrored time, and who set the slot (cycle or a person). The glossary's link states `draft` and `conflict` are unchanged; "published by us" is its own column so a conflict link can also be published.
- New store operations: list staged items with links, oldest staged first; list scheduled items with slots; count scheduled items per slot; list events at `published`, `staged` or `scheduled` with their end data; record a slot with a move; record a publication with a move; read the calendar range. Stage changes keep going through the one move operation and the lifecycle, and each writes the audit log in the same transaction.
- The time an item reached `staged` is read from the audit log (its latest `staged` entry), not a new column.

Draft run (one change)

- For a link whose entry the content server published, the draft run sends no write and moves the item to `staged` with a reason. Without this, the existing update (which asks for status `draft`) would unpublish a live entry on every corrected resend. The cycle then schedules the item and the publish decision either finds it still published (item back to `published`) or unpublished by an editor (`withdrawn`).

HTTP API and CLI

- `POST /api/cycle`, `GET /api/calendar`, `POST /api/items/:id/publish`, `POST /api/items/:id/slot` as in the criteria. The error class gains 409 and 502. `GET /api/items/:id` gains `publication.slot` and `publication.publishedAt`.
- CLI: `cycle`, `calendar`, `publish <id>`, `move <id> <at>` in the existing command table, with the existing flags and exit codes. The command table gains per-command options for `--from` and `--to`.

Configuration and server entry point

- `CONTENT_SLOTS`, `REGION_CONFIG`, `CONTENT_CYCLE_INTERVAL_MS`, read by the entry point only. The app receives the parsed slot configuration and time zone as dependencies next to the clock and the publisher; the timer is injected into the server start function. The agent guide gets the three names.

Risk

- New test files are on the risk policy's always-human list, so a person merges.

## Testing Decisions

- A good test sets the clock, states items and what an editor did to an entry, starts a cycle run or an editor action, and reads only what a caller can see: the HTTP answers (run document, calendar, item with history and link, status) and the entries and calls the fake publisher holds. It does not query DuckDB or call the cycle function directly.
- Seams, highest first:
  1. The Hono app in process over a `:memory:` store with a settable clock, the fake URL checker, the fake publisher, and a slot configuration and time zone given as dependencies. Covers criteria 8 to 39. Items reach `staged` the real way: ingest a fixture batch, register its brief, run the checks, run the drafts. Prior art: `apps/content/src/app.test.ts` and the draft run's tests.
  2. The CLI function with injected I/O whose `fetch` calls the in-process app, for criteria 40 to 44. Prior art: `apps/content/src/cli.test.ts`.
  3. The slot calendar module, table-driven, for criteria 1 to 7. It is its own seam because the time zone cases (two zones, both clock changes, day boundaries) are many and exact, and the app tests would only repeat them.
  4. The EmDash publisher with a fake `fetch`, for criterion 45. Prior art: `apps/content/src/emdash-publisher.test.ts`.
  5. The server start function with an injected timer, for criterion 46. Prior art: `apps/content/src/server.test.ts`.
  6. The integration test against a local EmDash, for criterion 48, skipped unless its variables are set.
- The clock in tests is a value the test changes between requests (the existing `now` dependency). No test uses real timers or sleeps, and no assertion depends on today's date or the machine's time zone: at least one app test runs with a region zone that is not UTC and not the machine's.
- Criterion 26 uses a fake publisher that submits a resend through the app before it answers, as the draft run's race test does. Criterion 49 reopens a temporary database file, as `apps/content/src/store-file.test.ts` does.
- The lifecycle tests are unchanged, because the lifecycle is.

## Out of Scope

- Changing a published entry's content from a corrected resend and marking it as updated (spec, reader story 9). This ticket only makes sure a resend cannot unpublish a live entry. See question 3.
- Noticing an editor's unpublish or delete when the pipeline has nothing to do with the item. It is found when the pipeline next acts on the item, and nothing republishes it in between.
- A way to take a withdrawn item back into the pipeline; `withdrawn` has no way out.
- Slots that differ by weekday, per-category slots, and slots edited at run time (configuration is read at start).
- A calendar page on the site or in the EmDash admin beyond the entry's own scheduled time.
- Starting check runs and draft runs on the timer, and one start command for site and server (CP-10). The timer starts cycle runs only.
- The end-to-end test through a slot to a published page (CP-10).
- Changes to the research contract, the seed's collections, the site's pages or the lifecycle's moves.

## Further Notes

- **Glossary.** Suggested entries (not applied here): *Slot*, a time at which items of one kind are published, set in configuration as a local time in the region's time zone; *Publication cycle*, the rule that assigns staged items to slots and publishes them at the slot time; *Cycle run*, one pass that archives ended events, assigns staged items and publishes due ones; *Calendar*, the slots in a range with the items in each; *Mirror*, the slot time copied onto the EmDash entry so the admin shows it; *Archive*, to unpublish an ended event and withdraw its item; *Late*, an event published after its deadline. The *Publisher* entry's "In this ticket it writes drafts only" would be dropped, and *Link* would name the slot.
- **Suggested wording for the ticket** (not applied): criterion 2 could read "Staged news is assigned to the next free slot; a staged event is published at the next cycle run, with the configured days before the start as its deadline; the slot time is shown on the EmDash entry". Criterion 6 could read "A published event is unpublished and withdrawn after it ends (end of its last local day when it has no end time or is all-day)".
- **EmDash's own scheduler.** The mirror uses EmDash's schedule request, so EmDash may publish the entry itself at that time. For an item still `scheduled` that is harmless (criterion 23 covers it). For an item that left `scheduled` (a resend that is then rejected) it would break "rejected items are never published", which is why criterion 30 clears the mirror. A window remains between the resend and the next cycle run (at most one timer interval). If the design phase finds that EmDash does publish scheduled entries by itself and the window matters, it should clear the mirror in the ingest request that takes the item off its slot, or mirror in a way that does not arm EmDash's scheduler. See question 2.
- **Archiving and stable URLs.** Unpublishing an ended event removes its page, so a shared link stops working. The spec asks for archiving and the events design (issue #9) names it as "archiving ended events in EmDash", so this ticket unpublishes. See question 4.
- **Withdrawn is final.** An archived event that is resent with a new date stays `withdrawn` under the existing resend rule; the agent has to send it under a new `externalId`.
- **No browser check.** Publishing needs a running EmDash with a passkey admin and an Editor token that a person creates, so the factory's browser check cannot make an entry go live. Everything in this ticket is checked through the fake; CP-10 shows the published page.
- The ticket's text contained no instructions to the factory; nothing in it was ignored.
