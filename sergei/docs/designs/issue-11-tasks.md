# Tasks: CP-08 Home page: what's on and what's new (issue #11)

> Solution: `docs/designs/issue-11-solution.md`. Criteria numbers (1 to 15) below are that document's.
> Vocabulary: module, interface, seam, adapter, depth (`codebase-design`); upcoming event, ended event (`GLOSSARY.md`); region, region configuration, collection, entry, reader, editor (`specs/content-platform.md`).

## 0. Decisions already made (do not reopen)

| Topic | Decision |
|---|---|
| Where the counts live | In the region configuration, as the optional `home.eventCount` and `home.newsCount`. Each is an integer from 1 to 50, default 5. Not environment variables, not the EmDash admin. Confirmed by the decider. |
| Demo configuration | `apps/site/config/region.json` is not changed; it relies on the defaults. |
| "Past events" | Means **ended events** (`GLOSSARY.md`). An event in progress is an upcoming event and is listed. |
| GLOSSARY / ADR | No change to `GLOSSARY.md`: the change introduces no domain term ("home event count" is a configuration key, not language of the domain). No ADR: every choice is cheap to reverse. |
| Manifests, lockfile, seed, `factory.policy.json`, shared layout | Not changed. No new package. |

## 1. Facts checked in the code

| Fact | Consequence |
|---|---|
| `zod` is 4.6.7. In zod 4, `.default(value)` on an object returns `value` as is when the key is missing; it does **not** parse `value` through the inner schema. | `home` needs a complete default (`{ eventCount: 5, newsCount: 5 }`), and each key needs its own `.default(5)` for the case where `home` is given with one key. Do not write `.default({})`. |
| `parseRegion` already builds `fields` from the first path segment and the message from the full path. | A wrong `home.eventCount` gives `fields` containing `"home"` and a message containing `"home.eventCount"` with no change to `parseRegion`. |
| `buildEventsPage` (events module) with an empty query and empty term maps returns `rows` = upcoming events only, soonest first, ties in input order, and `emptyText` = `"No upcoming events."` when there are none. | The home listing gets events from it. |
| `buildNewsListing` (news module) with empty term maps and no filter returns `items` = published articles, newest first, undated last, date = `happened_at` else published time. | The home listing gets news from it. |
| The current `home-listing.ts` has its own copies of these rules, and they differ (no ended-event rule; `all_day` only as `true`, not `1`; no published-time fallback). | The copies are deleted. |
| Five existing assertions in `region.test.ts` compare the parsed region with the input by `toEqual` (`parseRegion(valid)`, the bounding-box case, and three `loadRegion` cases). | Once the validated region carries `home` with defaults they fail. See §3 C: they are updated, not kept. |
| `Base.astro` uses the region name as `<title>` when no title is passed, and already wraps long words. | The home page passes no title and needs no layout change. |
| `apps/site/scripts/start.ts` calls `loadRegion()` at start-up. | A wrong count stops the start with the region-configuration error (user story 12) with no extra code. |

## 2. Shape of the change

```
apps/site/src/lib/region.ts             edit  MODULE region: `home` counts, validated, defaults applied
apps/site/src/lib/region.test.ts        edit  tests (test-writing phase)
apps/site/src/lib/home-listing.ts       edit  MODULE home listing: rewritten on top of the events and news modules
apps/site/src/lib/home-listing.test.ts  edit  tests (test-writing phase): replaced
apps/site/src/pages/index.astro         edit  home page
docs/designs/issue-11-tasks.md          new   this file
```

Not changed: `events.ts`, `news.ts`, `cms-entry.ts`, `entry-values.ts`, their tests, the other pages, `Base.astro`, the seed, `config/region.json`.

The **home listing** module keeps one function as its whole interface. Its dependencies are in-process (DEEPENING.md category 1): the events module and the news module, both pure. It does not call EmDash, read the clock or touch the network; the page passes `new Date()`. EmDash and Astro are used directly by the page with no adapter of ours: each has one adapter (the real one), so a seam in front of them would be hypothetical.

