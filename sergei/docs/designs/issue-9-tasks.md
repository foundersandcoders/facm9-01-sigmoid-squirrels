# Tasks: CP-06 Event pages: upcoming list and event detail (issue #9)

> Solution: `docs/designs/issue-9-solution.md`. Criteria numbers (1 to 21) below are that document's.
> Vocabulary: module, interface, seam, adapter, depth (`codebase-design`); upcoming event, ended event (`GLOSSARY.md`); region, collection, entry, seed, source (`specs/content-platform.md`).

## 0. Decisions already made (do not reopen)

| Topic | Decision |
|---|---|
| Price when the entry has none | Show **no price**. Show "Free" only when the price text says free (any letter case, surrounding spaces ignored). A missing price means unknown, not free. |
| Start time, no end time, not all-day | The event stays listed **until the end of its local day** in the region's time zone. It does not drop off at its start. |
| Page of an ended event | **HTTP 200** with the note "This event has ended". 404 only for unknown slugs and entries that are not published. Removing ended events is CP-09. |
| GLOSSARY | A root `GLOSSARY.md` is created with two terms this ticket sharpens: **ended event**, **upcoming event**. The design phase could not write outside `docs/designs/`, so the implementer creates it (T0). |
| ADR | None. Every choice below is cheap to reverse (one module, two pages). |
| Packages, root configuration, `factory.policy.json`, existing test files | Not changed. |

## 1. Shape of the change

```
GLOSSARY.md                                new   ended event, upcoming event (T0)
apps/site/src/lib/entry-values.ts          new   internal: CmsEntry, text(), instant(), isPublished() moved out of home-listing
apps/site/src/lib/home-listing.ts          edit  imports the three helpers; re-exports the CmsEntry type; behaviour unchanged
apps/site/src/lib/events.ts                new   MODULE events (all logic of both pages)
apps/site/src/lib/events.test.ts           new   tests (test-writing phase)
apps/site/src/lib/seed-events.test.ts      new   tests (test-writing phase); seed.test.ts is not edited
apps/site/src/pages/events/index.astro     new   events page: query EmDash, call the module, place values
apps/site/src/pages/events/[slug].astro    new   event page: same
apps/site/src/layouts/Base.astro           edit  header link to /events; styles for the new pages
apps/site/seed/seed.json                   edit  a body on one event, one ended event, one long source URL
```

One deep module, **events**, carries everything a reader-visible decision depends on: which events are upcoming, order, filter, formatting, link safety. Its interface is two functions. The two `.astro` pages are thin callers; they hold no condition beyond "show when not null".

EmDash is used directly from the pages, as on the home page. There is one adapter (the real EmDash), so a seam of our own in front of it would be hypothetical. The module takes EmDash's return shapes as plain data, so it is tested without EmDash.

### Seams the tests go at

| Seam | Interface crossed | Test kind |
|---|---|---|
| S1 running site over HTTP | `GET /events`, `GET /events?category=…&tag=…`, `GET /events/<slug>` | browser check (§6) |
| S2 events module | `buildEventsPage(input)`, `buildEventPage(input)` | vitest, pure, node environment, fixed clock |
| S3 seed file | the committed `apps/site/seed/seed.json` | vitest reads the file |

Dependency categories (DEEPENING.md): S2 is in-process (pure computation, `Intl` only; the clock is an argument). EmDash is exercised only at S1. `entry-values.ts` is an internal seam: it has no test file of its own and is covered through `buildHomeListing` (locked tests) and the events module.

## 2. Checked against the installed EmDash (0.1.1)

Read from `apps/site/node_modules/emdash/src` (`query.ts`, `loader.ts`, `taxonomies/index.ts`, `ui.ts`, `seed/apply.ts`). The implementer does not need to repeat this.

