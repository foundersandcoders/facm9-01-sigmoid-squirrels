# Tasks: CP-07 News pages: list and article (issue #10)

> Solution: `docs/designs/issue-10-solution.md`. Criteria numbers (1 to 16) below are that document's.
> Vocabulary: module, interface, seam, adapter, depth (`codebase-design`); region, collection, entry, article, source, category, tag, editor, reader (`specs/content-platform.md`).

## 0. Decisions already made (do not reopen)

| Topic | Decision |
|---|---|
| Article date | `happened_at`; when missing, the entry's published time. Used for display **and** newest-first order. Articles with neither go last. |
| Updated note | Derived from EmDash's own timestamps: shown when last-updated is more than one minute after published; no note when either is missing. No new collection field. |
| Filtering | Query parameters on the news page: `/news?category=<slug>&tag=<slug>`, one value each, combinable. No category or tag pages. |
| GLOSSARY / ADR | No `GLOSSARY.md` exists and this change adds no term (all come from the spec). No ADR: every choice here is display logic, cheap to reverse. |
| `factory.policy.json`, manifests, lockfile | Not changed. No new package (see §2). |

## 1. Confirmed against the installed EmDash (`emdash@0.1.1`, read from its source)

| Question from the solution doc | What the installed version does | Consequence |
|---|---|---|
| Names of slug and timestamps | A collection entry is `{ id, slug, status, data }`. `entry.id` **is the slug** (the database id only when the slug is empty). `data` carries the fields plus `data.id` (database id), `data.slug`, `data.status`, `data.publishedAt`, `data.updatedAt`, `data.createdAt` (the last three are `Date` objects or absent). | The news module reads `data.publishedAt` and `data.updatedAt`; the slug is `data.slug`, else `entry.slug`, else `entry.id`; status is `data.status`, else `entry.status`. |
| One entry by slug; drafts | `getEmDashEntry("news", slug)` → `{ entry, error, isPreview }`. Matches slug **or** database id. For anonymous requests it returns `entry: null` unless status is `published` (or scheduled and due). Drafts are served only in preview or edit mode. | The article page uses it. The module still refuses a non-published entry (same double check as the home page). A request by database id is answered 404 by comparing the view's slug with the URL (one URL per article). |
| Terms of entries | `getTermsForEntries(collection, entryIds, taxonomyName)` → `Map<entryId, TaxonomyTerm[]>`, keyed by the **database id** (`data.id`). `TaxonomyTerm` has `slug`, `label`, `name`. Exported from `emdash`. | Two calls per page (`"category"`, `"tag"`); the maps go to the module unchanged. |
| Filter a query by term | `getEmDashCollection(..., { where: { category: slug } })` exists but applies **only the first** taxonomy filter. | Not used. Filtering is done in the news module, so category and tag combine. |
| Portable Text renderer | `import { PortableText } from "emdash/ui"` (`<PortableText value={…} />`), shipped inside `emdash` (it depends on `astro-portabletext`). | No new package; risk stays as is. |
| Seed and timestamps | A seed entry has `id`, `slug`, `status`, `data`, `taxonomies` only. Published time is "now" at seeding. | No "updated" sample can be seeded. Criterion 8 is checked by the gate and by a person (steps in T6). |
| Does an editor's publish move the published time? | No: publishing keeps the first `published_at` and sets `updated_at` to now. | The rule "updated more than one minute after published" works for an edit republished in the admin. Note: saving or discarding a draft revision of a published article also moves `updated_at`, so the note can appear before the new text is published. Accepted (decision above); say so in the PR description. |

Implementer: confirm two things by running the site once, and follow reality if they differ (say so in the PR description): (a) the seed stores a Portable Text array in `body` as written in T4; (b) `entry.data.id` is present on entries returned by `getEmDashCollection`.

## 2. Shape of the change

