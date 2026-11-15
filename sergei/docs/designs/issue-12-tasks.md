# Issue 12 tasks: CP-09 publication cycle

Solution: `docs/designs/issue-12-solution.md`. Criterion numbers below (C1 to C49) are that document's. Where this file differs from it, this file wins; every difference is listed under "Changes to the solution's criteria".

## What the installed EmDash (0.1.1) does

Read from `node_modules/emdash/src` (`database/repositories/content.ts`, `loader.ts`, `query.ts`, `api/rev.ts`, `astro/routes/api/content/[collection]/[id]/schedule.ts`).

| Question from the solution | Finding |
| --- | --- |
| Request that clears a schedule | `DELETE /_emdash/api/content/{collection}/{id}/schedule`. It exists. A non-published entry goes back to status `draft`. |
| Status values | `draft`, `scheduled`, `published`. `POST .../schedule` sets `scheduled` on an entry that is not published; a published entry stays `published`. |
| Does EmDash publish a scheduled entry by itself? | **Yes, in effect.** Nothing changes the status in the database, but the site's loader treats `status = 'scheduled'` with `scheduled_at <= now` as published, so readers see the entry from that time. The mirror therefore arms EmDash. |
| Do schedule, unschedule, publish, unpublish change `_rev`? | Yes. `_rev` is `base64(version:updatedAt)` and each of them writes `updated_at`. Their answers carry `{ data: { item } }` without `_rev`; only `GET` and `PUT` answer `_rev`. |
| Limits on `schedule` | EmDash refuses a time that is not in the future by its own clock. A slot at or before now cannot be mirrored. |
| Not found | The routes read the entry first and answer 404 for a missing or trashed one. |

The build phase must confirm the answer shapes of `publish.ts` and `unpublish.ts` in the same folder before it writes the adapter (they follow the same pattern).

## Decisions

1. **Mirror with EmDash's native schedule, under three rules** (feedback item 2).
   - M1. A mirror is set only for an item at `scheduled` whose slot is after now and whose link has no `publishedAt`. Events due at once are never mirrored (EmDash would refuse the time, and they are published in the same run). An entry the content server published before is never mirrored, so an entry an editor unpublished can never be re-armed.
   - M2. The mirror is cleared in the same operation that takes the item out of `scheduled`: the ingest request for a changed resend, the archive step, and move to slot (clear is implied by the new schedule call). Rejection needs no clear of its own: an item is rejected from `received`, and it reached `received` through the resend that already cleared.
   - M3. Every cycle run starts by clearing every stale mirror again (a clear that failed, or a crash between the store write and the clear).
   - Residual, accepted and recorded: if the clear call in M2 fails (EmDash answers an error while it still serves readers), the mirror stays armed until the next cycle run or ingest retries it. Falling back to a mirror that does not arm EmDash was rejected: the clear request exists and is done synchronously, which is the condition the decision set.