| Fact | Consequence |
|---|---|
| `getEmDashCollection("events", { status: "published" })` with no `limit` runs with no SQL `LIMIT` and returns no `nextCursor`. | One call returns every published event. **Do not pass `limit`; no cursor loop is needed.** If a later change adds `limit`, it must follow `nextCursor`. |
| Each entry is `{ id, data }` where `id` is the slug (the database id when the slug is empty), and `data` holds the fields plus `data.id` (database id, a ULID), `data.slug`, `data.status`. A top-level `status` may or may not survive Astro's live collection. | The module reads the status from `entry.status ?? entry.data.status`, the slug from `data.slug` falling back to `entry.id`, and the database id from `data.id` falling back to `entry.id`. |
| The seed's `id` (`sample-event-1`) is only a reference inside the seed; the database id is generated. The seed's `slug` is stored as the slug. | URLs use the slug. Nothing may depend on the seed `id`. |
| `getEmDashEntry("events", key)` matches `slug = key OR id = key`, and returns `entry: null` unless the entry is published (or scheduled and due). Not found is not an `error`. | Unknown and unpublished slugs give `null` → 404. Because it also matches the database id, the page compares the returned slug with the URL parameter and gives 404 when they differ, so each event has exactly one URL. |
| `datetime` fields arrive as ISO strings; `sources` (type `json`) arrives parsed as an array; `body` arrives as a Portable Text array; `all_day` may arrive as `true`/`false` or as SQLite `1`/`0`. | The module accepts `Date` or string for instants, and treats `true` and `1` as all-day. (`home-listing` only accepts `true`; do not change it.) |
| Terms: `getTermsForEntries(collection, entryIds, taxonomyName)` from `"emdash"` returns `Map<databaseId, TaxonomyTerm[]>`; `getEntryTerms(collection, entryId, taxonomyName?)` returns `TaxonomyTerm[]`. A term has `name` (taxonomy), `slug`, `label`. Both are keyed by the **database id**, not the slug. | The pages pass `data.id` values to these functions. The module accepts the maps as they come. |
| Rich text: `import { PortableText } from "emdash/ui"`, used as `<PortableText value={…} />`. Link marks are `markDefs` items `{ _key, _type: "link", href }`; EmDash sanitises the `href`. | The event page renders the body with this component only. |
| Taxonomy names in the seed are `category` and `tag`. | Query parameter names and taxonomy names are the same two words. |

## 3. Alternatives compared

**A. How "ended" is computed for an event with no end time or all-day.**
1. *Compare local calendar dates* (chosen). Take the local date (`YYYY-MM-DD`) of the anchor instant and of `now` in the region's time zone, with `Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })`. The event has ended when now's local date is later than the anchor's. This is exactly "the end of its local day has passed", needs no conversion from local time back to UTC, and is correct across daylight-saving changes and for zones not on whole hours.
2. *Compute the instant of the next local midnight.* Rejected: converting a wall-clock time to an instant with `Intl` needs an offset search and has edge cases where midnight does not exist. No caller needs the instant.

**B. Where the filter is applied.**
1. *In the module, on term slugs* (chosen, as the solution doc says). The both-must-match rule and the unknown-term case are tested at S2.
2. *EmDash's `where: { category }`.* Rejected: the installed loader applies only the first taxonomy in `where`, so category and tag together would silently ignore one.

