# Solution: CP-07 News pages: list and article (issue #10)

> Source: `specs/content-platform.md#CP-07`, parent issue #3. Builds on CP-01 (`docs/designs/issue-4-solution.md`).
> No `GLOSSARY.md` or `docs/adr/` exists; vocabulary follows `specs/content-platform.md` (region, site, collection, entry, article, source, category, tag, editor, reader).

## Problem Statement

A reader can see news titles and summaries on the skeleton home page, but cannot read an article. There is no news page, no page per article, no way to see where the information came from, no way to tell that an article was revised, and no way to browse news by category or tag. An article has no URL to share.

## Solution

The site gets two reader-facing pages, rendered on the server from EmDash's `news` collection:

- **The news page** (`/news`) lists every published article, newest first, each with its title (a link to the article), summary and date. It can be narrowed by one category, one tag, or both, through the URL (`/news?category=transport&tag=family`). The page offers the categories and tags as links and shows which filter is active, with a way to clear it.
- **The article page** (`/news/<slug>`) shows one published article: title, date in the region's time zone, body, its categories and tags (as links to the filtered news page), and its sources as links. If the article was changed after it was published, an "Updated" note shows when.

The header gets a "News" link so the pages can be reached. Both pages are readable at phone width.

## Acceptance Criteria

Each criterion names how it is checked: **gate** (the factory's lint, typecheck and tests) or **browser** (the factory's browser check against the running site, seeded from a fresh database).

1. **News page lists published articles.** `GET /news` returns HTTP 200 with server-rendered HTML (no client-side JavaScript needed) listing every published `news` entry. Each item shows the title, the summary when present, and the date. Draft entries do not appear. With the seed, both sample articles are listed. *(browser; gate for the listing logic)*
2. **Newest first.** Articles are ordered by their date, latest first; articles without a date come last. With the seed, "new bus route" (May 2027) is above "library reopens" (April 2027). *(gate, browser)*
3. **Titles link to articles.** Each title on the news page is a link to `/news/<slug>`, where `<slug>` is the entry's EmDash slug. *(gate, browser)*
4. **Stable article URL.** `GET /news/<slug>` for a published article returns HTTP 200 and shows the title as the page's main heading, the date, the body and the sources. The URL depends only on the slug: it is the same after a restart and after an editor changes the title in the admin without changing the slug. *(browser)*
5. **Unknown or unpublished article.** `GET /news/<slug>` for a slug that does not exist, or that belongs to a draft, returns HTTP 404 with a page that says the article was not found and links to `/news`. It never shows draft content. *(browser)*
6. **Dates in the region's time zone.** The date on the news page and on the article page is formatted in the region's `timeZone` and `locale`, inside a `<time>` element whose `datetime` is the UTC instant. An article at `2027-06-25T23:30:00Z` in a `Europe/London` region shows 26 June, 00:30. *(gate; browser for the seed articles)*
7. **Sources as links.** The article page lists every source of the article: the source's title as a link to its URL, with the publisher name beside it. A source without a title shows its URL as the link text. A source whose URL is not `http:` or `https:` is not rendered as a link. An article with no sources shows no sources section. *(gate, browser)*
8. **Updated note.** When an article was changed after publication, the article page shows a note starting with "Updated" followed by the time of the last change, in the region's time zone, in a `<time>` element. An article that was not changed after publication shows no such note. "Changed after publication" means the entry's last-updated time is more than one minute after its published time. *(gate; browser when a seeded or edited article is in that state)*
9. **Filter by category.** `GET /news?category=<slug>` lists only published articles in that category, newest first. With the seed, `?category=transport` shows the bus route article and not the library article. *(gate, browser)*
10. **Filter by tag.** `GET /news?tag=<slug>` lists only published articles with that tag. With the seed, `?tag=free` shows the library article only. *(gate, browser)*
11. **Filters combine.** With both `category` and `tag`, only articles matching both are listed. *(gate)*
12. **Filter controls.** The news page shows the categories and tags that at least one published article uses, as links to the filtered page; the active one is marked (`aria-current`), and when a filter is active a "All news" link clears it. The article page shows the article's own categories and tags as links to `/news?category=…` / `/news?tag=…`. *(browser; gate for the option list)*
13. **Empty results.** When no article matches (including a category or tag slug that does not exist), the news page returns HTTP 200 and says there is no news for that filter, with the link to clear it. When there are no published articles at all, it says there is no news yet. *(gate, browser)*
14. **Phone width.** At a 360 px wide viewport, `/news`, a filtered `/news` and an article page have no horizontal scrolling (the document's scroll width is not larger than the viewport width), including with a long unbroken source URL or title word. *(browser)*
15. **Reachable.** The header on every page has a "News" link to `/news`. *(browser)*
16. **Nothing broken.** The home page still works as in CP-01, and the gate passes. *(gate, browser)*

## User Stories

1. As a reader, I want a news page that lists the published articles newest first, so that I see the latest news at the top.
2. As a reader, I want each listed article to show its title, summary and date, so that I can choose what to read.
3. As a reader, I want one page per article with its full text, so that I can read the story.
4. As a reader, I want a stable URL for each article, so that I can share it.
5. As a reader, I want article dates in the region's local time, so that I am not confused by UTC.
6. As a reader, I want each article to name its sources with links and publishers, so that I can check where the information came from.
7. As a reader, I want an "Updated" note with the time when an article changed after publication, so that I know it was revised.
8. As a reader, I want to narrow the news by category or tag, so that I find what interests me.
9. As a reader, I want to see an article's categories and tags and follow them, so that I can find related news.
10. As a reader, I want a clear message when a filter has no articles or an article does not exist, so that I am not left on an empty or broken page.
11. As a reader on a phone, I want the pages to fit the screen, so that I never scroll sideways.
12. As an editor, I want drafts and unpublished articles to stay off the news pages, including by direct URL, so that only what I published is public.
13. As an editor, I want an edit I publish in the admin to show on the next page load, so that the site follows the admin.
14. As the factory's browser check, I want sample articles with a body, sources, categories and tags in the seed, so that every criterion can be seen on a fresh start.

## Implementation Decisions

Routes
- `/news` is the news page; `/news/<slug>` is the article page. The slug is EmDash's entry slug (the seed's `sample-new-bus-route`), not the entry id, because it is readable and what an editor controls.
- Filters are query parameters on the news page: `category` and `tag`, one value each, holding the term's slug. Query parameters, not extra routes, keep one page and one stable URL per article. A repeated parameter uses its first value; blank values are ignored.
- Both pages are rendered on each request, not prerendered and not cached (`Cache-Control: no-store`, as the home page), so a published edit shows on reload.
- A missing or unpublished article is a 404 response rendered in the shared layout.

