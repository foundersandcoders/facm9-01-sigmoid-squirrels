# Solution: CP-08 Home page: what's on and what's new (issue #11)

> Source: `specs/content-platform.md#CP-08`, parent issue #3. Builds on CP-01 (`docs/designs/issue-4-solution.md`), CP-06 (`docs/designs/issue-9-solution.md`) and CP-07 (`docs/designs/issue-10-solution.md`).
> Vocabulary follows `GLOSSARY.md` (**upcoming event**, **ended event**) and `specs/content-platform.md` (region, region configuration, site, collection, entry, reader, editor). No `docs/adr/` exists.

## Problem Statement

A reader who opens the site's home page sees the skeleton list from CP-01: every published event, including ended events, and every published article, as plain text. Nothing on it can be clicked, so the reader cannot get from the home page to an event or an article. Ended events sit at the top because the list is ordered earliest first, so the first thing the reader sees is what they have already missed. The list grows with the content, so the page is not an "at a glance" view.

## Solution

The home page (`/`) becomes the region's front page. It shows:

- the **region name** as the page's main heading;
- **What's on**: the next upcoming events, soonest first, up to a configured count. Each shows its title as a link to the event's page, its start in the region's time zone, and its venue and summary when present. A link leads to the events page for the full list;
- **What's new**: the latest articles, newest first, up to a configured count. Each shows its title as a link to the article's page, its date and its summary when present. A link leads to the news page for the full list.

When there are no upcoming events the events section says "No upcoming events." instead of an empty list; when there is no news the news section says "No news yet.". Ended events never appear.

The two counts are set per deployment in the region configuration and default to 5 each.

## Acceptance Criteria

Each criterion names how it is checked: **gate** (the factory's lint, typecheck and tests) or **browser** (the factory's browser check against the running site, seeded from a fresh database).