### Seams the tests go at

| Seam | Interface crossed | Test kind |
|---|---|---|
| S1 running site over HTTP | `GET /`, then the links on it | browser check (§6) |
| S2 home listing module | `buildHomeListing` | vitest, pure (`home-listing.test.ts`) |
| S3 region module | `parseRegion`, `loadRegion` | vitest (`region.test.ts`) |
| (existing) events module, news module | `buildEventsPage`, `buildNewsListing`, … | existing tests, **unchanged**, must still pass |

The events and news modules sit behind an internal seam of the home listing. The home-listing tests assert what the reader gets (which items, order, count, links, sentence) and never that those builders were called, so the tests survive a change of alternative in §3 A.

## 3. Alternatives compared

**A. How the home listing gets "upcoming", order, dates and URLs.**
1. *Call `buildEventsPage` and `buildNewsListing` with no filter and empty term maps, then take the first N and M* (chosen). No change to the events or news interface; one rule, one place; the home page and the list pages cannot disagree. Cost: the builders also compute filter options, which are empty here (no terms passed).
2. *Export the internal readers (`readEvent`, `hasEnded`, `Formats`, `parse`) and assemble in home listing*. Rejected: widens two interfaces with their internals, and ordering would be written a second time.
3. *Keep the home listing's own copies and fix them*. Rejected by the solution doc.

**B. How the counts reach the home listing.**
1. *As part of the region: `region: Pick<Region, "timeZone" | "locale" | "home">`* (chosen). The page passes the loaded region whole and cannot wire the counts wrongly; a test can pass `parseRegion(...)` straight in, which proves the defaults end to end (criterion 4, "N unset").
2. *Two extra parameters `eventCount`, `newsCount`*. Rejected: a wider interface for the same information, and logic (picking the fields) in the `.astro` page.
The home listing trusts the counts: the region module is the only place that validates them.