A news module (plain TypeScript, under the gate)
- As CP-01 decided, logic lives in plain TypeScript and `.astro` files only place values. One new news module in the site's library holds everything the two pages decide. It takes what EmDash returns plus the region and returns view data; it does not call EmDash, read the clock or touch the network.
- Its interface, in words:
  - **Build the news listing**: entries (each with its slug, data, published and updated times, and its category and tag terms), the region, and the requested filter → the listed items (slug/URL, title, summary, date as ISO instant and formatted text), the filter options (categories and tags in use, each with label, slug, URL and whether it is active), the active filter, and which empty message applies.
  - **Build the article view**: one entry, its terms and the region → title, date (instant and text), sources (text, URL or none, publisher), categories and tags with their URLs, and the updated note (instant and text) or none. Returns nothing for an entry that is not published or has no title, so the page answers 404.
  - **Read the filter from a URL's query**: tolerant of missing, blank and repeated values.
- Reuse, do not duplicate, the home-listing module's small helpers (trimmed text, parsing an instant, the "is published" rule, the region date formatter). Move them to a shared place if needed; the home-listing module's behaviour and its tests must not change.

Dates
- An article's **date** is `happened_at`; when that is missing, the entry's published time. This date is used for display and for the newest-first order on the news page, so the order matches what the reader sees and matches the home page.
- Format: the same as the home page (`Intl.DateTimeFormat`, region locale and time zone, full date and short time).
- **Updated note**: derived from EmDash's own entry timestamps (published time and last-updated time), not from a new field, so it works for edits by an editor in the admin and for later updates by the content server (CP-05) alike. Shown when updated is more than one minute after published; the margin absorbs the write that publishing itself makes. If either time is missing, no note.

Sources
- Read from the entry's `sources` field (JSON: `url`, `title`, `publisher`, `retrieved_at`, `excerpt`). The module treats it as untrusted: anything that is not a list of objects yields no sources; items with neither a URL nor a title are dropped.
- Only `http:` and `https:` URLs become links (an editor or agent could store a `javascript:` URL). Others show as plain text.
- Excerpts and retrieved-at times are not shown in this ticket.

Categories and tags
- Read through EmDash's taxonomy functions for entry terms (taxonomies `category` and `tag`, as the seed names them). Filtering is done in the news module over the published entries and their terms, so the same code serves list, options and tests. If the installed EmDash can filter a collection query by term, the page may use it, but the module's result must be the same.
- A hierarchical category filter matches only the term itself, not its children (the seed has no child categories).