1. **Region name.** `GET /` returns HTTP 200 with server-rendered HTML whose single `<h1>` is the region's `name` from the region configuration. With the demo configuration it is "Riverbend". *(browser)*
2. **Next events.** The home page lists upcoming events only, ordered by start, soonest first. Each item shows the title, the start inside a `<time>` element (`datetime` is the UTC instant; the text is in the region's `timeZone` and `locale`, date only for an all-day event), and the venue name and summary when present. With the seed: lantern walk, summer fair, brass band concert, in that order. *(gate, browser)*
3. **Latest news.** The home page lists published articles ordered by date, newest first, undated last. The date is the one the news page shows (`happened_at`, else the published time). Each item shows the title, the date in a `<time>` element, and the summary when present. With the seed: "new bus route" above "library reopens". *(gate, browser)*
4. **Event count is configurable.** At most N events are listed, where N is the region configuration's home event count (default 5 when not set). With 7 upcoming events and N = 3, exactly the 3 soonest are listed; with N unset, the 5 soonest. *(gate)*
5. **News count is configurable.** At most M articles are listed, where M is the region configuration's home news count (default 5 when not set). With 7 articles and M = 2, exactly the 2 newest are listed. *(gate)*
6. **Invalid counts are refused.** A count that is not an integer from 1 to 50 (0, negative, fractional, a string, above 50) makes the region configuration invalid: loading it fails with the existing region-configuration error naming the field. A configuration without the counts stays valid. *(gate)*
7. **Each item links to its page.** Each event title is a link to `/events/<slug>` and each article title is a link to `/news/<slug>` — the same URLs the events page and the news page use (slug URL-encoded). Following a link from the home page gives HTTP 200 and that event's or article's page. *(gate for the URLs, browser for following them)*
8. **Sections link to the full lists.** The events section has a link to `/events` and the news section has a link to `/news`. They are present whether or not the section has items. *(browser)*
9. **No upcoming events.** When no published event is upcoming (none exist, or all are ended events or drafts), the events section still shows its heading and the sentence "No upcoming events."; it renders no list element. *(gate for the state, browser where the data allows)*
10. **No news.** When there is no published article, the news section still shows its heading and the sentence "No news yet."; it renders no list element. The two empty states are independent: one section can be empty while the other lists items. *(gate for the state, browser where the data allows)*
11. **Ended events never appear.** An ended event (as `GLOSSARY.md` defines it: its end time has passed, or, with no end time or all-day, its last local day in the region's time zone is over) is never listed on the home page, and does not use up one of the N places. An event that has started and is still going on is listed. With the seed, "winter quiz night" (February 2025) is not on the home page. *(gate, browser)*
12. **Drafts never appear.** Draft events and draft articles are not listed. With the seed, the unpublished sample event and article are absent. *(gate, browser)*
13. **Current on reload.** The page is rendered on each request and sent with `Cache-Control: no-store`, so an event that ends, or an entry an editor publishes, changes the page on the next load. *(browser)*
14. **Phone width.** At a 360 px wide viewport the home page has no horizontal scrolling (the document's scroll width is not larger than the viewport width). *(browser)*
15. **Nothing broken.** The events page, event pages, news page and article pages behave as before, and the gate passes. *(gate, browser)*

## User Stories

1. As a reader, I want the home page to show the region's name, so that I know which place the site covers.
2. As a reader, I want the home page to show the next few upcoming events, soonest first, so that I can see what is on at a glance.
3. As a reader, I want the home page to show the latest few articles, newest first, so that I can see what is new at a glance.
4. As a reader, I want each event and article on the home page to link to its own page, so that I can read the details.
5. As a reader, I want a link from each section to the full events page and news page, so that I can see more than the home page shows.
6. As a reader, I want ended events left off the home page, so that I am not shown what I have missed.
7. As a reader, I want an event that is still going on to stay on the home page, so that I can still go.
8. As a reader, I want event and news times in the region's time zone, so that the home page agrees with the event and article pages.
9. As a reader, I want a plain sentence when there are no upcoming events or no news, so that I am not left looking at an empty section.
10. As a reader on a phone, I want the home page to fit the screen, so that I never scroll sideways.
11. As an operator of a region's site, I want to set how many events and how many articles the home page shows, so that the page suits how much content my region has.
12. As an operator, I want a wrong count to be refused with a message naming the field, so that I find a typing mistake at start-up, not on the page.
13. As an operator, I want sensible default counts, so that the site works without my setting them.
14. As an editor, I want drafts to stay off the home page, so that only what I published is public.
15. As an editor, I want what I publish to show on the home page on the next load, so that the site follows the admin.

## Implementation Decisions

Where the counts live
- The counts are part of the **region configuration**, as an optional `home` object with two optional keys: `eventCount` and `newsCount`. The spec says the site reads one configuration per deployment and that nothing in code names a place; the counts are a per-deployment choice of the same kind, and the configuration is already validated and loaded in one place.
- Each count is an integer from 1 to 50. Missing → 5. The upper bound keeps the home page a summary; 0 is refused because hiding a section is not something the ticket asks for.
- The validated region exposes the counts with defaults already applied, so no caller repeats the default. Shape of the decision:

  ```ts
  // region configuration (JSON), all optional
  "home": { "eventCount": 3, "newsCount": 4 }
  // validated Region
  home: { eventCount: number; newsCount: number } // defaults 5 and 5
  ```

- A wrong count is reported like every other wrong field: the region-configuration error lists `home` in its fields and the message names the full key (`home.eventCount`).
- The demo region configuration file is not changed; it relies on the defaults.

The home listing module
- The existing home-listing module (plain TypeScript, under the gate) is changed, not replaced. It still takes what EmDash returns plus the region and returns view data; it does not call EmDash, read the clock or touch the network.
- Its input gains the current time (`now`) and the two counts. The page passes `new Date()` and the counts from the loaded region; tests pass fixed values.
- Its output, in words: for events, up to N items each with slug, URL, title, summary, venue name, all-day flag, start instant and start text; for news, up to M items each with slug, URL, title, summary, date instant and date text; and for each section whether it is empty (so the page shows the sentence). The fixed sentences may live in the module or the page; the module must make the empty state explicit either way.
- **One rule, one place.** Which events are upcoming, how an event's start is formatted, an event's URL, an article's date and URL, and both orderings are already decided by the events module and the news module. The home listing must get them from those modules (by calling their builders with no filter and no terms and taking the first N/M, or by sharing their internal readers) and must not keep its own copy. Today the home-listing module has its own, different copies (no ended-event rule, `all_day` only as `true`, no published-time fallback for news dates); those go.
- Counting happens after filtering and ordering: drafts, broken entries and ended events never take a place.
- Taxonomy terms are not needed on the home page; the page does not query them.

The page
- The home page stays rendered on each request with `Cache-Control: no-store`, querying published `events` and `news` as now. It handles an EmDash error the way the events page does (throw, so a failure is not shown as "no events").
- Markup: an `<h1>` with the region name; an events section (`data-testid="home-events"`) with heading "What's on", then either the list (`data-testid="event-item"` per item) or the sentence (`data-testid="home-events-empty"`), then a link to `/events` (`data-testid="home-events-all"`); a news section (`data-testid="home-news"`) with heading "What's new", then either the list (`data-testid="news-item"` per item) or the sentence (`data-testid="home-news-empty"`), then a link to `/news` (`data-testid="home-news-all"`). The list element is not rendered when the section is empty. The region name in the shared header stays.
- Empty sentences match the events page and the news page: "No upcoming events." and "No news yet.".
- No change to the shared layout is expected; it already wraps long words. No new package, no seed change.

## Testing Decisions

A good test checks what a reader sees — which items, in what order, how many, with which links and which sentence — and not how EmDash, Astro or the other modules are called.

Seams, highest first:

1. **The running site over HTTP** (browser check). Criteria 1 to 3, 7, 8, 11 to 15 against the seed: open `/`, read the `<h1>`, the order of the three upcoming sample events and the two sample articles, the absence of the ended "winter quiz night" and of both drafts, follow one event link and one article link, follow the two "all" links, and compare scroll width with viewport width at 360 px. The seed has upcoming events and news, so the empty sentences (9, 10) and the count limits (4, 5) are not visible on a fresh start; they are proved at the gate.
2. **The home listing module** (vitest, pure) — the existing unit seam, with its input extended. Fixture entries in EmDash's shape, a region, a fixed `now` and counts go in; view data comes out. Covers: only upcoming events, soonest first; an ended event with an end time, an ended event without one (local day over in the region's time zone, including a case where the UTC day and the local day differ), an all-day event on its last day, an event in progress; ended events and drafts not using up places; exactly N of more than N, fewer than N when fewer exist; the same for news with M; news order and undated last; the published-time fallback for a news date; item URLs for events and articles including a slug that needs encoding; the empty state for each section separately and together; zone and locale formatting by substring (day number, month name, `HH:MM`), never the whole string.
3. **The region module** (vitest, existing seam). Counts absent → 5 and 5; one set → the other defaults; valid values kept; 0, negative, fractional, string and above-50 values refused with `home` among the error's fields; the demo configuration file still loads.

The existing home-listing tests assert the skeleton's behaviour (notably "does not filter out past events" and the two-argument call); the test-writing phase replaces them with tests of the behaviour above. The events, news and region tests that exist must keep passing unchanged, apart from additions for the counts.

Not tested in vitest: rendering the `.astro` page (CP-01 decided against it). The page holds no logic, so the browser check covers it.

Prior art: the site's home-listing tests (fixtures in EmDash's entry shape, substring assertions on dates), the events tests (fixed `now`, ended-event cases), the news tests and the region tests (invalid fields named in the error).

## Out of Scope

- Pagination, search, filters, categories or tags on the home page.
- Images, featured or pinned items, and any editorial choice of what the home page shows.
- Changing the counts from the EmDash admin or at run time; they are read from the region configuration.
- Hiding a section (a count of 0).
- Changes to the events page, event pages, news page, article pages, the seed, the collections or the shared layout's navigation.
- Visual design beyond a readable, phone-friendly layout.

## Further Notes

- **"Past events" in the ticket** means **ended events** in the glossary; an event that has started and is still going on is an upcoming event and is shown.
- **"Each linking to its page"** is read as each item linking to its own event or article page. The section links to `/events` and `/news` are added as well, so the other reading (each section linking to its list page) is also met.
- **Seed and the clock.** The sample upcoming events are dated June to August 2027. After those dates a fresh start shows "No upcoming events." on the home page, as it already does on the events page; that is correct behaviour, not a fault, but the browser check's expectations for criterion 2 hold only until then.
- **Risk.** The change touches the region module's schema, the home-listing module and the home page; no manifest, lockfile or seed.
- **Suggested wording for the ticket** (not applied): criterion 1 could say "the next upcoming events and the latest news, up to counts set in the region configuration (default 5 each), each item linking to its own page"; criterion 3 could say "Ended events never appear on the home page".