2. **`_rev` after a cycle call.** Each new adapter operation answers the entry's new `_rev` (the adapter reads it with a `GET` after the call). The cycle reads the entry before it writes: when the link is in state `draft` and the entry's `_rev` is not the link's, an editor changed the draft, so the link becomes `conflict` (as the draft run would find) and the stored `_rev` is left alone; otherwise the link stores the new `_rev`. Without this the next draft update would see a false conflict after every mirror.
3. **Publication that loses a race is undone.** If the item changed while the publisher was publishing (the store refuses the move), the cycle sends `unpublish` for that entry and reports `failed`. Otherwise a resend that is later rejected would leave a live entry.
4. **One cycle module with one lock**, not three free functions like `runChecks` and `runDrafts`. Cycle runs, publish now and move to slot all read slot occupancy and then write; they must not interleave. An object made once in `createApp` holds a promise chain that runs them one at a time. Alternative rejected: free functions plus a lock in the app, which would put an ordering rule in the caller.
5. **The timer is a client of the HTTP interface.** `startServer` calls `app.fetch` with `POST /api/cycle` and the actor `scheduler`. No second entry into the cycle, and the timer test crosses the same seam as every other test.
6. **Two port types, one adapter.** `DraftPublisher` (the two existing operations) and `Publisher extends DraftPublisher` (plus the five new ones). The draft run's dependency is typed `DraftPublisher`, so it still cannot publish. Two adapters satisfy the port (EmDash, fake), so the seam is real.
7. **Staged time is the item's `updatedAt`.** The move to `staged` sets it and nothing else writes it while the item is `staged`, so it equals the audit log's latest `staged` entry. No audit query, no new column.
8. **Slot facts live on the link; the store clears them.** Any move to a stage other than `scheduled` or `published`, and a changed resend, clears `slot`, `slot_set_by` and `late` in the same transaction. `mirrored_slot` is kept until the clear call succeeded.
9. **`recordDraft` must stop replacing the link row.** Today it deletes and inserts, which would erase `published_at`. It becomes an update that touches only collection, entry id, rev, state and `written_at`.
10. **Item document.** `publication` gains `slot`, `publishedAt` and `late`. Seven existing assertions compare `publication` with `toEqual` (`draft-run.test.ts` lines 301, 434, 506, 549, 611; `store-file.test.ts` line 311) and need `slot: null, publishedAt: null, late: false` added. If the hook refuses those edits, leave the three keys out when they are null or false and say so in the summary.
11. **No ADR.** The mirror choice is easy to reverse (one adapter call), so the three tests do not all hold.

## Changes to the solution's criteria

- C12: holds for news and for an event moved to a future slot. C14: an event due at once gets **no** schedule call (M1).
- C13: a slot already past when the mirror would be set is not mirrored and is not a failure.
- C26: the item ends at `received`, **and** the fake's entry is not published: the fake received `publish` then `unpublish`; the result is `failed`. The clock must advance before the resend inside the fake's hook (the guard compares `updatedAt` values).
- C28: the resent item reaches `staged` through the draft-run guard (C29), is assigned a slot with no schedule call, and is withdrawn at the slot time.
- C29: the draft result has the new outcome `skipped`; the run document gains the count `skipped`.
- C30: replaced by M2 and M3. Test: after the resend's ingest request alone (no cycle run), the fake's entry has no scheduled time and status `draft`. When the clear fails, the ingest answer is unchanged and the next cycle run clears it.
- C35: an ended event at `staged` or `scheduled` with a mirror: if the clear fails the item is not moved, the result is `failed`, and the next run tries again.
- C45: the schedule is removed with `DELETE .../schedule`; each of the four writes is followed by a `GET` for the `_rev`.

## Modules and interfaces

### `apps/content/src/slot-calendar.ts` (new, pure, deep)

No imports besides zod and types; no clock; `Intl.DateTimeFormat` only.

```ts
export interface SlotConfig {
  news: { times: string[]; capacity: number };       // "HH:MM", sorted, unique
  events: { latestDaysBeforeStart: number };
}
export const DEFAULT_SLOT_CONFIG: SlotConfig;         // news 08:00, 12:00, 17:00, capacity 1; events 0
export class SlotConfigError extends Error {}         // message names each wrong field
export function parseSlotConfig(input: unknown): SlotConfig;
export function isTimeZone(value: string): boolean;
export function slotsBetween(config: SlotConfig, timeZone: string, from: Date, to: Date): Date[]; // news, from <= t < to, ascending
export function nextSlotAfter(config: SlotConfig, timeZone: string, after: Date): Date;           // strictly later
export function isSlot(config: SlotConfig, timeZone: string, at: Date): boolean;
export function eventDue(config: SlotConfig, event: { startsAt: string }, stagedAt: Date): { due: Date; deadline: Date; late: boolean };
export function isEnded(event: { startsAt: string; endsAt?: string; allDay: boolean }, timeZone: string, now: Date): boolean;
export function localText(at: Date, timeZone: string): string; // "2030-05-02T08:00+01:00"
```