Body
- The body is EmDash rich text (Portable Text) and is rendered with EmDash's own renderer component for Astro. No raw HTML from an entry is injected.

Layout and style
- The shared layout gets a "News" link in the header and the styles the pages need: long words and URLs wrap, filter links wrap onto more lines, images in a body never exceed the column width. No fixed widths. The page `<title>` is the article title (or "News") followed by the region name.
- CP-06 (event pages) changes the same layout in parallel. Keep the layout change small so the two merge cleanly; the header link order is Events, News when both exist.

Seed
- Each sample article gets a body (a few paragraphs, invented and marked as sample), because the seed's articles have none today and criterion 4 needs one. Keep their slugs, dates, sources, categories and tags as they are; criteria 2, 9 and 10 rely on them.
- If the seed format lets an entry carry published and updated times, add one sample article that was updated after publication so criterion 8 is visible in the browser. If it does not, criterion 8 is covered by the gate and by a person editing an article in the admin.
- The start command seeds only an empty database, so an existing local database keeps its old content; delete the site's data folder to see the new samples.

## Testing Decisions

A good test checks what a reader sees (which articles, in what order, what text, which links, which status code), not how EmDash or Astro are called.

Seams, highest first:

1. **The running site over HTTP** (browser check). Criteria 1 to 5, 7, 9, 10, 12 to 16 against the seed: open `/news`, follow a title, check heading, date, body, sources; open the filtered URLs; open an unknown slug and the draft's slug and expect 404; at 360 px wide compare the document's scroll width with the viewport width on each page.
2. **The news module** (vitest, pure) — the one new unit seam. Fixture entries in EmDash's shape plus a region go in; view data comes out. Covers: order and undated articles last; drafts dropped; date fallback to published time; zone and locale formatting where the local day differs from UTC (assert on substrings such as day number, month name and `HH:MM`, never the whole string, as the home-listing tests do); filter by category, by tag, by both, by an unknown slug; filter options and the active mark; empty messages; query parsing with missing, blank and repeated values; sources that are malformed, untitled, or not http(s); the updated note present, absent within the one-minute margin, and absent when a time is missing; article view returning nothing for a draft.
3. **The seed file** (vitest, existing seam). Each published sample article has a slug, a body, at least one source, a category and a tag; the terms used by criteria 9 and 10 are on the articles those criteria name.

Not tested in vitest: rendering `.astro` files (CP-01 decided against it; the root test setup is jsdom). The pages hold no logic, so the browser check covers them.

Prior art: the site's home-listing tests (fixtures in EmDash's entry shape, substring assertions on dates), its region tests, and its seed test.

Test files match the risk policy's `**/*.test.ts` pattern: the test-writing phase writes them and the implementer does not change them.

## Out of Scope

- Event pages and event filtering (CP-06); the combined home page and links from it to articles (CP-08). The skeleton home page stays as it is.
- Pagination, search, RSS, and related-articles lists. The news page lists all published articles.
- Dedicated category or tag index pages, and selecting several categories or tags at once.
- Showing source excerpts, retrieved-at times, or images.
- A new "updated" field on the collection, or any write to EmDash (CP-05, CP-09).
- Changing collection fields or taxonomies in the seed, beyond adding sample content.
- Visual design beyond a readable, phone-friendly layout.

## Further Notes

- **Check against the installed EmDash version** (packages were not installed where this was written): the names of the entry's slug, published and updated timestamps as the collection query returns them; the function for fetching one entry by slug and whether it returns drafts to anonymous requests; the functions for an entry's taxonomy terms and for listing a taxonomy's terms; the Portable Text renderer component; and whether the seed accepts per-entry published and updated times.
- **Updated note and CP-05.** The spec says a resent item already published is "updated and marked as updated". Deriving the note from EmDash's timestamps satisfies that with no extra field. A small edit by an editor (a typo) also shows the note; that is accepted here.
- **Risk.** The change touches the seed and the shared layout but no manifest or lockfile, provided the Portable Text renderer ships with the installed `emdash` package. If a new package is needed, the pull request becomes high risk.
- **Suggested wording for the ticket** (not applied): criterion 1 could say which date ("the date the news happened, or the publication date when that is unknown"); criterion 3 could define the trigger ("an article whose entry was last changed more than a minute after it was published"); criterion 4 could name the mechanism ("`/news?category=<slug>` and `/news?tag=<slug>`, combinable").
