# Solution: CP-06 Event pages: upcoming list and event detail (issue #9)

> Source: `specs/content-platform.md#CP-06`, parent issue #3. Builds on CP-01 (`docs/designs/issue-4-solution.md`).
> No `GLOSSARY.md` or `docs/adr/` exists yet; vocabulary follows `specs/content-platform.md` (region, region configuration, site, collection, entry, seed, source, reader, editor).

## Problem Statement

A reader can see event titles on the skeleton home page and nothing more. There is no page for one event, so the reader cannot find out when it is, where it is, what it costs, how to book, or where the information came from. There is no link to share. The list also shows every published event, including ones that have ended, and it cannot be narrowed to a category or tag.

## Solution

Two reader-facing pages on the site, rendered on the server from EmDash on every request:

- **Events page** at `/events`: the published events that have not ended, soonest first. Each row links to its event page. The reader can narrow the list by one category and/or one tag, and the choice is in the URL so it can be shared.
- **Event page** at `/events/<slug>`: title, date and time in the region's time zone, venue and address, price, a booking link when there is one, the body, the event's categories and tags, and its sources as links with publisher names.

The header gets a link to the events page. Both pages fit a phone screen without sideways scrolling.

## Acceptance Criteria

Each criterion names how it is checked: **gate** (the factory's lint, typecheck and test commands) or **browser** (the factory's browser check against the running site, fresh database from the seed).

Events page

1. `GET /events` returns HTTP 200 with HTML that already contains the list, without client-side JavaScript. It lists only entries of the `events` collection whose status is published; the seed's draft event does not appear. *(browser; gate for the listing logic)*
2. The list is ordered by start, soonest first; events with the same start keep a stable order. *(gate, browser)*
3. An event that has ended is not listed. "Ended" means: the end time has passed; or, when the event has no end time or is all-day, the end of its last local day in the region's time zone has passed. An event that has started but not ended is still listed. The seed has one published event with fixed dates in the past, and it does not appear on `/events`. *(gate with a fixed clock; browser)*
4. Each row shows the title, the start in the region's time zone and locale (date only for an all-day event), the venue name when present, and a link to the event's page. *(gate, browser)*
5. When nothing matches, the page says so in a sentence instead of showing an empty list. *(gate, browser)*
6. The header on every page has a link to `/events`. *(browser)*

Filtering

7. `/events?category=<slug>` lists only upcoming events with that category; `/events?tag=<slug>` only those with that tag; both together list only events that have both. With the seed, `?category=music` shows the brass band concert and not the lantern walk. *(gate, browser)*
8. The events page shows the categories and tags as links that set the filter, marks the active one, and offers a link that clears the filter. The filter is only in the URL; reloading or sharing the URL gives the same list. *(browser)*
9. A category or tag that does not exist gives HTTP 200 with the "nothing matches" sentence, not an error. *(gate, browser)*

Event page

10. Every published event has a page at `/events/<slug>`, where `<slug>` is the entry's slug in EmDash. The URL does not change when the entry's title or other fields are edited, and it keeps working after the event has ended; an ended event's page says the event has ended. *(browser; gate for the "ended" flag)*
11. An unknown slug, and the slug of an entry that is not published, give HTTP 404. *(browser)*
12. The page shows the title, and the date and time in the region's time zone and locale: start and, when present, end; date only when all-day. The seed event starting `2027-06-25T23:30:00Z` shows 26 June 2027, 00:30 for the demo region (`Europe/London`). *(gate, browser)*
13. The page shows the venue name and the address when present; a missing address leaves no empty label. *(gate, browser)*
14. The page shows the price text from the entry. A price that says free in any letter case shows as "Free". When the entry has no price, no price is shown (see Questions). *(gate, browser)*
15. When the entry has a booking link that is an `http` or `https` URL, the page shows it as a link; when it is missing or not such a URL, no booking link and no empty label is shown. *(gate, browser)*
16. The page shows the body as formatted text (paragraphs, headings, lists, links). An event without a body shows no empty section. At least one seed event has a body. *(browser)*
17. The page lists each source as a link to the source's URL, with the source's title as link text and the publisher's name beside it. A source whose URL is not `http` or `https` is shown as text without a link. An event with no sources shows no sources section. *(gate, browser)*
18. The page shows the event's categories and tags, each linking to the events page filtered by that term. *(browser)*

Layout

19. At a viewport 360 CSS pixels wide, `/events`, `/events?category=music` and an event page have no horizontal scrolling: the document's scroll width is not larger than the viewport width. This holds with a long unbroken URL or word in the title, address or a source. *(browser)*
20. The page language is the region's locale and no place name is written in site code (as in CP-01). *(gate, browser)*

Gate