- Wall time to instant: guess the instant as if UTC, read the zone's offset at the guess with `formatToParts`, correct, repeat once. A time in the spring gap gives the first instant after the gap; a time that happens twice gives the earlier instant.
- `isEnded` is the site's `hasEnded` rule (`apps/site/src/lib/events.ts:135`): with an `endsAt` and not all-day, `now >= endsAt`; otherwise the local date of now is after the local date of `endsAt ?? startsAt`. Copy the site's test cases.
- `deadline` is `startsAt` minus `latestDaysBeforeStart` times 24 hours.

### `apps/content/src/publisher.ts` (the port)

```ts
export interface DraftPublisher { createDraft(...); updateDraft(...); }   // today's Publisher, renamed
export interface EntryRef { collection: Collection; entryId: string }
export type EntryState =
  | { found: true; status: "draft" | "scheduled" | "published"; scheduledAt: string | null; rev: string }
  | { found: false };
export type EntryWrite = { outcome: "done"; rev: string } | { outcome: "not_found" };
export interface Publisher extends DraftPublisher {
  readEntry(ref: EntryRef): Promise<EntryState>;
  schedule(ref: EntryRef, at: string): Promise<EntryWrite>;
  clearSchedule(ref: EntryRef): Promise<EntryWrite>;
  publish(ref: EntryRef): Promise<EntryWrite>;     // sends no content
  unpublish(ref: EntryRef): Promise<EntryWrite>;
}
```

Anything else rejects, as today.

- `emdash-publisher.ts`: `GET /_emdash/api/content/{c}/{id}` (status from `data.item.status`, any value other than `published` or `scheduled` reads as `draft`; `scheduledAt` from `data.item.scheduledAt`; rev from `data._rev`); `POST .../schedule` with `{ scheduledAt }`; `DELETE .../schedule`; `POST .../publish`; `POST .../unpublish`. 404 on any of them is not found; other non-2xx is the existing `refusal`. After a 2xx write, one `GET` supplies the `rev`.
- `fake-publisher.ts`: `FakeEntry.status` becomes `"draft" | "scheduled" | "published"`, plus `scheduledAt: string | null`. The five operations are recorded in `calls` (`op` and `ref`, `at` for schedule) and run `beforeCall`. Behaviour follows EmDash: schedule on a non-published entry sets `scheduled`; clear sets `draft` unless published; publish sets `published` and clears `scheduledAt`; every write gives a new rev. New editor actions: `publishAsEditor`, `unpublishAsEditor` (status `draft`, new rev). `updateDraft` on a published entry keeps answering as today (the guard stops the draft run from reaching it).

### `apps/content/src/store.ts`

Schema, appended as `ALTER TABLE publications ADD COLUMN IF NOT EXISTS`: `published_at VARCHAR`, `mirrored_slot VARCHAR`, `slot_set_by VARCHAR` (`cycle` or `person`), `late BOOLEAN`. `slot` holds a UTC ISO instant.

```ts
export interface Link { collection; entryId; rev; state; slot: string | null; slotSetBy: "cycle" | "person" | null;
                        late: boolean; publishedAt: string | null; mirroredSlot: string | null }
export interface CycleItem { id; externalId; kind; title; stage: Stage; updatedAt: string;
                             event?: { startsAt: string; endsAt?: string; allDay: boolean }; link: Link | undefined }
cycleWork(): Promise<CycleItem[]>;        // items at staged or scheduled, events at published, and any item whose link has a mirroredSlot; updatedAt then id
cycleItem(id: string): Promise<CycleItem | undefined>;   // any stage
recordSlot(id, slot: { at: string; setBy: "cycle" | "person"; late: boolean }, note: { actor; at; reason; ifUnchangedSince? }): Promise<MoveResult>;
recordPublication(id, publishedAt: string, rev: string | undefined, move: MoveRequest): Promise<MoveResult>;
updateLink(id, patch: { mirroredSlot?: string | null; rev?: string; state?: LinkState }): Promise<void>;
calendarItems(from: string, to: string): Promise<{ slotted: CalendarRow[]; unscheduled: CalendarRow[] }>;
```