```
apps/site/src/lib/cms-entry.ts        new   internal helpers shared by home listing and news (no test of its own)
apps/site/src/lib/home-listing.ts     edit  import the helpers instead of defining them; behaviour unchanged
apps/site/src/lib/news.ts             new   MODULE news
apps/site/src/lib/news.test.ts        new   tests (test-writing phase)
apps/site/src/lib/seed.test.ts        edit  tests (test-writing phase): new describe block
apps/site/src/pages/news/index.astro  new   news page
apps/site/src/pages/news/[slug].astro new   article page
apps/site/src/layouts/Base.astro      edit  nav link, wrap styles, optional <title>
apps/site/seed/seed.json              edit  bodies, one draft article
claude.md                             edit  one line (seed note), only if it fits naturally
```

One new deep module, **news**, holds every decision of the two pages: which entries are listed, order, date choice and formatting, the filter, the filter options and their links, the empty message, source safety, the updated note. Its dependencies are in-process (DEEPENING.md category 1): it takes what EmDash returned plus the region and returns view data. It does not call EmDash, read the clock or touch the network. EmDash and Astro are used directly by the pages, with no adapter of ours: there is one adapter for each (the real one), so a seam in front of them would be hypothetical.

### Seams the tests go at

| Seam | Interface crossed | Test kind |
|---|---|---|
| S1 running site over HTTP | `GET /news`, `GET /news?…`, `GET /news/<slug>` | browser check (§6) |
| S2 news module | `readNewsFilter`, `buildNewsListing`, `buildArticleView`, `newsEntryIds` | vitest, pure (`news.test.ts`) |
| S3 seed file | the committed `apps/site/seed/seed.json` | vitest reads the file (`seed.test.ts`) |
| (existing) home listing | `buildHomeListing` | existing tests, **unchanged**, must still pass |

`cms-entry.ts` is behind an internal seam: it is exercised through S2 and the home-listing tests and gets no test file (testing it directly would test past the interface).

## 3. Alternatives compared

**A. Where the news logic lives.**
1. *A new news module beside home listing* (chosen). One interface for both news pages; CP-08 can rebuild the home page without touching it.
2. *Grow `buildHomeListing`*. Rejected: the home page's interface would carry filters and article views it never uses, and CP-06 edits the same file in parallel.
3. *Separate list, article and filter modules*. Rejected: three shallow modules sharing the same date, term and "is published" rules; the deletion test fails for each.

**B. Sharing the small helpers** (trimmed text, parsing an instant, the "is published" rule, the region date formatter).
1. *Move them to `cms-entry.ts`, imported by both modules* (chosen). `home-listing.ts` keeps exporting the `CmsEntry` type (its locked test imports it from there) by re-exporting it.
2. *Export them from `home-listing.ts`*. Rejected: the news module would depend on the home page's module.
3. *Copy them*. Rejected by the solution doc.
CP-06 may make the same move under another file name; whoever merges second keeps one file. Keep the edit to `home-listing.ts` to the import lines and the removed helper bodies.

**C. How terms reach the module.**
1. *Pass EmDash's two maps (database id → terms) unchanged; the module joins* (chosen). The page holds no join logic, and the join is tested at S2.
2. *The page attaches terms to each entry first*. Rejected: logic in an `.astro` file, outside the gate.

**D. Filter in EmDash's query or in the module.** In the module (chosen): EmDash's `where` applies one taxonomy only (§1), and the option list needs all published articles anyway. The news page lists everything (no pagination in scope), so one query serves list and options.

**E. Unknown or draft article.** `Astro.response.status = 404` and a "not found" block rendered in the shared layout by the article page itself (chosen), not a redirect and not a site-wide `404.astro` (which would also change every other missing URL; out of scope).

## 4. Tasks

Order: T1 → (tests T2t, T4t by the test-writing phase) → T2 → T3 → T4 → T5 → T6.

### T1. Internal helpers (`apps/site/src/lib/cms-entry.ts`)

```ts
import type { Region } from "./region";

/** An entry as EmDash returns it from a collection or entry query. */
export interface CmsEntry { id: string; slug?: string; status?: string; data: Record<string, unknown> }
export type RegionFormat = Pick<Region, "timeZone" | "locale">;

export function text(value: unknown): string | null;        // trimmed, "" → null
export function instant(value: unknown): Date | null;       // Date or ISO string; invalid → null
export function isListed(entry: CmsEntry): boolean;         // status absent or "published"
export function dateTimeFormat(region: RegionFormat): Intl.DateTimeFormat; // dateStyle "full", timeStyle "short"
```