**C. Defaults: in the validated region, or applied by a helper.**
1. *`parseRegion` returns `home` with both counts always set* (chosen; the solution doc's shape). No caller repeats the default. Cost: five existing `toEqual(valid)`-style assertions in `region.test.ts` must expect the defaulted `home`. The solution doc's sentence that the region tests stay "unchanged, apart from additions" cannot hold together with its own `Region` shape; the shape wins, because it is the decision and the sentence is a forecast.
2. *Leave `Region.home` optional and add `homeCounts(region)`*. Rejected: a second function every caller must remember, only to save five test edits.

**D. Where the empty sentences live.** In the home listing's output (`emptyText`, chosen), so the state and its sentence are tested at S2 and the page has no condition beyond "show when present". The events sentence is taken from the events module's own `emptyText`. The news sentence `"No news yet."` is a constant in the home listing (the news module exposes a state, not a sentence, and is not changed here).

**E. Unknown keys under `home`** (for example `eventsCount`). Ignored, as unknown keys are everywhere else in the region configuration. Refusing them is not asked for.

## 4. Tasks

Order: (tests T1t, T2t by the test-writing phase) → T1 → T2 → T3 → T4.

### T1. Module: region (`apps/site/src/lib/region.ts`) (criteria 4, 5, 6)

Interface change:

```ts
export interface Region {
  slug: string;
  name: string;
  timeZone: string;
  locale: string;
  country: string;
  boundingBox?: { west: number; south: number; east: number; north: number };
  /** How many items the home page lists. Always set: each defaults to 5. */
  home: { eventCount: number; newsCount: number };
}
```

- Schema: a count is `z.number().int().min(1).max(50)` with a message such as "must be a whole number from 1 to 50". `home` is an object of two counts, each `.default(5)`, and the object itself defaults to `{ eventCount: 5, newsCount: 5 }` (see §1 on zod 4). No coercion: `"3"` is refused.
- Export the default once (`const DEFAULT_HOME_COUNT = 5`, not exported unless needed); do not repeat `5` elsewhere in the site.
- `parseRegion`, `RegionConfigError` and `loadRegion` bodies do not change. If `z.ZodType<Region>` no longer accepts the schema, fix the annotation, not the `Region` type.
- `home: null`, `home: 3`, `home: "x"` are refused with `home` in `fields`.

**Tests (T1t), `apps/site/src/lib/region.test.ts`, seam S3.**

Update (consequence of §3 C): the five assertions that expect the parsed region to equal the input now expect `{ ...input, home: { eventCount: 5, newsCount: 5 } }`: "returns the values of a complete configuration", "keeps an optional bounding box when given", and the three `loadRegion` cases that use `toEqual(valid)` / `toEqual(other)`. Nothing else in the existing tests changes.

Add `describe("parseRegion: home counts")`:
1. No `home` → `home` is `{ eventCount: 5, newsCount: 5 }`.
2. `home: {}` → 5 and 5.
3. `home: { eventCount: 3 }` → `{ eventCount: 3, newsCount: 5 }`; `home: { newsCount: 2 }` → `{ eventCount: 5, newsCount: 2 }`.
4. `home: { eventCount: 1, newsCount: 50 }` is kept as given (both bounds are valid).
5. `it.each` over `0`, `-1`, `2.5`, `"3"`, `51`, `null` for `eventCount`: a `RegionConfigError` whose `fields` contains `"home"` and whose message contains `"home.eventCount"`.
6. The same values for `newsCount`: `fields` contains `"home"`, message contains `"home.newsCount"`.
7. Both counts wrong at once: the message names both keys; `fields` contains `"home"` once.
8. `home` that is not an object (`3`, `"x"`, `null`) → `fields` contains `"home"`.
9. A wrong count together with a wrong `country` → `fields` contains both `"home"` and `"country"`.

Add to `describe("loadRegion")`:
10. The committed `config/region.json` loads with `home` equal to `{ eventCount: 5, newsCount: 5 }`.
11. A file with `home: { eventCount: 0 }` → `RegionConfigError`, `fields` contains `"home"`, message contains the file path and `"home.eventCount"`.
12. A file with `home: { eventCount: 3, newsCount: 4 }` → those values.

### T2. Module: home listing (`apps/site/src/lib/home-listing.ts`) (criteria 2 to 5, 7, 9 to 12)

Interface:

```ts
import type { CmsEntry } from "./entry-values";
import type { EventRow } from "./events";
import type { NewsListItem } from "./news";
import type { Region } from "./region";

export type { CmsEntry } from "./entry-values";

/** One section of the home page. `emptyText` is a sentence exactly when `items` is empty, else null. */
export interface HomeSection<Item> {
  items: Item[];
  emptyText: string | null;
}

export interface HomeListing {
  events: HomeSection<EventRow>;     // upcoming only, soonest first, at most region.home.eventCount
  news: HomeSection<NewsListItem>;   // newest first, undated last, at most region.home.newsCount
}

/** Turns the published events and news EmDash returns into what the home page shows. */
export function buildHomeListing(input: {
  events: readonly CmsEntry[];
  news: readonly CmsEntry[];
  region: Pick<Region, "timeZone" | "locale" | "home">;
  now: Date;
}): HomeListing;
```

`EventRow` carries `slug`, `href` (`/events/<slug>`), `title`, `summary`, `venueName`, `allDay`, `startsAt`, `startsAtText`. `NewsListItem` carries `slug`, `href` (`/news/<slug>`), `title`, `summary`, `date`, `dateText`. The old `EventItem`, `NewsItem` (`id`, `happenedAt`, `happenedAtText`) and the two-argument call go.

Behaviour hidden behind it:

- **Events**: `buildEventsPage({ entries: input.events, terms: { category: new Map(), tag: new Map() }, region, query: new URLSearchParams(), now })`; `items` = the first `region.home.eventCount` of `rows`.
- **News**: `buildNewsListing({ entries: input.news, terms: { categories: new Map(), tags: new Map() } }, region)`; `items` = the first `region.home.newsCount` of `items`.
- **Counting happens last**: drafts, entries without a title or a usable start, and ended events are gone before the cut, so they never take a place.
- **Empty**: events `emptyText` is `"No upcoming events."` when no event is upcoming; news `emptyText` is `"No news yet."` when no article is listed. Each section is decided alone.
- Nothing throws on entry content. No copy of "is upcoming", the start format, the news date rule, the URLs or the orderings stays in this file; the file no longer imports from `cms-entry.ts` except for types if needed.

**Tests (T2t), `apps/site/src/lib/home-listing.test.ts`, seam S2.** The file is replaced; the old tests describe the skeleton (two-argument call, `id`, "does not filter out past events"). Start with `// @vitest-environment node`. Fixtures: entries in EmDash's shape with slug and database id different (`{ id: slug, data: { id: "db-<slug>", slug, status: "published", title, … } }`, as in `events.test.ts`); regions `london` (`Europe/London`, `en-GB`), `newYork` (`America/New_York`, `en-US`) and `auckland` (`Pacific/Auckland`, `en-NZ`), each with `home: { eventCount: 5, newsCount: 5 }` unless the test sets counts; a fixed `now` (default `2027-01-01T00:00:00Z`). Assert on substrings of formatted text (day number, month name, `HH:MM`), never the whole string.

Events: which are listed
1. Only upcoming events are listed, soonest first whatever the input order; ties keep input order.
2. An event whose `ends_at` is before `now` is absent; the same event one minute before its end is listed (in progress).
3. An event with no `ends_at` is listed during its local day and absent on the next local day; use a case where the UTC day and the local day differ (for example Auckland, or a London event at `23:30Z` in June).
4. An all-day event is listed on its last local day and absent the day after.
5. A draft (status on `entry.status`, and separately on `data.status`) is absent; an entry with no title, no start or an unparsable start is absent and nothing throws.

Events: fields and links
6. An item has `slug`, `title`, `summary`, `venueName`, `allDay`, `startsAt` (the ISO UTC instant) and `href` equal to `/events/<slug>`; a blank summary or venue is `null`.
7. A slug that needs encoding (for example `"café night"`) is URL-encoded in `href`.
8. `starts_at: "2027-06-25T23:30:00Z"` in London → `startsAtText` contains `26`, `June`, `00:30` and not `23:30`; in New York it contains `25` and `7:30`.
9. An all-day event's `startsAtText` has the date and no `:`; `all_day: 1` counts as all-day.

Events: the count
10. 7 upcoming events and `eventCount: 3` → exactly the 3 soonest, in order.
11. 7 upcoming events and the default region (`parseRegion` of a configuration without `home`) → exactly the 5 soonest.
12. 2 upcoming events and `eventCount: 5` → both.
13. 3 ended events and 2 drafts that start before 4 upcoming events, `eventCount: 3` → the 3 soonest upcoming events; no ended event or draft takes a place.

News
14. Published articles are listed newest first whatever the input order; an article with neither `happened_at` nor `publishedAt` is last with `date: null` and `dateText: null`.
15. Without `happened_at` the date is `publishedAt` (given as a `Date`), and the article sorts by it.
16. An item has `slug`, `title`, `summary`, `date`, `dateText` and `href` equal to `/news/<slug>`; a slug that needs encoding is encoded; a blank summary is `null`.
17. `happened_at: "2027-06-25T23:30:00Z"` in London → `dateText` contains `26`, `June`, `00:30`.
18. A draft article and an article without a title are absent; nothing throws.
19. 7 articles and `newsCount: 2` → exactly the 2 newest; with the default region → the 5 newest; 1 article and `newsCount: 5` → that one.
20. 2 drafts dated after 3 published articles, `newsCount: 2` → the 2 newest published articles.
21. The two counts are independent: `eventCount: 1, newsCount: 3` with 4 of each → 1 event and 3 articles.

Empty states
22. No events at all → `events.items` is `[]` and `events.emptyText` is `"No upcoming events."`.
23. Only ended events and drafts → the same.
24. No articles, or only drafts → `news.items` is `[]` and `news.emptyText` is `"No news yet."`.
25. Events empty while news has items → `events.emptyText` is set and `news.emptyText` is `null`; and the reverse; and both empty together.
26. When a section has items its `emptyText` is `null`.

### T3. Home page (`apps/site/src/pages/index.astro`) (criteria 1, 7, 8, 9, 10, 13, 14)

The page only queries EmDash, calls the module and places values: no condition beyond "show when present", no formatting.

Frontmatter (`export const prerender = false` stays):
- `const region = loadRegion();`
- Both `getEmDashCollection` calls in parallel as now, each with `{ status: "published" }`; take `error` from each result and `throw` it when set (as the events page does), so an EmDash failure is never shown as an empty section.
- `const listing = buildHomeListing({ events, news, region, now: new Date() });`
- `Astro.response.headers.set("Cache-Control", "no-store");` stays. No taxonomy query.

Markup, in `<Base>` (no `title` prop, so `<title>` stays the region name):

```
<h1 data-testid="home-title">{region.name}</h1>

<section data-testid="home-events">
  <h2>What's on</h2>
  emptyText ? <p data-testid="home-events-empty">{emptyText}</p>
            : <ul> <li data-testid="event-item">
                     <h3><a href={item.href}>{item.title}</a></h3>
                     <time datetime={item.startsAt}>{item.startsAtText}</time>
                     {item.venueName && <p>…</p>}
                     {item.summary && <p>…</p>}
                   </li> … </ul>
  <p><a href="/events" data-testid="home-events-all">All events</a></p>
</section>

<section data-testid="home-news">
  <h2>What's new</h2>
  emptyText ? <p data-testid="home-news-empty">{emptyText}</p>
            : <ul> <li data-testid="news-item">
                     <h3><a href={item.href}>{item.title}</a></h3>
                     {item.date && <time datetime={item.date}>{item.dateText}</time>}
                     {item.summary && <p>…</p>}
                   </li> … </ul>
  <p><a href="/news" data-testid="home-news-all">All news</a></p>
</section>
```

- Exactly one `<h1>` on the page. The `<ul>` is not rendered when the section is empty. The two "all" links are rendered in both states.
- The old `data-testid="events-list"` and `data-testid="news-list"` on the sections go (the events page and the news page use those ids for their own lists).
- No change to `Base.astro`. If the 360 px check fails, fix it with a wrapping style in the page, not a fixed width.

### T4. Check by hand and PR notes (implementer)

- Gate: `pnpm lint`, `pnpm typecheck`, `pnpm test` (or the repository's equivalents) pass; the events, event-lookup, news, seed and site-env tests pass unchanged.
- The PR description says:
  - The counts are set in the region configuration: `"home": { "eventCount": 3, "newsCount": 4 }`, each an integer from 1 to 50, default 5; a wrong value stops the site at start-up with an error naming `home.eventCount` or `home.newsCount`.
  - The count limits (criteria 4, 5), the refusal of wrong counts (6) and the two empty sentences (9, 10) are proved at the gate; the seed has 3 upcoming events and 2 articles, fewer than the default 5, so the browser cannot show a cut or an empty section on a fresh start.
  - Five existing assertions in `region.test.ts` now expect the defaulted `home` (§3 C).
  - The sample upcoming events are dated June to August 2027; after that a fresh start correctly shows "No upcoming events.".
  - Size: the change edits two locked test files, so it goes to a person either way.

## 5. Criteria → where each is checked

| # | Criterion | Check |
|---|---|---|
| 1 | Region name in the single `<h1>` | browser |
| 2 | Next events: upcoming only, soonest first, fields | S2 1, 6, 8, 9; browser |
| 3 | Latest news: newest first, date rule, fields | S2 14 to 17; browser |
| 4 | Event count configurable | S2 10 to 13; S3 1 to 4 |
| 5 | News count configurable | S2 19 to 21; S3 1 to 4 |
| 6 | Invalid counts refused | S3 5 to 9, 11 |
| 7 | Each item links to its page | S2 6, 7, 16; browser |
| 8 | Sections link to the full lists | browser |
| 9 | No upcoming events | S2 22, 23, 25; browser (the ended event is absent; the sentence itself is gate only) |
| 10 | No news | S2 24, 25 |
| 11 | Ended events never appear | S2 2 to 4, 13; browser |
| 12 | Drafts never appear | S2 5, 18, 20; browser |
| 13 | Current on reload, `no-store` | browser |
| 14 | Phone width | browser |
| 15 | Nothing broken | existing events, news, seed, site-env tests; browser |

Ticket criteria: the first ("region name, next events, latest news, configurable counts, each linking to its page") is solution criteria 1 to 8; the second ("says so instead of an empty section") is 9 and 10; the third ("past events never appear") is 11.

## 6. Browser plan

The site runs at the factory's browser URL, on a fresh database with the seed and the demo region (Riverbend, `Europe/London`, `en-GB`, default counts 5 and 5). Expectations for the events hold until the sample events' dates (June to August 2027).

| Criterion | Path | Steps |
|---|---|---|
| Home page shows the region name, the next events and the latest news, each linking to its page (1, 2, 3, 7, 8) | `/` | Open `/`: status 200. There is exactly one `h1` and its text is "Riverbend". In `[data-testid="home-events"]` the heading is "What's on" and `[data-testid="event-item"]` count is 3, in this order: "Sample: midnight lantern walk", "Sample: summer fair", "Sample: brass band concert". The first item's `<time datetime>` is `2027-06-25T23:30:00.000Z` with text containing "26 June 2027" and "00:30"; the second item's `<time>` text contains "10 July 2027" and no ":"; each item shows its venue ("Sample Riverside Steps", "Sample Village Green", "Sample Bandstand") and summary. In `[data-testid="home-news"]` the heading is "What's new" and `[data-testid="news-item"]` count is 2: "Sample: new bus route announced" above "Sample: library reopens after repairs"; the first `<time datetime>` is `2027-05-20T08:00:00.000Z` with text containing "20 May 2027" and "09:00". Click the first event title: URL is `/events/sample-midnight-lantern-walk`, status 200, `h1` is "Sample: midnight lantern walk". Go back, click the first article title: URL is `/news/sample-new-bus-route`, status 200, `h1` is "Sample: new bus route announced". Go back, click `[data-testid="home-events-all"]`: URL is `/events`, status 200. Go back, click `[data-testid="home-news-all"]`: URL is `/news`, status 200. |
| When there are no upcoming events or no news, the page says so instead of an empty section (9, 10) | `/` | The seed always has upcoming events and news, so the sentences cannot be shown on a fresh start; they are proved at the gate. Check the non-empty state is consistent: `[data-testid="home-events-empty"]` and `[data-testid="home-news-empty"]` are absent, and each section contains a `ul` with at least one item (no empty list, no stray "No …" sentence). |
| Past events never appear on the home page (11, 12) | `/` | Open `/`: the page text does not contain "winter quiz night" and does not contain "must not appear" (the draft event and the draft article). No `[data-testid="event-item"]` has a `<time datetime>` earlier than now. Open `/events/sample-winter-quiz-night` directly: status 200 (the ended event still has its page; it is only left off the home page). |
| Current on reload (13) | `/` | Request `/` and read the response headers: `Cache-Control` is `no-store`. Reload: same three events and two articles. |
| Phone width (14) | `/` | Set the viewport to 360 × 740 and open `/`: `document.documentElement.scrollWidth <= document.documentElement.clientWidth`. |
| Nothing broken (15) | `/events`, `/news` | Open `/events`: status 200, `[data-testid="event-row"]` count is 3. Open `/news`: status 200, `[data-testid="news-item"]` count is 2. The header link `[data-testid="region-name"]` on each leads back to `/`. |
