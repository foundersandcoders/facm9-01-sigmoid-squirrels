# Solution: CP-01 Workspace and EmDash site skeleton (issue #4)

> Source: `specs/content-platform.md#CP-01`, parent issue #3. Context: `docs/PLAN.md` §3.3, §4.3, §5, M1.
> No `GLOSSARY.md` or `docs/adr/` exists yet; vocabulary follows `specs/content-platform.md` (region, region configuration, site, collection, entry, seed, editor, operator).

## Problem Statement

The regional content platform has no site and nowhere for one to live. The project folder is a single package holding the factory, so there is no place to add the site, the content server or the research contract next to it. An editor has no CMS to work in, a reader has no page to look at, and the factory's browser check has no app to open. Later tickets (CP-05 onwards) need EmDash collections to write to and a page to read from.

## Solution

The project folder becomes a pnpm workspace. The factory's code stays where it is, at the workspace root. A new workspace member, the **site**, is an EmDash site made from the EmDash Node.js starter (Astro, server rendered, SQLite as EmDash's own database).

EmDash gets two collections, `events` and `news`, defined in the site's seed together with a few sample entries. The site reads one **region configuration** and uses it for the header (region name), the page language (locale) and the time zone in which times are shown. The home page is rendered on the server from EmDash on every request and lists the published events and news.

One command starts the site on a port taken from configuration. A person opens the EmDash admin once and registers the first admin passkey; after that an editor can change an entry, publish it, reload the home page and see the change.

## Acceptance Criteria

Each criterion names how it is checked: **gate** (the factory's lint, typecheck and test commands), **browser** (the factory's browser check against the running site) or **person** (needs the passkey).