- `recordSlot`: one transaction. Item at `staged`: move to `scheduled` through `#move`. Item at `scheduled`: write the slot, set `updated_at`, add an audit entry with stage `scheduled` (a change to the item, so the audit rule holds; the lifecycle is not asked because the stage does not change). Any other stage: refused.
- `recordPublication`: one transaction; applies the move first and writes `published_at` (and `mirrored_slot = NULL`, the rev) only if the move was allowed.
- `#move` and the changed-resend path in `ingest` clear the slot fields (decision 8). `draftWork` and `getItem` read the new columns. `recordDraft` per decision 9.
- `calendarItems`: `slotted` are items at `scheduled` or `published` whose slot is in the range; `unscheduled` are the items at `staged`.

### `apps/content/src/publication-cycle.ts` (new, deep)

```ts
export interface CycleDeps { now: () => Date; publisher: Publisher; slots: SlotConfig; timeZone: string }
export type ActionOutcome<T> =
  | { ok: true; doc: T }
  | { ok: false; why: "not_found" | "stage" | "withdrawn" | "invalid" | "full" | "publisher"; message: string };
export function createCycle(store: ContentStore, deps: CycleDeps): {
  run(actor: string): Promise<CycleRunDoc>;
  publishNow(itemId: string, actor: string): Promise<ActionOutcome<PublishNowDoc>>;
  moveToSlot(itemId: string, at: Date, actor: string): Promise<ActionOutcome<MoveSlotDoc>>;
  clearStaleMirrors(): Promise<void>;       // never rejects
};
export function readCalendar(store, config: { slots; timeZone }, from: Date, to: Date): Promise<CalendarDoc>; // needs no publisher
```

All four methods go through the one lock. Each takes `now()` once and uses it for every decision and write of that operation.

`run`, in order, each item on its own:

1. **Clear stale mirrors**: links with a `mirroredSlot` whose item is not `scheduled`: `clearSchedule`, then `updateLink({ mirroredSlot: null, rev })`. Not found also clears the column. A failure is left for the next time and is not a result.
2. **Archive**: events at `published`, `staged` or `scheduled` for which `isEnded`. Published: `unpublish` (not found is fine), then move to `withdrawn`. Staged or scheduled: clear the mirror if there is one, then move. Reason: `Archived: ended <endsAt>` or `Archived: last day <YYYY-MM-DD> is over`. A publisher failure gives `failed` and no move.
3. **Assign**: items at `staged`, oldest `updatedAt` first, then id. News: the first `nextSlotAfter(now)` with fewer than `capacity` items at `scheduled` in it (counted from this run's `cycleWork` plus this run's assignments; give up with `failed` after 400 slots). Event: `eventDue` with `stagedAt = updatedAt`. `recordSlot` with `setBy: "cycle"`; reason names the slot instant, and `past the deadline` when late. Then mirror under M1 and decision 2; a mirror failure sets `mirror: "failed"` and the error on the result.
4. **Re-mirror**: items at `scheduled` whose `mirroredSlot` is not their slot, under M1.
5. **Publish**: items at `scheduled` with `slot <= now`, by the decision below.

Publish decision (also used by `publishNow`):

| Entry (`readEntry`) | Link `publishedAt` | Action |
| --- | --- | --- |
| rejects | any | `failed`; item unchanged |
| not found | any | move to `withdrawn`: `Entry <id> in <collection> was not found in EmDash` |
| not `published` | set | move to `withdrawn`: `An editor unpublished entry <id> in <collection>; it stays unpublished` |
| `published` | not set | `recordPublication`, no call: `Entry <id> in <collection> was already published in EmDash (slot <slot>)` |
| `published` | set | `recordPublication`, no call: `Entry <id> in <collection> is still published; not updated` |
| `draft` or `scheduled` | not set | `publish`; then `recordPublication`: `Published <collection> entry <id> (slot <slot>)`. A refused move: `unpublish`, result `failed` (decision 3) |