**C. Which terms the filter links show.**
1. *Terms carried by at least one upcoming event* (chosen), computed in the module from the same term maps, before the filter is applied, sorted by label. No link leads to a list that is empty for every reader, a news-only term (the seed's "Transport") does not appear, and no extra EmDash query or tree flattening (categories are hierarchical) is needed.
2. *Every term EmDash defines* (`getTaxonomyTerms`). Rejected: two more queries, a tree to flatten, and dead links.

**D. The module's filter input.** The module takes the request's `URLSearchParams` (chosen) instead of a `{ category, tag }` object built by the page. The parameter names, "empty means absent" and "first value wins" stay behind the interface; the page passes `Astro.url.searchParams` and the tests pass `new URLSearchParams("category=music")`.

**E. Shared entry helpers.** `text`, `instant` and the published check move to `entry-values.ts` and `home-listing.ts` imports them (chosen), instead of exporting them from `home-listing` (which would widen its interface with things its callers do not need) or copying them. `home-listing.ts` keeps `export type { CmsEntry }` because its locked test imports the type from there.

## 4. Tasks

Order: T0 → T1 → (tests T2t, T3t by the test-writing phase) → T2 → T3 → T4 → T5 → T6.

### T0. Glossary (`GLOSSARY.md` at the repository root)

Create the file with exactly this content (no implementation details belong in it):

```md
# Content platform

The regional site and its content: events and news for one region, held in EmDash and shown to readers. Other terms (region, region configuration, site, collection, entry, seed, source, reader, editor) are defined in `specs/content-platform.md`.

## Language

**Ended event**:
An event whose end time has passed or, when it has no end time or is all-day, whose last local day in the region's time zone is over.
_Avoid_: past event, expired event, old event

**Upcoming event**:
A published event that is not an ended event; it includes an event that has started and is still going on.
_Avoid_: future event, current event
```

### T1. Internal module: entry values (`apps/site/src/lib/entry-values.ts`)

```ts
/** An entry as EmDash returns it from a collection or entry query. */
export interface CmsEntry { id: string; status?: string; data: Record<string, unknown> }
export function text(value: unknown): string | null;      // trimmed; null when not a string or blank
export function instant(value: unknown): Date | null;     // Date or ISO string; null when missing or invalid
export function isPublished(entry: CmsEntry): boolean;    // status ?? data.status is absent or "published"
```

- Move the bodies from `home-listing.ts` unchanged. `isPublished` replaces `isListed`; it additionally looks at `data.status` when the top-level `status` is absent (the locked home-listing fixtures never set `data.status`, so their results do not change).
- `home-listing.ts`: import the three, delete its private copies, add `export type { CmsEntry } from "./entry-values";`. Nothing else changes. `home-listing.test.ts` must pass untouched.

### T2. Module: events (`apps/site/src/lib/events.ts`) (criteria 1 to 5, 7 to 10, 12 to 15, 17, 18, 20)

Interface:

```ts
import type { CmsEntry } from "./entry-values";
import type { Region } from "./region";

type RegionFormat = Pick<Region, "timeZone" | "locale">;

/** A taxonomy term as EmDash returns it; only these two keys are read. */
export interface TermRef { slug: string; label: string }
/** EmDash's getTermsForEntries result: database id of the entry → its terms. */
export type TermsByEntry = ReadonlyMap<string, readonly TermRef[]>;

export interface EventRow {
  slug: string;
  href: string;               // "/events/<slug>", slug URL-encoded
  title: string;
  summary: string | null;
  venueName: string | null;
  allDay: boolean;
  startsAt: string;           // ISO 8601 UTC instant, for <time datetime>
  startsAtText: string;       // region time zone and locale; date only when all-day
}
export interface FilterLink { slug: string; label: string; href: string; active: boolean }
export interface EventsPage {
  rows: EventRow[];
  categories: FilterLink[];
  tags: FilterLink[];
  clearHref: string | null;   // "/events" when a filter is active, else null
  emptyText: string | null;   // a sentence when rows is empty, else null
}
export function buildEventsPage(input: {
  entries: readonly CmsEntry[];
  terms: { category: TermsByEntry; tag: TermsByEntry };
  region: RegionFormat;
  query: URLSearchParams;
  now: Date;
}): EventsPage;

export interface TermLink { label: string; href: string }
export interface SourceView {
  title: string;              // link text
  href: string | null;        // http(s) URL, else null (shown as text)
  publisher: string | null;   // null when it was used as the title
  excerpt: string | null;
}
export interface EventPage {
  slug: string;
  title: string;
  summary: string | null;
  ended: boolean;
  allDay: boolean;
  startsAt: string;
  startsAtText: string;
  endsAt: string | null;
  endsAtText: string | null;
  venueName: string | null;
  venueAddress: string | null;
  price: string | null;
  bookingUrl: string | null;
  body: readonly unknown[] | null;   // Portable Text blocks, passed through for EmDash's renderer
  sources: SourceView[];
  categories: TermLink[];
  tags: TermLink[];
}
/** Null when the entry is not published or has no usable title or start: the page answers 404. */
export function buildEventPage(input: {
  entry: CmsEntry;
  terms: { category: readonly TermRef[]; tag: readonly TermRef[] };
  region: RegionFormat;
  now: Date;
}): EventPage | null;
```

Behaviour hidden behind the two functions. Neither throws on entry content.

*Reading an entry (both functions)*
- Published check: `isPublished`. Title and `starts_at` are needed; an entry without them is dropped (list) or gives `null` (page).
- Slug: `text(data.slug) ?? entry.id`. Database id (key into `TermsByEntry`): `data.id` when a non-empty string, else `entry.id`. An entry missing from a term map has no terms.
- All-day: `data.all_day === true || data.all_day === 1`.
- End: `ends_at` is used only when it is a valid instant not earlier than the start; otherwise the event has no end.

*Ended (glossary: ended event)*
- Timed end (has an end, not all-day): ended when `now >= end`.
- Otherwise (no end, or all-day): the anchor is the end when present, else the start. Ended when the local date of `now` in the region's time zone is later than the local date of the anchor (alternative A1).
- An event that has started and not ended is upcoming.

*Events page*
- Upcoming = published, usable, not ended.
- Filter: `category` and `tag` from `query`, first value of each, trimmed; blank is absent. A row is kept when its category slugs include the category (if given) and its tag slugs include the tag (if given). An unknown term keeps nothing. Other query parameters are ignored.
- Order: by start, earliest first; ties keep input order (stable sort).
- `startsAtText`: as on the home page (`dateStyle: "full", timeStyle: "short"`; `dateStyle: "full"` only when all-day).
- `categories` / `tags`: the distinct terms (by slug) carried by upcoming events **before** the filter is applied, sorted by label with `localeCompare(…, region.locale)`. `active` is true when the slug equals the active filter value. `href` sets that taxonomy's parameter and keeps the other taxonomy's active value: with `tag=outdoors` active, the Music link is `/events?category=music&tag=outdoors`. Parameter order in every href is `category` then `tag`; values are encoded with `URLSearchParams`.
- `clearHref`: `"/events"` when a category or tag is active (known or not), else `null`.
- `emptyText`: `null` when there are rows; `"No upcoming events match this filter."` when a filter is active; `"No upcoming events."` otherwise.

*Event page*
- `ended`: the rule above.
- `startsAtText`: as in the list. `endsAt` / `endsAtText`: `null` when there is no end. Timed event: when the end falls on the same local day as the start, the end shows the time only (`timeStyle: "short"`); otherwise full date and time. All-day event: `null` when the end is on the same local day as the start; otherwise the end's date only.
- `price`: `text(data.price)`; when it equals "free" ignoring case, `"Free"`; blank or missing → `null`.
- `bookingUrl`: the trimmed `booking_url` when `new URL` parses it and its protocol is `http:` or `https:`; else `null`.
- `venueName`, `venueAddress`, `summary`: `text(…)`.
- `body`: `data.body` when it is a non-empty array; else `null`.
- `sources`: when `data.sources` is an array, each item that is a plain object becomes a `SourceView`; everything else is skipped. `href` by the same http(s) rule as the booking link. `title`: the source's title; else its publisher (then `publisher` is `null`); else the host of an http(s) URL; else the raw URL text; a source with none of these is skipped. `excerpt`: `text(…)`.
- `categories` / `tags`: one `TermLink` per term, in the order given, `href` = `/events?category=<slug>` or `/events?tag=<slug>`.

Fixed English words live in this module or the pages; no place name anywhere (criterion 20).

**Tests (T2t), `apps/site/src/lib/events.test.ts`, seam S2.** First line `// @vitest-environment node`. Fixtures: entries shaped `{ id: "<slug>", data: { id: "<db id>", slug: "<slug>", status: "published", title, starts_at, … } }`, with the slug and the database id different, so a test fails if the wrong one is used as a URL or a map key. Regions: `{ timeZone: "Europe/London", locale: "en-GB" }`, plus `America/New_York`/`en-US`, `Pacific/Auckland`/`en-NZ` and `Asia/Kolkata`/`en-IN` where named. Every call passes an explicit `now`. Assert on substrings of formatted text (day number, month name, `HH:MM`), never the whole string.

*buildEventsPage: what is listed*
1. Rows come out earliest start first whatever the input order; two events with the same start keep input order.
2. An entry with `data.status: "draft"` (and one with top-level `status: "draft"`) is absent; a published one is present.
3. Timed end: `ends_at` one minute before `now` → absent; one minute after `now` with a start before `now` (ongoing) → present; `ends_at` equal to `now` → absent.
4. A future event is present; an event without `starts_at`, with `"not a date"`, or without a title is dropped and the rest remain; no throw.
5. No end, not all-day, London: start `2027-06-25T10:00:00Z`; `now` `2027-06-25T22:59:00Z` (23:59 local) → present; `now` `2027-06-25T23:00:00Z` (00:00 local next day) → absent.
6. Local day differs from UTC: start `2027-06-25T23:30:00Z` (26 June local), no end; `now` `2027-06-26T22:30:00Z` → present (a UTC-date comparison would drop it); `now` `2027-06-26T23:00:00Z` → absent.
7. All-day with a multi-day end: start `2027-07-10T00:00:00Z`, end `2027-07-12T00:00:00Z`, `all_day: true`; `now` on 12 July 22:00 local → present; `now` on 13 July 00:30 local → absent. All-day with no end: listed through its start day, absent the next local day.
8. Daylight-saving change (London, clocks go back on 31 October 2027): start `2027-10-31T09:00:00Z`, no end; `now` `2027-10-31T23:30:00Z` (23:30 GMT, same local day) → present; `now` `2027-11-01T00:00:00Z` → absent. Spring forward (28 March 2027): start `2027-03-28T12:00:00Z`; `now` `2027-03-28T22:30:00Z` → present; `now` `2027-03-28T23:00:00Z` (00:00 BST) → absent.
9. Zone not on whole hours and far from UTC: `Asia/Kolkata`, start `2027-06-25T10:00:00Z`, no end; `now` `2027-06-25T18:29:00Z` (23:59 local) → present; `2027-06-25T18:30:00Z` → absent. `Pacific/Auckland`: start `2027-06-25T20:00:00Z` (26 June local); `now` `2027-06-26T11:30:00Z` (23:30 local 26 June) → present.
10. `ends_at` earlier than `starts_at` is ignored: the event behaves as one with no end.
11. `all_day: 1` is treated as all-day (date-only text).

*buildEventsPage: rows*
12. A row has `slug`, `href: "/events/<slug>"` (built from `data.slug`, not `data.id`), title, summary, venue name; missing or blank summary and venue → `null`.
13. `startsAt` is the ISO instant; for `2027-06-25T23:30:00Z` in London `startsAtText` contains `26`, `June`, `00:30`; in New York it contains `25` and `7:30`; an all-day row has no `:`.
14. A slug that needs encoding (for example `"a b"`) gives an encoded `href`.

*buildEventsPage: filter*
15. Fixtures: A (category music; tag outdoors), B (category community; tags free, outdoors), C (category community; tag family), terms given through maps keyed by database id. `category=music` → A only. `tag=outdoors` → A and B. `category=community&tag=outdoors` → B only. `category=music&tag=family` → none.
16. Unknown `category=nope` → no rows, `emptyText` is a non-empty sentence, no throw. `category=` (empty) and `category=%20` behave as no filter. An unrelated parameter (`page=2`) is ignored.
17. No filter and no upcoming events → `rows: []`, `emptyText` non-empty and different from the filtered sentence; with rows → `emptyText: null`.
18. Filter links: `categories` and `tags` list each term once, sorted by label, built from upcoming events only (a term carried only by an ended or draft event is absent); they are the same list with and without an active filter. Exactly the active term has `active: true`; with an unknown active value none is active.
19. Hrefs: with no filter, the Music link is `/events?category=music`; with `tag=outdoors` active it is `/events?category=music&tag=outdoors`; the Outdoors link with `category=music` active is `/events?category=music&tag=outdoors`. `clearHref` is `null` without a filter and `"/events"` with one (also when the value is unknown).
20. An entry absent from the term maps is listed without a filter and is not listed under any filter.

*buildEventPage*
21. Returns `null` for a draft, for an entry without a title, and for one without a valid start.
22. `ended`: `false` before the end, `true` after; for no-end and all-day events it follows the local-day rule (one case each side of local midnight).
23. Start `2027-06-25T23:30:00Z`, end `2027-06-26T01:00:00Z`, London: `startsAtText` contains `26`, `June`, `00:30`; `endsAt` is `2027-06-26T01:00:00.000Z`; `endsAtText` contains `02:00` and does not contain `June` (same local day → time only).
24. End on a later local day (start `2027-08-14T18:00:00Z`, end `2027-08-15T09:00:00Z`): `endsAtText` contains `15`, `August` and `10:00`.
25. No end → `endsAt` and `endsAtText` are `null`. All-day with no end, or with an end on the same local day → `endsAtText` `null`, `startsAtText` has no `:`. All-day ending on a later day → `endsAtText` contains that day and month and no `:`.
26. Price: `"Free"`, `"free"`, `" FREE "` → `"Free"`; `"5–10 GBP"` → the same text; `""`, `"  "`, missing → `null` (never `"Free"`).
27. Booking link: `https://example.org/x` → kept; `http://…` → kept; missing, `""`, `"javascript:alert(1)"`, `"mailto:a@example.org"`, `"not a url"` → `null`.
28. Venue: name and address present → both; address missing or blank → `venueAddress: null`; both missing → both `null`.
29. Body: a non-empty array → the same array; missing, `[]`, a string → `null`.
30. Sources: a complete source → `{ title, href, publisher, excerpt }`. Missing title → the publisher is the title and `publisher` is `null`. Missing title and publisher → the URL's host is the title. URL `javascript:…` or `ftp://…` → `href: null`, the source still listed with its title. Items that are a string, `null`, a number or an array are skipped. A source with no title, publisher or URL is skipped. `sources` missing, a string or an object → `[]`. Order is kept.
31. Terms: categories and tags become links `/events?category=<slug>` and `/events?tag=<slug>` with the term's label; empty term lists → `[]`.
32. `slug` comes from `data.slug`; when `data.slug` is missing it is `entry.id`.

### T3. Seed (`apps/site/seed/seed.json`) (criteria 3, 14, 16, 19; user story 18)

Keep every existing entry, id and slug. All text is invented and titles start with "Sample:".

- **Body** on `sample-event-3` (brass band concert): Portable Text with a normal paragraph containing a link, an `h2` heading and a two-item bullet list. Shape:
  ```json
  [
    { "_type": "block", "_key": "b1", "style": "normal",
      "markDefs": [{ "_key": "l1", "_type": "link", "href": "https://example.org/sample/brass-band" }],
      "children": [{ "_type": "span", "_key": "s1", "text": "…", "marks": [] },
                   { "_type": "span", "_key": "s2", "text": "programme", "marks": ["l1"] }] },
    { "_type": "block", "_key": "b2", "style": "h2", "markDefs": [], "children": [ … "What to bring" … ] },
    { "_type": "block", "_key": "b3", "style": "normal", "listItem": "bullet", "level": 1, "markDefs": [], "children": [ … ] },
    { "_type": "block", "_key": "b4", "style": "normal", "listItem": "bullet", "level": 1, "markDefs": [], "children": [ … ] }
  ]
  ```
- **Long source** on `sample-event-3`: a second complete source whose `url` is one unbroken `https://example.org/sample/…` URL of at least 120 characters, and whose `title` is "Sample: " followed by one unbroken word of at least 60 characters (for criterion 19). Publisher "Example Archive".
- **Ended event**, new entry appended to `content.events`: id `sample-event-ended`, slug `sample-winter-quiz-night`, `status: "published"`, title "Sample: winter quiz night (ended)", a summary, `starts_at: "2025-02-08T19:00:00Z"`, `ends_at: "2025-02-08T21:30:00Z"`, `all_day: false`, `venue_name: "Sample Hall"`, **no** `venue_address`, **no** `price`, **no** `booking_url`, no body, one complete source, `taxonomies: { "category": ["community"], "tag": ["family"] }`.

After this the seed gives the browser check: three upcoming events (lantern walk: Free, address, booking link, timed end across local midnight; summer fair: all-day, Free, no address, no booking link, no body; brass band: priced, body, two sources), one draft, one ended event with no price, address or booking link.

**Tests (T3t), `apps/site/src/lib/seed-events.test.ts`, seam S3.** Read the JSON as `seed.test.ts` does. `seed.test.ts` is not edited and must still pass.
1. At least one published event has a `body` that is a non-empty array whose items each have `_type`.
2. At least one published event has ended before `2026-01-01T00:00:00Z` (its `ends_at`, or its `starts_at` when it has no end, is earlier).
3. At least three published events start after `2027-01-01T00:00:00Z`.
4. Among published events: at least one has no `price`, one has a `price` matching `/^free$/i`, and one has another non-empty price; at least one has a `booking_url` and one has none; at least one has a `venue_address` and one has none.
5. Every entry in `content.events` has a non-empty `slug` matching `/^[a-z0-9]+(-[a-z0-9]+)*$/`, and slugs are unique.
6. The slugs `sample-midnight-lantern-walk`, `sample-summer-fair`, `sample-brass-band-concert` and `sample-unpublished-event` are still present (existing entries kept).
7. At least one published upcoming event has a source `url` of 120 characters or more.

### T4. Events page (`apps/site/src/pages/events/index.astro`) (criteria 1 to 9, 19)

Frontmatter:
```astro
---
import { getEmDashCollection, getTermsForEntries } from "emdash";
import Base from "../../layouts/Base.astro";
import { buildEventsPage } from "../../lib/events";
import { loadRegion } from "../../lib/region";

export const prerender = false;

const region = loadRegion();
const { entries, error } = await getEmDashCollection("events", { status: "published" });
if (error) throw error;
const ids = entries.map((entry) => entry.data.id);
const [category, tag] = await Promise.all([
  getTermsForEntries("events", ids, "category"),
  getTermsForEntries("events", ids, "tag"),
]);
const page = buildEventsPage({ entries, terms: { category, tag }, region, query: Astro.url.searchParams, now: new Date() });
Astro.response.headers.set("Cache-Control", "no-store");
---
```
- No `limit` on the query (§2). A query error is thrown (HTTP 500) so a broken database is not shown as "no events".
- Markup, inside `<Base title={`Events | ${region.name}`}>`:
  - `<h1>Events</h1>`.
  - `<nav data-testid="event-filters" aria-label="Filter events">`: when `page.categories` is not empty, a labelled group "Categories" with `<ul class="filter-links">`, each `<li><a href={link.href} data-testid="filter-category" aria-current={link.active ? "true" : undefined}>{link.label}</a></li>`; the same for tags with `data-testid="filter-tag"`; when `page.clearHref`, `<a href={page.clearHref} data-testid="filter-clear">Show all events</a>`.
  - When `page.emptyText`: `<p data-testid="events-empty">{page.emptyText}</p>` and no `<ul>`.
  - Otherwise `<ul data-testid="events-list">` with one `<li data-testid="event-row">` per row: `<h2><a href={row.href}>{row.title}</a></h2>`, `<time datetime={row.startsAt}>{row.startsAtText}</time>`, venue name when not null, summary when not null.
- No client script.

### T5. Event page (`apps/site/src/pages/events/[slug].astro`) (criteria 10 to 18, 19)

Frontmatter:
```astro
---
import { getEmDashEntry, getEntryTerms } from "emdash";
import { PortableText } from "emdash/ui";
import Base from "../../layouts/Base.astro";
import { buildEventPage } from "../../lib/events";
import { loadRegion } from "../../lib/region";

export const prerender = false;

const region = loadRegion();
const { entry, error } = await getEmDashEntry("events", Astro.params.slug ?? "");
if (error) throw error;
const [category, tag] = entry
  ? await Promise.all([getEntryTerms("events", entry.data.id, "category"), getEntryTerms("events", entry.data.id, "tag")])
  : [[], []];
const found = entry ? buildEventPage({ entry, terms: { category, tag }, region, now: new Date() }) : null;
const event = found && found.slug === Astro.params.slug ? found : null;
if (!event) Astro.response.status = 404;
Astro.response.headers.set("Cache-Control", "no-store");
---
```
- 404: status 404 and, inside `<Base title={`Not found | ${region.name}`}>`, `<h1>Event not found</h1>` and a link to `/events`. This covers an unknown slug, an unpublished entry, and a database id used in place of the slug.
- Found, inside `<Base title={`${event.title} | ${region.name}`}>`, in `<article data-testid="event">`:
  - `<h1 data-testid="event-title">{event.title}</h1>`.
  - When `event.ended`: `<p data-testid="event-ended">This event has ended.</p>`.
  - `<p data-testid="event-when">`: `<time datetime={event.startsAt}>{event.startsAtText}</time>` and, when `event.endsAt`, ` to <time datetime={event.endsAt}>{event.endsAtText}</time>`.
  - When venue name or address: `<p data-testid="event-venue">` with the name and, when not null, `<span data-testid="event-address">{event.venueAddress}</span>`. No label is printed for a missing part.
  - When `event.price`: `<p data-testid="event-price">{event.price}</p>`.
  - When `event.bookingUrl`: `<p><a data-testid="event-booking" href={event.bookingUrl} rel="noopener noreferrer">Book</a></p>`.
  - When `event.summary`: `<p>{event.summary}</p>`.
  - When `event.body`: `<div data-testid="event-body" class="rich-text"><PortableText value={event.body} /></div>`.
  - When categories or tags: `<ul data-testid="event-terms" class="filter-links">` with one link per term (categories first).
  - When `event.sources.length > 0`: `<section data-testid="event-sources"><h2>Sources</h2><ul>`; each `<li data-testid="event-source">`: `<a href={source.href} rel="noopener noreferrer">{source.title}</a>` when `href` is not null, else `<span>{source.title}</span>`; then, when not null, `<span data-testid="source-publisher">{source.publisher}</span>`; then the excerpt in a `<p>` when not null.
  - A link back to `/events`.
- If `tsc`-free Astro typing complains about `event.body` for `PortableText`'s `value`, cast at the call site in the `.astro` file; do not hand-build HTML.

### T6. Layout (`apps/site/src/layouts/Base.astro`) (criteria 6, 19, 20)

- Header: keep `<a href="/" data-testid="region-name">{region.name}</a>` and add `<nav><a href="/events" data-testid="nav-events">Events</a></nav>`. The header is a wrapping flex row (`display: flex; flex-wrap: wrap; gap: 1rem; align-items: baseline`). The existing `header a` rule (large, bold) must keep applying only to the region name: narrow it to `header > a`, and style `header nav a` at normal size.
- Styles that prevent sideways scrolling at 360 px:
  - `body { overflow-wrap: anywhere; }` (long words and URLs wrap anywhere in titles, addresses, sources and body text).
  - `.filter-links { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; }`, with `.filter-links li { margin-bottom: 0; }`.
  - `.rich-text img, .rich-text table, .rich-text pre { max-width: 100%; }` and `.rich-text pre { overflow-x: auto; }`.
  - `.rich-text ul { list-style: disc; padding-left: 1.5rem; }` (the global rule removes list markers).
  - `a[aria-current="true"] { font-weight: bold; }`.
  - No fixed widths; no CSS framework; do **not** hide overflow on `html` or `body` to pass the check.
- The home page (`index.astro`) is not changed.

### Summary points for the PR description

- Criteria 1 to 20 map to §5; ended events keep their page with a note (decision in §0); a missing price shows nothing.
- Filter links show only terms that have an upcoming event (alternative C).
- An existing local database keeps the old samples; remove `apps/site/data/` to reseed (this also removes the registered passkey).
- The upcoming samples are dated mid-2027; after those dates the browser check needs new sample dates.
- Likely over the policy's 400 changed lines, so a person merges.

## 5. Criteria → where each is checked

| # | Criterion | Check |
|---|---|---|
| 1 | Server-rendered list, published only | S2 tests 2; browser |
| 2 | Soonest first, stable | S2 test 1; browser |
| 3 | Ended events not listed | S2 tests 3, 5 to 10; S3 test 2; browser |
| 4 | Row content | S2 tests 12 to 14; browser |
| 5 | Empty state sentence | S2 tests 16, 17; browser |
| 6 | Header link | browser |
| 7 | Category and tag filter | S2 tests 15, 20; browser |
| 8 | Filter links, active mark, clear link, URL only | S2 tests 18, 19; browser |
| 9 | Unknown term is not an error | S2 test 16; browser |
| 10 | Stable URL, ended note | S2 tests 22, 32; browser |
| 11 | 404 for unknown and unpublished | S2 test 21; browser |
| 12 | Local date and time | S2 tests 23 to 25; browser |
| 13 | Venue and address | S2 test 28; browser |
| 14 | Price | S2 test 26; browser |
| 15 | Booking link | S2 test 27; browser |
| 16 | Body | S2 test 29; S3 test 1; browser |
| 17 | Sources | S2 test 30; browser |
| 18 | Term links | S2 test 31; browser |
| 19 | No horizontal scrolling at 360 px | browser; S3 test 7 gives the long URL |
| 20 | Locale, no place name in code | S2 test 13 (locale from region); browser; review of the diff |
| 21 | Gate | `pnpm exec oxlint --deny-warnings`, `pnpm exec tsc --noEmit`, `pnpm exec vitest run` |

## 6. Browser plan (public pages only)

The site runs at the factory's browser URL (default `http://localhost:4321`), started with `pnpm site:dev` on a fresh checkout (fresh database from the seed), demo region `Europe/London` / `en-GB`. Today is before June 2027, so the three 2027 samples are upcoming.

| Criterion (ticket) | Path | Steps |
|---|---|---|
| The events page lists published upcoming events, soonest first; ended events are not listed | `/events` | Fetch the raw HTML (no scripts): status 200 and it already contains three `[data-testid="event-row"]`. Their titles in order: "Sample: midnight lantern walk", "Sample: summer fair", "Sample: brass band concert". No row contains "must not appear" (draft) or "winter quiz night" (ended). Each row has a `<time>`, a venue name and a link to `/events/…`. The lantern walk's time text contains "26 June" and "00:30"; the summer fair's has no clock time. The header has `[data-testid="nav-events"]` linking to `/events`; the same link is present on `/`. |
| Each event has a stable URL with title, local date and time, venue and address, price (or Free), booking link when present, and the body | `/events/sample-midnight-lantern-walk` | Status 200. `event-title` is "Sample: midnight lantern walk". `event-when` contains "26 June 2027" and "00:30", an end time "02:00", and not "23:30". `event-venue` contains "Sample Riverside Steps" and "1 Sample Quay". `event-price` is "Free". `event-booking` links to `https://example.org/sample/lantern-walk`. No `event-ended`. |
| Same: priced event with a body | `/events/sample-brass-band-concert` | `event-price` is "5–10 GBP". `event-body` exists and contains a paragraph with a link, a heading "What to bring" and a list with two items. `event-when` contains "14 August 2027", "19:00" and "21:00". Reach this page by clicking the row on `/events` to confirm the link. |
| Same: all-day event with missing optional fields | `/events/sample-summer-fair` | `event-when` contains "10 July 2027" and no clock time. `event-venue` contains "Sample Village Green"; there is no `event-address`, no `event-booking` and no `event-body`. `event-price` is "Free". |
| Same: ended event keeps its URL; missing price shows nothing | `/events/sample-winter-quiz-night` | Status 200. `event-ended` reads "This event has ended." There is no `event-price` and no `event-booking`. `event-when` contains "8 February 2025". |
| Same: unknown and unpublished slugs | `/events/sample-unpublished-event`, `/events/no-such-event` | Both answer HTTP 404 and show "Event not found". |
| The event page lists its sources as links with publisher names | `/events/sample-brass-band-concert` | `event-sources` has two `event-source` items. The first is a link to `https://example.org/sample/brass-band` with text "Sample: brass band concert listing" and `source-publisher` "Example Listings". The second links to the long URL and shows "Example Archive". Also on `/events/sample-midnight-lantern-walk`: one source, publisher "Example Listings". |
| Events can be filtered by category and tag | `/events` → `/events?category=music` | On `/events`, `event-filters` shows category links "Community" and "Music" (not "Transport") and tag links "Family", "Free", "Outdoors". Click "Music": the URL is `/events?category=music`, the only row is the brass band concert, "Music" has `aria-current="true"`, and `filter-clear` is shown. Reload: same list. Click `filter-clear`: URL `/events`, three rows. |
| Same: tag, both together, unknown | `/events?tag=outdoors`, `/events?category=community&tag=outdoors`, `/events?category=music&tag=family`, `/events?category=nope` | `tag=outdoors`: lantern walk and brass band, in that order. `category=community&tag=outdoors`: lantern walk only. `category=music&tag=family`: status 200, `events-empty` shows a sentence, no rows. `category=nope`: status 200, `events-empty` shown. |
| Same: term links on the event page | `/events/sample-brass-band-concert` | `event-terms` has links "Music" → `/events?category=music` and "Outdoors" → `/events?tag=outdoors`. Click "Outdoors": the filtered list opens with two rows. |
| Pages work at phone width with no horizontal scrolling | `/events`, `/events?category=music`, `/events/sample-brass-band-concert`, `/events/sample-winter-quiz-night` | Set the viewport to 360 × 740. On each page evaluate `document.documentElement.scrollWidth <= window.innerWidth`: it is true. On the brass band page the long source title and URL wrap inside the page. Check that `getComputedStyle(document.body).overflowX` is not `hidden` (the layout fits; overflow is not masked). `document.documentElement.lang` is `en-GB`. |