- Moved from `home-listing.ts` with the same behaviour. `isListed` here reads `entry.data.status` first, then `entry.status` (EmDash puts the status in both; the home-listing fixtures set only `entry.status`, so its tests stay green).
- `home-listing.ts`: import these, delete its private copies, add `export type { CmsEntry } from "./cms-entry";`. Nothing else changes. `home-listing.test.ts` is not edited and must pass.

### T2. Module: news (`apps/site/src/lib/news.ts`) (criteria 1, 2, 3, 6 to 13)

Interface:

```ts
import type { CmsEntry, RegionFormat } from "./cms-entry";

export interface NewsFilter { category: string | null; tag: string | null }

/** A term as EmDash returns it; only these two keys are read. */
export interface Term { slug: string; label: string }
/** Terms per entry, keyed by the entry's database id (`entry.data.id`), as `getTermsForEntries` returns them. */
export interface NewsTerms {
  categories: ReadonlyMap<string, readonly Term[]>;
  tags: ReadonlyMap<string, readonly Term[]>;
}

export interface TermLink { slug: string; label: string; href: string; active: boolean }

export interface NewsListItem {
  slug: string;
  href: string;              // "/news/<slug>"
  title: string;
  summary: string | null;
  date: string | null;       // ISO 8601 UTC instant, for <time datetime>
  dateText: string | null;   // region time zone and locale
}

export interface NewsListing {
  items: NewsListItem[];
  categories: TermLink[];    // filter options
  tags: TermLink[];
  filter: NewsFilter;        // as applied
  filtered: boolean;         // a category or a tag is set
  clearHref: string;         // "/news"
  empty: "none" | "no-match" | null;
}

export interface SourceLink { text: string; href: string | null; publisher: string | null }

export interface ArticleView {
  slug: string;
  href: string;
  title: string;
  date: string | null;
  dateText: string | null;
  updated: { at: string; text: string } | null;
  body: unknown;             // Portable Text value, passed to EmDash's renderer untouched; null when not an array or empty
  sources: SourceLink[];
  categories: TermLink[];    // href "/news?category=<slug>", active false
  tags: TermLink[];          // href "/news?tag=<slug>", active false
}

export function readNewsFilter(query: URLSearchParams): NewsFilter;
export function newsEntryIds(entries: readonly CmsEntry[]): string[];
export function buildNewsListing(
  input: { entries: readonly CmsEntry[]; terms: NewsTerms },
  region: RegionFormat,
  filter?: NewsFilter,
): NewsListing;
export function buildArticleView(entry: CmsEntry | null | undefined, terms: NewsTerms, region: RegionFormat): ArticleView | null;
```

Behaviour hidden behind it:

- **Slug**: `data.slug`, else `entry.slug`, else `entry.id` (trimmed). `href` is `/news/` + `encodeURIComponent(slug)`.
- **Listed**: `isListed(entry)` and a usable `title`. Others are dropped; nothing throws on entry content.
- **Date**: `instant(data.happened_at) ?? instant(data.publishedAt)`. Text from `dateTimeFormat(region)`.
- **Order**: by date, latest first; entries without a date last; ties keep input order.
- **Terms of an entry**: looked up in both maps by `String(entry.data.id)`; a missing id or missing key means no terms.
- **Filter**: an entry matches when it has a category with slug `filter.category` (if set) and a tag with slug `filter.tag` (if set). Exact slug match on the term itself; no children.
- **`readNewsFilter`**: for each of `category` and `tag`, the first value of the parameter, trimmed; missing or blank → `null`. Other parameters are ignored.
- **Options** (`categories`, `tags`): every term used by at least one **listed** entry (before filtering, so the options stay the same while filtering), one per slug, sorted by label (`localeCompare` with the region locale), then slug. `active` is true for the slug in the filter. An option's `href` sets its own dimension and keeps the other dimension's active value: with `?category=transport` active, tag "family" links to `/news?category=transport&tag=family`. Parameter order is always `category` then `tag`; values are URL-encoded (build with `URLSearchParams`).
- **Empty**: `"none"` when there is no listed entry at all; `"no-match"` when there are listed entries but none match the filter; otherwise `null`. An unknown slug in the filter is simply `"no-match"`.
- **`newsEntryIds`**: the database ids (`data.id` as non-empty strings) of the given entries, for the page's two term queries.
- **`buildArticleView`**: `null` for a `null`/`undefined` entry, an entry that is not listed, or one without a title. Otherwise the view. `body` is `data.body` when it is a non-empty array, else `null`.
- **Updated note**: `published = instant(data.publishedAt)`, `updated = instant(data.updatedAt)`. When both exist and `updated − published > 60 000 ms`: `{ at: updated.toISOString(), text: dateTimeFormat(region).format(updated) }`. Otherwise `null`. Exactly 60 000 ms is no note.
- **Sources**: `data.sources` must be an array, else `[]`. Each item must be a plain object, else skipped. `url = text(item.url)`, `title = text(item.title)`, `publisher = text(item.publisher)`. Skip an item with neither URL nor title. `href` is the URL only when `new URL(url)` parses and its protocol is `http:` or `https:`; otherwise `null`. `text` is the title, else the URL. So a `javascript:` source with a title shows the title as plain text; without a title it shows the URL as plain text.

**Tests (T2t), `apps/site/src/lib/news.test.ts`, seam S2.** Start the file with `// @vitest-environment node`. Fixtures: entries in EmDash's shape (`{ id: slug, slug, status, data: { id: "db-…", slug, status, title, …, publishedAt: Date, updatedAt: Date } }`), term maps keyed by `data.id`, regions `{ timeZone: "Europe/London", locale: "en-GB" }` and `{ timeZone: "America/New_York", locale: "en-US" }`. Assert on substrings of formatted text (day number, month name, `HH:MM`), never the whole string.

`readNewsFilter`
1. `""` → `{ category: null, tag: null }`.
2. `category=transport&tag=family` → both read.
3. `category=&tag=%20` → both `null`.
4. `category=a&category=b` → `"a"`. Unknown parameters ignored.

`buildNewsListing`: what is listed
5. Published entries and entries without a status are listed with `slug`, `href` (`/news/<slug>`), `title`, `summary`; `status: "draft"` (on `entry.status`, and separately on `data.status`) is absent.
6. Entry without a title is dropped; a whitespace summary is `null`; broken input does not throw.
7. Slug comes from `data.slug`; without it, from `entry.id`. A slug needing encoding is encoded in `href`.

Order and dates
8. Latest first whatever the input order; an entry with no `happened_at` and no `publishedAt` is last with `date: null`, `dateText: null`.
9. Without `happened_at`, the date is `publishedAt` (given as a `Date`); it sorts by that value among the others.
10. `happened_at: "2027-06-25T23:30:00Z"`, London → `date` is `2027-06-25T23:30:00.000Z`; `dateText` contains `26`, `June`, `00:30`; not `25`.
11. Same instant, New York → contains `25` and `7:30`.

Filter
12. `{ category: "transport" }` → only entries with that category, still latest first.
13. `{ tag: "free" }` → only entries with that tag.
14. Both set → only entries matching both; an entry matching one is absent.
15. Unknown slug → `items: []`, `empty: "no-match"`, `filtered: true`, `clearHref: "/news"`.
16. No entries (or only drafts) → `empty: "none"`. With entries and no filter → `empty: null`, `filtered: false`.
17. An entry whose `data.id` is not in the maps has no terms: listed without a filter, absent with one.

Options
18. Options list each term used by a listed entry once, sorted by label; a term used only by a draft is absent.
19. With `{ category: "transport" }`: the transport option is `active`, others not; options are the same set as with no filter.
20. Hrefs: no filter → `/news?category=transport`, `/news?tag=family`. With category active → tag option is `/news?category=transport&tag=family`, and the other category option keeps no stale category (`/news?category=community`). With tag active → category option is `/news?category=transport&tag=free`.