21. `pnpm exec oxlint --deny-warnings`, `pnpm exec tsc --noEmit` and `pnpm exec vitest run` pass from the project root, and every test that passed on the base branch still passes. *(gate)*

## User Stories

1. As a reader, I want a page of upcoming events, soonest first, so that I can see what is on next.
2. As a reader, I want events that have ended to drop off the list by themselves, so that the site never advertises something that is over.
3. As a reader, I want an event that is happening now to stay on the list until it ends, so that I can still go.
4. As a reader, I want each event to have its own page with a stable URL, so that I can share it.
5. As a reader, I want the event's date and time in the region's local time, so that I am not confused by UTC.
6. As a reader, I want to see the venue and address, so that I know where to go.
7. As a reader, I want to see the price, or that it is free, so that I can decide whether to go.
8. As a reader, I want a booking link when there is one, so that I can book in one step.
9. As a reader, I want to read the full description, so that I know what the event is.
10. As a reader, I want the sources listed as links with the publisher's name, so that I can check where the information came from.
11. As a reader, I want to narrow the events to a category or a tag, so that I find what interests me.
12. As a reader, I want a filtered list to have its own URL, so that I can bookmark or share it.
13. As a reader on a phone, I want the pages to fit my screen, so that I never scroll sideways.
14. As a reader who follows an old link, I want the page of an ended event to still open and say it has ended, so that I am not left with an error.
15. As an editor, I want a draft or unpublished event to have no public page, so that nothing is shown before I publish it.
16. As an editor, I want an edit I publish to show on the event page after a reload, so that the admin controls the site.
17. As an operator, I want the pages to follow the region configuration (time zone, locale), so that the same code serves any region.
18. As the factory's browser check, I want sample events that are upcoming, ended, with and without a body, price, address and booking link, so that I can check each criterion on a fresh start.

## Implementation Decisions

Routes
- Events page: `/events`. Event page: `/events/<slug>`, a dynamic route keyed on the EmDash entry's slug. Both are server rendered, not prerendered, and send `Cache-Control: no-store`, like the home page.
- The slug is the stable identifier because an editor sees and controls it in the admin and it does not change with the title. The design phase must confirm how the installed EmDash (0.1.1) returns the slug on a collection entry and how its single-entry query looks an entry up (by slug or id), and use EmDash's own query functions only, never its database.
- 404 for an unknown slug and for anything not published. Preview of drafts is not part of this ticket.

Events module
- A new plain TypeScript module in the site holds all logic, as the home-listing module does; the `.astro` pages only place values into markup (`tsc` does not read `.astro`).
- It has two entry points. One builds the events page: it takes the published entries, each entry's category and tag slugs, the region, the active filter and the current time, and returns the rows to show plus what the page needs for the filter links. The other builds the event page: it takes one entry, its terms, the region and the current time, and returns every value the page shows, already formatted, with an "ended" flag.
- The current time is an argument. The pages pass the real time; tests pass a fixed one.
- Shared pieces (reading text and instants from entry data, the date formatters) are reused from the home-listing module or moved to a small shared module. The home-listing module's behaviour does not change, because its tests are locked.

Upcoming and ended
- An event's end is: `ends_at` when present and not all-day; otherwise the end of the local day, in the region's time zone, of `ends_at` when present, else of `starts_at`. An event is listed while now is before its end.
- Computing "end of the local day" must be correct across daylight-saving changes and for zones not on whole hours. Do not add a date library for this; `Intl` is enough.
- Filtering by time happens in the module, not in the EmDash query, so the rule is tested in one place. The page asks EmDash for all published events and must follow EmDash's paging (its cursor) if the query returns a page, so that no upcoming event is cut off.

Category and tag filter
- Query parameters `category` and `tag`, each one term slug. Both present means both must match. An empty or unknown value matches nothing extra: unknown gives the empty state; an empty value is treated as absent.
- The taxonomy names are the seed's `category` and `tag`. Terms per entry come from EmDash's taxonomy functions (the batch form for the list, to avoid one query per event). Filtering is applied in the module on the term slugs, so the combination rule is testable without EmDash.
- The filter links list the terms EmDash defines for each taxonomy, by label. Whether to show only terms that have upcoming events is left to the design phase; either meets the criteria.

Formatting
- Dates use `Intl.DateTimeFormat` with the region's locale and time zone, as on the home page. The event page shows start and end; when both fall on the same local day the end shows the time only. All-day shows dates only. Each time is in a `<time>` element with the UTC instant in `datetime`.
- Price is the entry's text. Text equal to "free" in any case shows as "Free"; blank shows nothing. CP-05 writes this text from the contract's price; this ticket does not parse amounts or currencies.
- Booking and source links are rendered as links only for `http:` and `https:` URLs, because the values come from the CMS and, later, from research agents. They open as normal links with `rel="noopener noreferrer"`.
- Sources are read from the entry's `sources` value (a JSON list of `url`, `title`, `publisher`, `retrieved_at`, `excerpt`). Items that are not objects are skipped; a source with no title uses the publisher or the URL's host as link text. The excerpt may be shown under the link; it is not required.
- The body is EmDash rich text (Portable Text) and is rendered with EmDash's own renderer component, not with hand-built HTML.
- Fixed interface words ("Events", "Free", "Sources", "Book", "This event has ended") are English for now; translation is out of scope in the parent spec.