1. **Workspace.** A workspace file at the project root declares the site as a member; `pnpm install --frozen-lockfile` at the root installs the factory's and the site's packages from one lockfile. The factory's own commands (`pnpm dev`, `pnpm factory:server`, `bin/factory`, `pnpm e2e`) still work unchanged. *(gate, person)*
2. **Gate covers the site.** Run from the project root with no extra flags, `pnpm exec oxlint --deny-warnings`, `pnpm exec tsc --noEmit` and `pnpm exec vitest run` (the factory's configured commands) all include the site's TypeScript: a lint warning, a type error or a failing test placed in a site module makes the matching command fail. All three pass on the finished branch, and every test that passed on the base branch still passes. *(gate)*
3. **One command, configured port.** One documented command from the project root starts the site on a fresh checkout (after install), including creating EmDash's database and applying the seed when they are missing. The port comes from configuration (environment variable `SITE_PORT`); with no value it is 4321, the factory's default browser URL. With `SITE_PORT=4400` the site answers on `http://localhost:4400/` and not on 4321. If the port is taken the command fails; it does not move to another port. *(browser, person)*
4. **`events` collection.** The seed defines an `events` collection with: title, summary, body, start, end, all-day, venue name, address, price, booking link, sources, and the taxonomies categories and tags. Title and start are required. Each source holds a URL, title, publisher, retrieved-at time and excerpt. *(gate: a test reads the seed; browser/person: the fields show in the admin's entry editor)*
5. **`news` collection.** The seed defines a `news` collection with: title, summary, body, happened at, sources (same shape as for events), and the taxonomies categories and tags. Title is required. *(gate, as 4)*
6. **Region configuration.** A region configuration with `slug`, `name`, `timeZone` (IANA), `locale` (BCP 47) and `country` (ISO 3166-1 alpha-2) is read from one configuration file, whose location can be overridden through the environment. It is validated when the site starts: a missing field, an unknown time zone or a country that is not two letters stops the site with an error naming the field. *(gate)*
7. **Header shows the region.** The header of the home page shows the region's `name`, and the page's `<html lang>` is the region's `locale`. Changing `name` in the configuration and restarting changes the header; no place name is written in site code. *(gate, browser)*
8. **Home page lists seed content from EmDash.** `GET /` returns HTTP 200 with HTML that already contains, without client-side JavaScript, a list of events and a list of news read from EmDash. After a fresh start it shows every published sample entry from the seed: at least two events and two news entries, each by title and summary; each event also shows its venue name and start. Entries that are not published do not appear. *(browser; gate for the listing logic)*
9. **Region time zone.** Event start times and news "happened at" times on the home page are shown in the region's time zone and formatted for the region's locale, not in UTC or the server's zone. The seed has at least one event whose local date differs from its UTC date, so the difference is visible. *(gate, browser)*
10. **Admin edit shows after reload.** After a person has registered the admin passkey: changing the title of a sample event in the EmDash admin, saving and publishing, then reloading the home page shows the new title. No restart or rebuild is needed. *(person; browser only if a signed-in browser profile exists)*
11. **No secrets or data files in the repository.** EmDash's database file, uploads, generated Astro files and build output are ignored by git. Nothing committed contains a key, token or passkey. *(gate: review of the diff)*

## User Stories

1. As a developer, I want the project to be a pnpm workspace, so that the site, and later the content server and research contract, live beside the factory with one install and one lockfile.
2. As the factory's gate, I want my existing lint, typecheck and test commands to cover the site, so that a broken site change is caught without new gate configuration.
3. As an operator, I want to start the site with one command, so that I do not have to remember setup steps.
4. As an operator, I want the site's port to come from configuration, so that it does not collide with the dashboard, the factory API or another worktree.
5. As the factory's browser check, I want the site to start from a fresh worktree with content already seeded, so that I can verify changes in a real browser without a person.
6. As an operator, I want to set the region (slug, name, time zone, locale, country) in configuration, so that the same code runs a site for any place.
7. As an operator, I want the site to refuse to start with a wrong region configuration and tell me which field is wrong, so that a typo in a time zone never reaches readers.
8. As a reader, I want the header to name my region, so that I know which place this site covers.
9. As a reader, I want a home page that lists events and news, so that I can see what is happening.
10. As a reader, I want event times shown in the region's local time, so that I am not confused by UTC.
11. As an editor, I want `events` and `news` collections in the EmDash admin with the fields the research contract will fill, so that I can create and review entries.
12. As an editor, I want an edit I publish in the admin to show on the home page after a reload, so that I can trust the admin controls the site.
13. As an editor, I want unpublished entries to stay off the home page, so that drafts are never shown to readers.
14. As a person setting up the site, I want to register the first admin passkey myself in the browser, so that no agent ever creates a credential.
15. As a developer working on later tickets (CP-05 to CP-09), I want sample events and news in the seed, so that pages have content before any research agent exists.

## Implementation Decisions

Workspace
- The project root stays the factory's package and becomes the workspace root. Members are declared by folder pattern for apps and packages, so CP-02 and CP-03 add theirs without touching the workspace file. The factory's code does not move (the spec says so; `docs/PLAN.md` §5's `factory/` folder is not part of this ticket).
- The site lives in the apps folder as `site` (the name `docs/PLAN.md` uses) with its own package manifest and dependencies. One lockfile at the root.
- EmDash's SQLite driver and some Astro tooling run install scripts. pnpm blocks these unless they are allowed by name; allow only the ones the site needs to start, and name them in the pull request.
- The root manifest gets one script to start the site (suggested name `site:dev`, next to `factory:server`). It delegates to the site package.

Gate coverage
- The factory runs `oxlint`, `tsc --noEmit` and `vitest run` from the project root (`server/config.ts`). They must cover the site through the root configuration: the root type-check includes the site's TypeScript, and the root test run includes the site's test files. oxlint already walks the whole folder and skips what git ignores, so ignoring generated folders in git is enough.
- These three root configuration files, the root manifest and the lockfile are on the risk policy's always-human list. Changing them is expected here and is why a person merges. Change only what coverage needs; do not loosen any rule.
- `tsc` does not read `.astro` files. So everything with logic lives in plain TypeScript modules that the gate checks, and the `.astro` files only place values into markup. The site keeps `strict` and `noUncheckedIndexedAccess`.
- If the root type-check needs types Astro generates, they must come from committed code or from the install step, because the gate runs right after `pnpm install` with no build.

Site
- Scaffold from the EmDash Node.js starter, at the current stable EmDash version, pinned through the lockfile. Remove the starter's demo collections, pages and content that this ticket does not use, to keep the diff small.
- Astro runs in server output mode with the Node adapter. The home page is not prerendered and not cached, so a published edit shows on the next request.
- Port: environment variable `SITE_PORT`, default 4321, strict (fail when taken). The site listens on localhost only.
- The start command is safe to repeat: it creates and seeds EmDash's database only when it is missing or empty, and never overwrites content an editor changed.
- EmDash's database and uploads live in a data folder inside the site that git ignores.
- The first admin user is created by a person through EmDash's setup screen with a passkey. Public pages must work before that has happened.

Region configuration
- One JSON file holds the region: `slug`, `name`, `timeZone`, `locale`, `country`, and an optional bounding box. These are the field names of `specs/content-platform.md`, so CP-02's `region` and this file agree.
- A region module in the site parses it with zod and exposes one loader. `timeZone` is checked against the runtime's list of IANA zones; `country` is two upper-case letters; `slug` is lower-case letters, digits and hyphens; `locale` must be accepted by `Intl`.
- The file's path comes from an environment variable with a default pointing at a committed demo region. The demo region is data; nothing in code names a place.
- When CP-02 adds the research contract package, the region schema moves there and the site imports it. Until then the site owns it. Do not build the shared package in this ticket.

Collections (in the seed)
- `events`: `title` (required), `summary`, `body` (EmDash's rich text type), `starts_at` (date and time, required), `ends_at`, `all_day` (boolean), `venue_name`, `venue_address`, `price` (text, for example "Free" or "5–10 GBP"; CP-05 formats it from the contract's price), `booking_url`, `sources`.
- `news`: `title` (required), `summary`, `body`, `happened_at` (date and time), `sources`.
- `sources` is a repeating group on both: `url`, `title`, `publisher`, `retrieved_at`, `excerpt`. If the installed EmDash version has no repeating field type, use its JSON field with the same shape.
- `categories` and `tags` are EmDash taxonomies attached to both collections; the seed defines a few terms.
- Use the field identifiers above unless EmDash's naming rules forbid them; CP-05 will map the research contract onto them.
- Sample entries: at least two published events and two published news entries, plus one unpublished entry to prove drafts stay hidden. One event has a start whose UTC date differs from its date in the demo region's time zone. Dates are fixed values; sample content is invented and marked as sample.

Home page
- A home-listing module (plain TypeScript) takes the entries EmDash returns and the region, and returns what the page shows: for each event the title, summary, venue name and start formatted with `Intl.DateTimeFormat` in the region's time zone and locale (date only when all-day); for each news entry the title, summary and formatted "happened at". Events are ordered by start, earliest first; news by "happened at", latest first.
- The page asks EmDash for published entries only, through EmDash's own query function for collections (`docs/PLAN.md` §4.3), never through its database.
- No filtering of past events in this ticket (that is CP-07); otherwise the fixed-date samples would disappear.
- A shared layout renders the header with the region name and sets `<html lang>`.
- Styling is minimal and readable on a phone. The real design comes with CP-07 to CP-09, which replace this list.

Documentation
- The agent guide gets the site's start command, its port variable and where the site lives. The pull request describes the one-time passkey step for a person.

## Testing Decisions

A good test here checks what a reader, editor or operator can observe (the HTML of the page, the error at start, the fields in the admin), not how EmDash or Astro are called.

Seams, from highest to lowest:

1. **The running site over HTTP** (browser check). Criteria 3, 7, 8, 9 and, with a signed-in profile, 10. This is the main seam; the factory's browser check opens the site at its configured URL.
2. **The home-listing module** (vitest, pure). Fixture entries in the shape EmDash returns plus a region go in; the listed items come out. Covers order, hidden unpublished entries if filtering is done in code, all-day events, missing optional fields, and time-zone formatting with a zone and date where the local day differs from UTC. No clock and no network.
3. **The region module** (vitest, pure). Valid configuration parses; each wrong field fails with an error that names it.
4. **The seed file** (vitest). A test reads the committed seed and asserts both collections, every field in criteria 4 and 5, the taxonomies, and the sample entries the other criteria rely on. This keeps the collection definitions from drifting without starting EmDash.

Not in this ticket: rendering `.astro` files inside vitest (it needs Astro's own test setup, which conflicts with the root's jsdom configuration), and an automated test that signs in to the admin (passkeys need a person).

Prior art: `shared/lifecycle.test.ts` and `shared/risk.test.ts` for pure-module tests; `server/planning/plan.test.ts` for tests that read committed fixture files. The dashboard's verifiable-unit framework (`src/verify`) is for the factory's React components and is not used for Astro pages in this ticket.

Site test files match the risk policy's `**/*.test.ts` pattern, so they are written by the test-writing phase and not changed by the implementer.

## Out of Scope

- The research contract package (CP-02), the content server (CP-03) and anything that writes to EmDash through its API (CP-05).
- Event and news detail pages, category and tag pages, past-event filtering, the combined home page design (CP-07 to CP-09).
- An API token for the content server; a person creates it later.
- Deployment, a production build pipeline, CI.
- Moving the factory's code into its own folder.
- Changing `factory.policy.json`. The additions `docs/PLAN.md` §7 proposes for the site (its Astro configuration, its seed) need a person.
- Automating the passkey registration.

## Further Notes

- **A person is needed twice**: to merge (the manifest and lockfile change, so the pull request is high risk) and to register the first admin passkey before criterion 10 can be checked. Passkeys are bound to the site's origin, so register on the same host and port that will be used afterwards.
- **Size**: the scaffold and lockfile will pass the policy's 20 files and 400 lines. That is expected for this ticket and already covered by the human merge.
- **Factory configuration for the browser check** (set by an operator outside this change): `FACTORY_ENV_START` is the site's start command, `FACTORY_ENV_HEALTH` is the site's home URL, and `FACTORY_BROWSER_URL` already defaults to port 4321.
- **Check against the installed EmDash version** before fixing details: the seed format (collections, taxonomies, entry status), the field type names, the query function for collections, how the seed is applied outside the setup screen, and whether EmDash needs a secret in the environment to start. If it does, the secret is read from the environment, generated locally by the person or the start command into a git-ignored file, and never committed.
- **TypeScript version**: the root uses TypeScript 7. If an Astro or EmDash tool needs an older compiler, keep it inside the site package and out of the gate; the gate stays on the root compiler.
- **Suggested wording for the ticket** (not applied): criterion 6 could read "After a person registers the admin passkey, an edit saved and published in the EmDash admin shows on the home page after a reload", and criterion 2 could name the variable: "on the port in `SITE_PORT` (default 4321)".