`newsEntryIds`
21. Returns `data.id` of each entry in order; entries without a string id are skipped.

`buildArticleView`
22. Published entry → `slug`, `href`, `title`, `date`, `dateText` (zone test as in 10), `body` is the same array as `data.body`.
23. `null`, `undefined`, a draft, and an entry without a title → `null`.
24. `body` missing, `"text"` or `[]` → `null`.
25. Categories and tags come from the maps, with hrefs `/news?category=<slug>` and `/news?tag=<slug>` and `active: false`; none → empty arrays.
26. Sources: a complete source → `{ text: title, href: url, publisher }`. No title → `text` is the URL, `href` the URL. `javascript:alert(1)` with a title → `href: null`, `text` the title. `ftp://…` → `href: null`. A relative or unparsable URL → `href: null`.
27. Sources: `undefined`, a string, an object, `[null, "x", 3, {}]` → `[]`; an item with only a publisher is dropped; valid items around broken ones are kept in order.
28. Updated note: `publishedAt` 10:00:00, `updatedAt` 12:30:00 the same day → `updated.at` is the ISO instant and `updated.text` contains the local `HH:MM` in the region's zone (use an instant where London differs from UTC, e.g. June).
29. Updated note absent: `updatedAt` 30 s after `publishedAt`; exactly 60 s after; before `publishedAt`; `publishedAt` missing; `updatedAt` missing.
30. Timestamps given as ISO strings behave as `Date` objects.

### T3. Pages and layout (criteria 1, 3, 4, 5, 12, 13, 14, 15)

The `.astro` files only query EmDash, call the module and place values: no conditions beyond "show when present", no formatting.

`apps/site/src/layouts/Base.astro`
- Props stay `{ title?: string }`. `<title>` is `title` followed by ` | ` and the region name when a title is given, else the region name (home page unchanged).
- Header: keep `<a href="/" data-testid="region-name">`; add `<nav>` with `<a href="/news" data-testid="nav-news">News</a>`. CP-06 adds "Events" in the same `<nav>`; order is Events, News. Scope the big bold header style to the region-name link so nav links are normal size. Header content wraps (`display: flex; flex-wrap: wrap; gap`).
- Styles added (small, global): `main { overflow-wrap: anywhere; }`, `img, video, iframe { max-width: 100%; height: auto; }`, `pre { overflow-x: auto; }`, `.filters` as a wrapping flex row. No fixed widths.

`apps/site/src/pages/news/index.astro` (`export const prerender = false`; `Cache-Control: no-store`)
- Frontmatter: `loadRegion()`; `getEmDashCollection("news", { status: "published" })`; `ids = newsEntryIds(entries)`; `getTermsForEntries("news", ids, "category")` and `(…, "tag")` in parallel; `buildNewsListing({ entries, terms }, region, readNewsFilter(Astro.url.searchParams))`.
- Markup, in `<Base title="News">`:
  - `<h1>News</h1>`.
  - `<nav data-testid="news-filters" aria-label="Filter news">`: when `filtered`, `<a href={clearHref} data-testid="filter-clear">All news</a>`; categories as `<a data-testid="filter-category" href aria-current={active ? "true" : undefined}>label</a>`; tags the same with `data-testid="filter-tag"`. Each group only when it has options.
  - `empty === "none"` → `<p data-testid="news-empty">No news yet.</p>`; `"no-match"` → `<p data-testid="news-empty">No news for this filter.</p>` (the clear link is already above).
  - `<ul data-testid="news-list">` with `<li data-testid="news-item">`: `<h2><a href={href}>{title}</a></h2>`, summary `<p>` when present, `<time datetime={date}>{dateText}</time>` when present.