Layout
- The shared layout gets the header link to the events page and the styles the new pages need. Rules that prevent sideways scrolling: long words and URLs wrap, lists of filter links wrap, nothing has a fixed width wider than the screen. Styling stays minimal; no CSS framework and no new package.

Seed
- Add a body to at least one published sample event, and add one published sample event with fixed dates in the past (it must still satisfy the locked seed test: title, summary, venue name, valid start, at least one complete source). Keep every existing sample entry, its id and slug.
- The seed is applied only when the site's database is missing, so an existing local database keeps the old samples; a fresh worktree (the browser check) gets the new ones.

No new packages. The root manifest, lockfile, and lint, type and test configuration are not changed.

## Testing Decisions

A good test checks what a reader sees (which events are listed and in what order, the text of the date, whether a link is present), not how EmDash or Astro are called.

Seams, highest first:

1. **The running site over HTTP** (browser check). Criteria 1, 3 to 12 as seen on the page, 13 to 19. Phone width is checked at 360 pixels by comparing the document's scroll width with the viewport width. The seed gives known content: three upcoming events, one draft, one ended.
2. **The events module** (vitest, pure, node environment). Fixture entries in the shape EmDash returns, term slugs, a region and a fixed time go in; rows or page values come out. Cases: order; draft left out; ended, ongoing and future events around the fixed time; all-day and no-end events around local midnight, with a zone where the local day differs from UTC and across a daylight-saving change; category, tag, both, unknown, and empty filter values; price free, text and blank; booking link present, missing and not http; sources complete, partial, malformed and with a non-http URL; same-day and multi-day end formatting; missing optional fields.
3. **The seed file** (vitest). The existing seed test keeps passing. New assertions: a published event with a body, and a published event whose end is before a fixed date.

Not in this ticket: rendering `.astro` files inside vitest (same reason as CP-01), and a committed Playwright test for the site (the root `e2e` folder and Playwright configuration are for the factory's dashboard and are on the always-human list).

Prior art: the site's home-listing and region tests for pure modules with fixture entries; the site's seed test for reading the committed seed.

Test files match the risk policy's `**/*.test.ts` pattern, so the test-writing phase writes them and the implementer does not change them. Existing test files are not edited; new assertions go in new test files.

## Out of Scope

- News pages (CP-07) and the combined home page (CP-08). The home page keeps its skeleton list, including past events; only the shared header changes.
- Archiving ended events in EmDash (CP-09). This ticket only hides them from the list.
- Paging of the events page, search, a calendar view, maps, images, an "add to calendar" file.
- Filtering by more than one category or more than one tag at once, and filtering by date.
- Preview of drafts, and visual editing annotations.
- Structured price (amounts and currency), and structured data markup for search engines.
- Translation of interface words.
- Changes to the collections' fields, to the research contract, or to `factory.policy.json`.

## Further Notes

- **Size**: two pages, one module, layout and seed changes, plus tests, may pass the policy's 400 changed lines. If so the pull request is merged by a person; do not cut tests to stay under the limit.
- **Existing local databases** keep the old seed. To see the new samples, a person removes the site's ignored data folder and starts the site again (this also removes the registered admin passkey).
- **Check against the installed EmDash** before fixing details: the slug on a returned entry, the single-entry query and its status handling, the default page size of the collection query, the taxonomy functions' return shape, and the import path of the rich-text renderer component.
- **Clock in the browser check**: the upcoming samples are dated mid-2027. After those dates the browser check for criteria 2, 4 and 7 would see an empty list; the samples then need new dates. The module tests do not depend on today's date.
- **Suggested wording for the ticket** (not applied): criterion 1 could say "an event is listed until its end time, or until the end of its local day when it has no end time or is all-day"; criterion 2 could say "price when known, shown as 'Free' when free" and "at `/events/<slug>`"; criterion 4 could say "by one category and/or one tag, through the URL".

## Questions

1. Price when the entry has none: the ticket says "price (or Free)". The research contract makes price optional, so a missing price means unknown, not free. This doc shows nothing in that case. Should a missing price show "Free" instead?
2. An event with a start time, no end time and not all-day: this doc keeps it listed until the end of its local day. Is that right, or should it drop off at its start time?
3. The page of an ended event: this doc keeps it reachable with an "ended" note so shared links keep working. Should it return 404 instead?