Every store write carries `ifUnchangedSince` with the `updatedAt` the item had when read (after a `recordSlot` in the same operation, the operation's `at`).

`publishNow`: unknown id `not_found`; stage other than `staged` or `scheduled` gives `stage` (message names the stage); from `staged`, `recordSlot` at now with `setBy: "person"` and reason `Publish now`, then the decision with reason `Publish now`; a withdrawal gives `withdrawn`; a publisher failure gives `publisher` and, for a staged item, the item stays `scheduled` at now for the next run (state this in the test).

`moveToSlot`: stage as above. News: `isSlot` and `at > now`, else `invalid`; a slot holding `capacity` other scheduled items gives `full`. Event: `now < at < startsAt`, else `invalid`. `recordSlot` with `setBy: "person"`, `late` recomputed for events, reason `Moved to slot <new>` or `Moved from slot <old> to slot <new>`. Then mirror under M1. The cycle never reassigns an item at `scheduled`, so a person's slot is kept.

`readCalendar`: `slotsBetween` for news (empty slots included) merged with `calendarItems`; a slot with items that is not a configured news slot is listed with the kind of its items and `capacity: null`.

### `apps/content/src/api.ts`

`SCHEDULER_ACTOR = "scheduler"`. `PublicationDoc` gains `slot: string | null`, `publishedAt: string | null`, `late: boolean`. `DraftOutcome` gains `skipped`; `DraftRunDoc` gains `skipped`. New:

```ts
export type CycleAction = "assigned" | "published" | "archived" | "withdrawn" | "failed";
export interface CycleResult { itemId; externalId; action: CycleAction; slot?: string; late?: boolean; mirror?: "failed"; error?: string; reason?: string }
export interface CycleRunDoc { results: CycleResult[]; assigned: number; published: number; archived: number; withdrawn: number; failed: number }
export interface PublishNowDoc { itemId; externalId; stage: "published"; collection; entryId }
export interface MoveSlotDoc { itemId; externalId; stage: "scheduled"; slot: string; local: string }
export interface CalendarItem { itemId; externalId; title; stage: "scheduled" | "published" | "staged"; late: boolean }
export interface CalendarSlot { kind: "event" | "news"; at: string; local: string; capacity: number | null; items: CalendarItem[] }
export interface CalendarDoc { timeZone: string; from: string; to: string; slots: CalendarSlot[]; unscheduled: CalendarItem[] }
```

### `apps/content/src/app.ts`

- `AppDeps` gains `slots?: SlotConfig` (default `DEFAULT_SLOT_CONFIG`) and `timeZone?: string` (default `"UTC"`). `HttpError` status gains 409 and 502. The cycle is made once when a publisher is given.
- `POST /api/cycle` → `run(actor)`, 200. `POST /api/items/:id/publish` and `POST /api/items/:id/slot` map `why`: `not_found` 404, `stage`, `withdrawn` and `full` 409, `invalid` 400, `publisher` 502. All three answer 503 without a publisher.
- `/slot` body: JSON object with `at`, a string matching ISO 8601 date-time with seconds and `Z` or an offset; else 400.
- `GET /api/calendar`: `from` default now, `to` default `from` plus 7 days; same instant format; `to <= from` or a range over 31 days is 400. Works without a publisher.
- `POST /api/batches`: after `store.ingest`, when a publisher is configured, `await cycle.clearStaleMirrors()` (M2). The answer does not change.

### `apps/content/src/draft-run.ts`

Dependency typed `DraftPublisher`. For a link with `publishedAt`, before the conflict check: no publisher call, `moveItem` to `staged` with `Not sent: entry <id> in <collection> is published; the published entry was not updated`, outcome `skipped`.

### `apps/content/src/cli.ts`

- `Command` gains `options?: string[]` (names of per-command string flags; `parse` allows `from` and `to`, and `runCli` refuses one a command does not list with exit 2).
- `cycle`: one line per result (external id, action, slot in UTC or the error or reason), then `<n> actions: a assigned, p published, r archived, w withdrawn, f failed`; exit 1 when `failed > 0`.
- `calendar [--from <t>] [--to <t>]`: slots grouped under a local-day heading (the date part of `local`), each slot `HH:MM  kind  n/capacity` with its items indented, then `Unscheduled` and its items.
- `publish <id>`: prints `<externalId>  published  <collection>  <entryId>`. HTTP 502 and 503 are exit 1 through the existing `exitFor`; 409 is exit 4; 404 is exit 3.
- `move <id> <at>`: prints `<externalId>  scheduled  <local>`. 400 is exit 2.
- `draftText` and `draftLine` show `skipped`.

### `apps/content/src/server.ts`, `main.ts`, configuration

- `startServer` options gain: `slots?`, `timeZone?`, `now?`, `publisher?: Publisher` (used instead of `emdash` when given; tests pass the fake), `cycle?: { intervalMs: number; every?: (fn: () => Promise<void>, ms: number) => () => void; log?: (text: string) => void }`. `every` defaults to `setInterval` with `unref`; its return value stops it, and `close` calls it.
- The tick: skipped while the last one is still going; otherwise `app.fetch(new Request("http://content/api/cycle", { method: "POST", headers: { [ACTOR_HEADER]: SCHEDULER_ACTOR } }))`; a rejection or a status other than 200 is logged, and the timer goes on. No timer when there is no publisher or `intervalMs` is 0.
- `apps/content/src/config.ts` (new): `loadSlotConfig(env, cwd)` reads `CONTENT_SLOTS` (default `apps/content/config/slots.json`; a missing file gives the defaults, a file that is not JSON or not valid throws `SlotConfigError` naming the path) and `loadTimeZone(env, cwd)` reads `REGION_CONFIG` (default `apps/site/config/region.json`), takes `timeZone` and checks it with `isTimeZone`. The content server does not import the site's code; it reads one field.
- `apps/content/config/slots.json` (new): the default configuration.
- `main.ts`: reads the two files and `CONTENT_CYCLE_INTERVAL_MS` (whole number, 0 or more, default 60000); any error prints the message and exits 1. The header comment lists the three names. No agent guide lists the server's variables today, so `main.ts` is the one place.

### `GLOSSARY.md`

The design phase could not edit this file (the edit was refused), so the build phase applies these, in the "Content store" section, with no implementation detail:

- **Publisher** (replace the second sentence): The part of the content server that writes entries to EmDash: drafts, and for the publication cycle the mirror, publishing and unpublishing.
- **Link** (replace the definition): What the content server keeps about an item's entry: the collection, the entry id, the `_rev` of the publisher's last write, a state (draft or conflict), the item's slot and the time the content server published the entry.
- **Slot**: A time at which items of one kind are published, set in configuration as a local time in the region's time zone. An item holds one slot, kept as an instant. _Avoid_: window, schedule time
- **Publication cycle**: The rule that assigns staged items to slots and publishes each at its slot time. Staged news takes the next free slot; a staged event is due at once.
- **Cycle run**: One pass of the publication cycle: it archives ended events, assigns every staged item a slot and publishes every scheduled item whose slot time has come. The content server starts one on a timer; an operator can start one.
- **Calendar**: The slots in a range of time with the items in each, and the staged items not yet assigned.
- **Mirror**: An item's slot time set as the schedule of its EmDash entry, so the admin shows it. It is removed when the item leaves scheduled without being published.
- **Archive**: To unpublish an ended event's entry and move its item to withdrawn.
- **Late**: Said of an event staged after its deadline, the configured number of days before its start. It is still published.

## Tests and their seams

No test sleeps or uses a real timer. No assertion depends on today's date or the machine's zone.

1. **Seam: the slot calendar's interface.** `slot-calendar.test.ts` (new), table-driven, C1 to C7: `Europe/London` winter and summer, `America/New_York`, both clock-change days in each, next slot across midnight, every parse refusal with its field name, defaults, `eventDue` on both sides of the deadline, `isEnded` with the site's cases.
2. **Seam: the HTTP interface, in process** (`createApp` over `:memory:`, fake publisher, fake URL checker, a clock the test sets, `slots` and `timeZone` given). `publication-cycle.test.ts` (new), C8 to C39 as changed above. Helpers follow `draft-run.test.ts` (`openTestApp`, `ingest`, `registerBrief`, `runCheck`, `stageAll`), with a clock that has `set(iso)` and still ticks one millisecond per reading so guards work. Region zone `Europe/London` with dates in summer, so UTC and local differ; one group runs in `America/New_York`. Assertions read HTTP answers and the fake's `entries()` and `calls` only. Must include:
   - assigning order, capacity 1 and 2, history, `publication.slot`, the schedule call (C8 to C13);
   - events: published in the staging run, no schedule call, `late` (C14, C15);
   - publish at 07:59 and 08:00 local, actor, no content sent, conflict link, repeat run, catch-up, one failure among several, already published, not found, 503 (C17 to C25);
   - the race: publish undone, item at `received` (C26);
   - never published: 409s by stage, rejected item with a link, editor unpublish then resend, draft-run guard with `skipped` (C27 to C29, C31);
   - M2: after a changed resend's ingest alone the fake's entry is `draft` with no scheduled time; with a failing clear the ingest still answers 200 and the next cycle run clears it; the rejected resend's entry is never `scheduled` when its old slot time passes;
   - archiving: `endsAt` passed, all-day at 23:30 and 00:00 local, staged and scheduled events, failing unpublish, news never archived (C32 to C36);
   - publish now, move to slot (news and event, each refusal), calendar and its validation, status counts (C37 to C39);
   - two cycle requests sent at once publish an item once (the lock).
3. **Seam: the CLI function** with injected I/O whose `fetch` is the in-process app. `cli.test.ts` gains C40 to C44, with every exit code.
4. **Seam: the publisher port's EmDash adapter** with a fake `fetch`. `emdash-publisher.test.ts` gains C45: method, path, body and bearer header of each request, the follow-up `GET`, 404 as not found, a 500 as a rejection whose text has the status and not the token.
5. **Seam: `startServer`** with `every`, `publisher`, `now` and `log` injected. `server.test.ts` gains C46: the tick's run records the actor `scheduler`; a second tick during a blocked run sends no second request; a failing run is logged and the next tick runs; no timer without a publisher or with interval 0; `close` stops the timer.
6. **Seam: configuration loading.** `config.test.ts` (new), C47, with temporary files: missing slots file, invalid slots file, invalid region zone, and the committed `slots.json` equals `DEFAULT_SLOT_CONFIG`.
7. **Seam: a database file.** `store-file.test.ts` gains C49: a file written with the old `publications` columns opens, keeps its link, and a cycle run works on it.
8. **Integration**, `emdash-publisher.integration.test.ts`, C48, skipped unless `EMDASH_URL` and `EMDASH_TOKEN` are set: draft, schedule one hour ahead, read `scheduled` and the time, clear, read `draft`, publish, read `published`, unpublish, read not `published`.

Existing tests: `lifecycle.test.ts` unchanged. `draft-run.test.ts` and `store-file.test.ts` per decision 10. Fake-publisher type changes may need `status` narrowing in existing tests.

## Order of work

1. `slot-calendar.ts` with its test.
2. Port types, fake publisher, EmDash adapter with its test.
3. Store: columns, `recordDraft` fix, new operations, slot clearing; `api.ts` types.
4. `publication-cycle.ts`, the routes in `app.ts`, the ingest clear, the draft-run guard; `publication-cycle.test.ts`.
5. CLI commands and tests.
6. `config.ts`, `slots.json`, `server.ts` timer, `main.ts`; tests.
7. File-migration and integration tests; `pnpm lint`, `pnpm typecheck`, `pnpm test`.

## Not done here

- Updating a published entry from a corrected resend (feedback item 3). A published item that is resent goes to `received` while its entry stays live; if the new version is rejected the old entry stays live until an editor acts. A follow-up ticket should cover both.
- Noticing that an editor removed a schedule in the admin: the cycle still publishes at the slot time.
- No browser check: nothing on the site changes, and making an entry go live needs an EmDash token a person creates.