`apps/site/src/pages/news/[slug].astro` (`prerender = false`; `no-store`)
- Frontmatter: `const { entry } = await getEmDashEntry("news", Astro.params.slug ?? "")`; when there is an entry, the two `getTermsForEntries` calls with `newsEntryIds([entry])`; `view = buildArticleView(entry, terms, region)`; `found = view !== null && view.slug === Astro.params.slug`; when not found, `Astro.response.status = 404`.
- Not found: `<Base title="Article not found">` with `<h1>Article not found</h1>` and `<a href="/news">All news</a>` in `<div data-testid="article-not-found">`. No entry content is rendered.
- Found: `<Base title={view.title}>`, `<article data-testid="article">`:
  - `<h1>{title}</h1>`
  - `<time data-testid="article-date" datetime={date}>{dateText}</time>` when present
  - `<p data-testid="article-updated">Updated <time datetime={updated.at}>{updated.text}</time></p>` when `updated`
  - `<div data-testid="article-body"><PortableText value={view.body} /></div>` when `body` (from `emdash/ui`; no `set:html` anywhere)
  - `<ul data-testid="article-terms">` with category and tag links, when any
  - `<section data-testid="article-sources">` with `<h2>Sources</h2>` and one `<li>` per source: `<a href={href} rel="noopener noreferrer">{text}</a>` when `href`, else `<span>{text}</span>`; then the publisher when present. The whole section only when `sources.length > 0`.
- If the root `tsc` cannot type an import these pages need, fix it in the page or module; do not add excludes.

### T4. Seed (`apps/site/seed/seed.json`) (criteria 4, 5, 9, 10)

- Both published news entries get a `body`: two or three invented paragraphs, the first starting "Sample:". Portable Text shape per paragraph: `{ "_type": "block", "_key": "<unique>", "style": "normal", "markDefs": [], "children": [{ "_type": "span", "_key": "<unique>", "text": "…", "marks": [] }] }`.
- Add one draft article: `id: "sample-news-draft"`, `slug: "sample-unpublished-article"`, `status: "draft"`, title "Sample: unpublished article (must not appear)", a summary, `happened_at`, `taxonomies: { "category": ["community"] }`. It makes criterion 5 checkable by URL.
- Keep the existing slugs, dates, sources, categories and tags of the two published articles unchanged. No collection, field or taxonomy change.

**Tests (T4t), `apps/site/src/lib/seed.test.ts`, seam S3.** Add one `describe("seed: news pages")`; extend the local `SeedEntry` type with `slug?: string`. Existing tests stay as they are.
1. Every published news entry has a non-empty `slug`, a `body` that is a non-empty array whose items have `_type: "block"` and at least one child with non-empty `text`, at least one category and at least one tag.
2. Published news slugs are unique.
3. The published article in category `transport` is not in tag `free`, and the published article with tag `free` is not in category `transport` (so criteria 9 and 10 each show exactly one of the two). At least two distinct `happened_at` values exist among published news.
4. There is a news entry with `status: "draft"` and a non-empty slug.

### T5. Check by hand (implementer)

Delete `apps/site/data/` if present, then the factory's start gives a fresh seed. With the URL the factory provides, walk the browser plan in §6. Confirm the two points in §1 (body stored as written; `data.id` present).

### T6. PR notes (the implementer's summary must carry these)

- Criterion 8 (updated note) in the running site needs a **person**: sign in to the admin, open a sample article, change it, publish, wait over a minute between the first publication and the change (the seed's publication time is the time of seeding), reload `/news/<slug>`: "Updated" with the time appears. Saving a draft change to a published article can also show the note before the change is published (EmDash moves the last-updated time); accepted.
- An existing local database keeps the old samples (no bodies): delete `apps/site/data/` to reseed.
- `/news/<database id>` answers 404; only the slug URL is served.
- An entry with status `scheduled` whose time has passed is returned by EmDash as published but is not listed (same rule as the home page since CP-01). Left as is.
- Size: the change is likely over the policy's 400 changed lines once tests and seed bodies are counted, and it edits a locked test file; it goes to a person either way.
- `claude.md`: no change needed unless the seed note is added.

## 5. Criteria → where each is checked

| # | Criterion | Check |
|---|---|---|
| 1 | News page lists published articles | S2 5, 6; browser |
| 2 | Newest first | S2 8, 9; browser |
| 3 | Titles link to articles | S2 5, 7; browser |
| 4 | Stable article URL | S2 22; S3 1, 2; browser |
| 5 | Unknown or unpublished → 404 | S2 23; S3 4; browser |
| 6 | Region time zone | S2 10, 11, 22; browser |
| 7 | Sources as links | S2 26, 27; browser |
| 8 | Updated note | S2 28 to 30; person (T6) |
| 9, 10, 11 | Filters | S2 12 to 15, 17; S3 3; browser (9, 10) |
| 12 | Filter controls | S2 18 to 20, 25; browser |
| 13 | Empty results | S2 15, 16; browser (no-match only; the seed is never empty) |
| 14 | Phone width | browser |
| 15 | Header link | browser |
| 16 | Nothing broken | existing home-listing, region, seed and site-env tests; browser |

## 6. Browser plan

The site runs at the factory's browser URL, on a fresh database with the seed and the demo region (Riverbend, `Europe/London`, `en-GB`). Ticket criteria are named first; the numbers are the solution doc's.

| Criterion | Path | Steps |
|---|---|---|
| News page lists published articles, newest first, with title, summary and date (1, 2, 3, 15) | `/news` | Open `/`, click `[data-testid="nav-news"]`; the URL is `/news`, status 200. `[data-testid="news-item"]` count is 2. First item title "Sample: new bus route announced", second "Sample: library reopens after repairs". Each item shows a summary and a `<time>`; the first `<time datetime>` is `2027-05-20T08:00:00.000Z` with text containing "20 May 2027" and "09:00". No item contains "must not appear". The first title links to `/news/sample-new-bus-route`. |
| Each article has a stable URL showing title, date in the region's time zone, body and sources as links (4, 6, 7) | `/news/sample-new-bus-route` | Open the path directly: status 200. `h1` is "Sample: new bus route announced". `[data-testid="article-date"]` has `datetime="2027-05-20T08:00:00.000Z"` and text containing "20 May 2027" and "09:00" (London summer time, not "08:00"). `[data-testid="article-body"]` has at least one paragraph starting "Sample:". `[data-testid="article-sources"]` has a link with text "Sample: bus route press release" and `href="https://example.org/sample/bus-route"`, with "Example Transport" beside it. Reload: same content. |
| Unknown or unpublished article is 404 (5) | `/news/no-such-article`, `/news/sample-unpublished-article` | Open each: status 404; `[data-testid="article-not-found"]` is shown with a link to `/news`; the page does not contain "must not appear". |
| An article changed after publication shows an 'Updated' note (8) | `/news/sample-new-bus-route` | On the fresh seed `[data-testid="article-updated"]` is **absent** (not changed after publication). The present state needs an edit in the admin by a person (T6); it is covered by the gate. |
| Articles can be filtered by category and tag (9, 10, 12, 13) | `/news` → `/news?category=transport`, `/news?tag=free`, `/news?category=music` | On `/news`, click the `[data-testid="filter-category"]` link "Transport": URL is `/news?category=transport`; one item, the bus route article; the Transport link has `aria-current="true"`; `[data-testid="filter-clear"]` is shown. Click it: URL is `/news`, two items. Open `/news?tag=free`: one item, the library article. Open `/news?category=music`: status 200, no items, `[data-testid="news-empty"]` says there is no news for this filter, and the clear link is shown. Open `/news/sample-library-reopens` and click the "Free" link in `[data-testid="article-terms"]`: URL is `/news?tag=free`. |
| Pages work at phone width with no horizontal scrolling (14) | `/news`, `/news?category=transport`, `/news/sample-new-bus-route`, `/news/no-such-article` | Set the viewport to 360 × 740. On each path check `document.documentElement.scrollWidth <= document.documentElement.clientWidth`. |
| Nothing broken (16) | `/` | Open `/`: status 200; `[data-testid="region-name"]` is "Riverbend"; `[data-testid="event-item"]` and `[data-testid="news-item"]` are present as before. |
