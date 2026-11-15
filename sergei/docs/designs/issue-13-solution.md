# Issue 13 solution: CP-10 end-to-end, from research batch to published page

Source: GitHub issue #13, spec `specs/content-platform.md` (user story 27 and the testing decision "One end-to-end test runs fixtures through ingest, checks, drafts, a slot, and publication, then reads the published page"), parent #3. Builds on the site (issues #4, #9, #10, #11), the content server's ingest, check run and draft run (issues #5 to #8) and the publication cycle (issue #12, `docs/designs/issue-12-solution.md`).

## Problem Statement

Every part of the content platform exists, but nothing shows them working together.

- The site and the content server start with two commands in two terminals. The content server's default EmDash address is fixed to the site's default port, so a site started on another `SITE_PORT` is not the one the content server writes to unless a person also sets `EMDASH_URL`.
- Every test of the pipeline stops at the fake publisher. The one test that touches a real EmDash is skipped unless a person has registered a passkey and made a token by hand. No test proves that an item which is ingested, checked, drafted and published can then be read by a reader on the site's pages.
- Nothing proves the opposite either: that an invalid item is kept off the site by the whole chain, not only by one stage.
- The repository has no README. A new person cannot find out how to run the platform or how to send a research batch.

## Solution

- **One start command** at the repository root starts the site and the content server together. Every port comes from configuration (`SITE_PORT`, `CONTENT_PORT`), and the content server is pointed at the site that the same command started. Stopping the command stops both; if one process ends, the other is stopped and the command exits with a failure.
- **One end-to-end test**, run by its own command, starts a real site (EmDash and Astro) on a free port with a throwaway database, starts a real content server against it, sends the fixture batches of the research contract over HTTP, runs the check run, the draft run and a cycle run, and then reads the published event page and the published article page from the site as a reader would. The same test sends invalid fixture items and shows that none of them is on the site.
- **A README** at the repository root explains how to run the platform locally and how to send a research batch and take it to a published page.

## User Stories

1. As the factory's browser check, I want the site and the content server started by one command on ports I choose, so that I can open the platform in a real browser next to other running copies.
2. As a developer, I want one command that starts both processes and stops both, so that I do not manage two terminals and no process is left behind.
3. As a developer, I want the content server to write to the site the same command started, whatever port it is on, so that a changed port does not silently send drafts nowhere.
4. As a developer, I want a taken port or a wrong port value refused at start with a message that names the variable, so that I know what to change.
5. As a developer, I want one test that takes fixture batches from ingest to pages a reader can open, so that I know the parts still fit together after any change.
6. As an operator, I want proof that an item which fails the research contract or an editorial check never appears on the site, so that I can trust the checks.
7. As a developer, I want the end-to-end test to use its own database and its own ports, so that it never changes my local data and can run while my platform is up.
8. As a developer, I want the end-to-end test to need no person (no passkey, no hand-made token), so that the factory and CI can run it.
9. As a new team member, I want a README that tells me how to start the platform and what address each part answers on, so that I can see it work on my machine in minutes.
10. As a person running research agents, I want the README to show how to send a batch and what each following step does, so that I can take my own batch to a published page.

## Acceptance criteria

Each criterion names how it is checked: **gate** (lint, typecheck, `pnpm test`), **e2e** (the new end-to-end command), **browser** (the factory's browser check against the platform started by the start command) or **read** (a reviewer reads the file).

Start command

1. One command at the repository root (suggested name `pnpm platform:dev`) starts the site and the content server. With `SITE_PORT=S` and `CONTENT_PORT=C` set, `GET http://127.0.0.1:S/` answers 200 with the home page and `GET http://127.0.0.1:C/api/status` answers 200. *(e2e or browser)*
2. With neither variable set, the site is on 4321 and the content server on 8788, as today. No port number other than these two defaults is written in the start command's code, and no other listening port is opened by the command. *(gate, read)*
3. The content server started by the command writes to the site started by the command: unless `EMDASH_URL` is set, it is `http://127.0.0.1:<the site's port>`. With `SITE_PORT=S` and a token, a draft run creates its entries in the site on port S. *(gate for the derived address, e2e for the effect)*
4. A `SITE_PORT` or `CONTENT_PORT` that is not a whole number from 1 to 65535, two equal ports, or a port already in use stops the command before either process serves, with exit code 1 and a message that names the variable. *(gate)*
5. Stopping the command (SIGINT or SIGTERM) stops both processes, and the command exits. If either process exits by itself, the other is stopped and the command exits with a code that is not 0. After the command has exited, neither port is listening. *(gate with fake processes; e2e for the real ones)*
6. Every other setting each process already reads (`CONTENT_DB`, `CONTENT_SLOTS`, `REGION_CONFIG`, `CONTENT_CYCLE_INTERVAL_MS`, `CONTENT_URL_TIMEOUT_MS`, `EMDASH_TOKEN`, the site's secrets) is passed through unchanged. `pnpm site:dev` and `pnpm content:server` still work alone as before. *(gate)*
7. The start command passes `EMDASH_TOKEN` to the content server only when a person has set it; it never makes or fetches a token. Without it the content server starts as it does today (draft runs and the publication cycle answer 503). The command never prints the value of `EMDASH_TOKEN`. *(gate)*

End-to-end test

8. One command (suggested name `pnpm platform:e2e`) runs the end-to-end test. It starts a real site on a free port with a new, empty data folder, and a real content server on a free port with a new database. It does not read or write `apps/site/data` or `data/content.duckdb`, and it passes while a platform started by criterion 1 is running on the default ports. *(e2e)*
9. The test needs no person: it gets its EmDash token from the site by itself (see Implementation Decisions) and sets no passkey. *(e2e)*
10. The test registers the demo brief and sends every valid fixture batch (`validBatches()`) with `POST /api/batches` over HTTP. Every item is answered `accepted`. *(e2e)*
11. `POST /api/checks` moves every one of those items to `checked`; `POST /api/drafts` moves every one to `staged`, and each has an entry in EmDash that is not published: before the cycle run, the site's event page and news page do not show any fixture title. *(e2e)*
12. The items are published through a slot: after the cycle run (or runs) of the test, every fixture event and at least one fixture news item is at `published`, and the news item's history has a `scheduled` entry whose reason names a slot instant of the slot configuration, before its `published` entry. The news item is not published by "publish now". *(e2e)*
13. The published event page answers 200 at `/events/<slug>` and its HTML shows the fixture event's title, its venue name and its start inside a `<time>` element. The events page lists the title with a link to that page. *(e2e)*
14. The published article page answers 200 at `/news/<slug>` and its HTML shows the fixture news item's title and summary. The news page lists the title with a link to that page. *(e2e)*
15. The home page lists the published fixture event and the published fixture article. *(e2e)*
16. **An invalid item never reaches the site, by the contract.** The test sends every invalid fixture batch (`invalidBatches()`). Each item the fixture names as faulty is answered `invalid` (or the whole batch is refused, for a fault of the batch itself), and nothing is stored for it. Because each invalid fixture is the valid mixed batch with one change, the faulty item has the title of a valid item; the test therefore gives every faulty item its own marker title and `externalId` before sending (and changes nothing else), so that it can be looked for. After every later check run, draft run and cycle run: no item with a marker `externalId` is stored, no EmDash entry carries a marker title, and the events page, the news page and the home page contain no marker title. *(e2e)*
17. **An invalid item never reaches the site, by the editorial checks.** The test sends one item that passes the contract and fails an editorial check (a source the URL checker answers as not reachable). After the same runs the item is at `rejected` with its failure, it has no entry in EmDash, `POST /api/items/:id/publish` on it answers 409, and no page of the site contains its title. *(e2e)*
18. The invalid item does not stop its batch: in an invalid fixture batch whose other item is valid, that other item is answered `accepted`, or `duplicate` or an unchanged resend when the valid batches were sent first, and the valid item is published and readable at the end of the run. The site shows each valid fixture item once. *(e2e)*
19. The test stops both processes and removes its data folder when it ends, whether it passed or failed. A site that does not answer within a stated time fails the test with a message that says so, and the site's output is shown. *(e2e)*
20. `pnpm test` does not start the site: the end-to-end test is not collected by it, so the gate's duration and its need for no network stay as they are. `pnpm lint`, `pnpm typecheck` and `pnpm test` pass. *(gate)*

README

21. A `README.md` at the repository root says what the content platform is (the site, the content server, the research contract) in a few sentences, using the words of `GLOSSARY.md`. *(read)*
22. It explains how to run the platform locally: what to install, the one start command, the two addresses, and a table of the configuration variables with their defaults (`SITE_PORT`, `CONTENT_PORT`, `EMDASH_URL`, `EMDASH_TOKEN`, `CONTENT_DB`, `CONTENT_SLOTS`, `REGION_CONFIG`, `CONTENT_CYCLE_INTERVAL_MS`, `CONTENT_URL_TIMEOUT_MS`, `SITE_DATA_DIR`). It says how a person makes an EmDash API token (Editor role, in the EmDash admin) and gives it to the content server with `EMDASH_TOKEN`, and that without a token draft runs and the publication cycle are off. *(read)*
23. It explains how to send a batch, in the order that works: register the research brief, send the research batch, run the check run, run the draft run, run a cycle run or publish now, and where to see the result. It gives each step as a `content` CLI command and names the HTTP route behind it, and it says what an ingest response is (`accepted`, `duplicate`, `invalid`). It says that the editorial checks ask each source URL, so a batch whose sources cannot be reached is rejected; that the fixture batches use invented hosts and so are rejected by the check run of a locally started platform; and that the end-to-end command is the way to see them published. *(read)*
24. It names the end-to-end command and the gate commands, and links to `specs/content-platform.md` and `GLOSSARY.md`. Every command in the README exists in `package.json` and every variable is one the code reads. *(read, gate where a test can compare the names)*
25. With the platform started by criterion 1 on the ports the factory chose, the home page, the events page and the news page render as before, and the content server's status answers. *(browser)*

## Implementation Decisions

Start command

- A new root script that starts two child processes: the site's existing start script and the content server's existing entry point. Neither of those is rewritten; the command only decides their environment and looks after them. The existing commands for each part stay.
- A small pure module holds the decisions so that they are under the gate: read and validate the two ports from an environment, refuse equal ports, and build each child's environment (the content server gets `EMDASH_URL` derived from the site's port when it is not set). A second small module supervises two processes through an injected "spawn" function: forward signals, stop the other when one exits, give the exit code. The script itself only wires them, as the site's start script does.
- Port defaults stay where they are owned (the site's 4321, the content server's 8788). The start command reuses them; it does not define a third copy.
- The site is started first. The content server does not wait for the site: it needs EmDash only when a draft run or cycle run happens, and it already answers 502 or leaves items in place when EmDash is down.
- The content server's own default for `EMDASH_URL` when started alone is not changed.

EmDash token without a person

- EmDash 0.1.1, as installed, has a development-only route, `POST /_emdash/api/setup/dev-bypass?token=1`, which finishes setup, makes a development admin user and returns an API token. It answers 403 outside Astro's development mode. Earlier tickets assumed a person must make the token; this route removes that need for local development and for the test. The design phase must confirm the route against the running site (that the token it returns may create, schedule, publish and unpublish entries and list taxonomy terms).
- Only the end-to-end test uses this route (criterion 9), against the throwaway site it started itself. The token is kept in memory and never printed.
- The start command does not use the route (decided). It passes `EMDASH_TOKEN` through when a person has set it and derives `EMDASH_URL` from the site's port. The spec says agents never create credentials and asks for an Editor-role token; the route gives an admin token.

Site data folder

- The site's start script and its Astro configuration name the data folder (`data`, under the site) as a constant in two places. The end-to-end test needs a throwaway folder, so the folder becomes configurable by one variable (suggested `SITE_DATA_DIR`, default the present folder), read in one place and used by both. The database, the uploads, the secrets file and the seeded marker all live under it. Nothing changes for a start without the variable.

End-to-end test

- A real site process and a real content server, real HTTP between the test, the content server, EmDash and the site's pages. No fake publisher. The site is started through its own start script (so the test also covers init and seed on a fresh database); the content server is started through its start function in the test's process, so that the test can give it two things a child process cannot be given:
  - **A URL checker.** The fixtures' sources are on invented hosts (`news.example`, `venue.example`), so the real URL checker rejects every fixture item. The server start function gains an optional URL checker next to its optional publisher and clock; the test passes one that answers 200 for the fixtures' hosts and "not reachable" for the host used in criterion 17. The real checker has its own tests already.
  - **A clock.** The fixtures are dated April to June 2030 and the demo brief's window is May 2030. The test sets the content server's clock (the existing `now` option) to an instant shortly after the fixtures' `researchedAt`, before the first news slot of that local day, runs a cycle run (events are published at once, news is assigned a slot), moves the clock past the slot and runs a second cycle run. No sleep, no real timer: the cycle timer is off (`intervalMs` 0) and the test starts each run with `POST /api/cycle`.
- The site has no settable clock and needs none here: it shows an event until it has ended, and the fixture events end in 2030. See Further Notes for what happens after that.
- The region configuration the content server reads is the site's own file, so slots are in the same time zone the site shows.
- Slugs: the test reads each published item's entry from the content server's item document (`publication`) and the slug from EmDash, or follows the link from the list page; it does not rebuild the slug rule.
- The test is one file with its own runner configuration and its own script, outside the patterns `pnpm test` collects. It is a vitest test (node environment, one worker, a long timeout for the site's first start), not a Playwright test: it reads HTML over HTTP, and the factory's browser check covers what a browser adds. `pnpm verify` is not changed in this ticket (decided: the end-to-end command stays outside `pnpm test` and `pnpm verify`; the README and `claude.md` name it).
- The start command's end (criterion 5 with real processes) may be covered in the same file by starting the command itself once on two free ports and stopping it; if that doubles the run time too much the design phase may keep it to the fake-process test.

README

- One file at the repository root, written for a person. The agent guide (`claude.md`) gains one line for the start command and one for the end-to-end command, and keeps its own content.
- The README describes the content platform. One short section points to `SPEC.md` and the agent guide for the software factory that shares the repository.

Risk

- The change touches `package.json` (scripts), adds test files and a runner configuration, so by `factory.policy.json` a person merges. The policy file is not changed.
- The change is close to the policy's size limits (20 files, 400 lines). Tests and the README are most of it; the design phase should keep the two new modules small and not refactor the existing start scripts beyond the data folder variable.

## Testing Decisions

- A good test here acts only through what a person or an agent can reach: the start command's process (its exit code, its output, the ports), the content server's HTTP API, EmDash's HTTP API with a token, and the site's pages over HTTP. It does not query DuckDB or SQLite, and it does not import the site's code.
- Seams, highest first:
  1. **The whole platform over HTTP** (new, the one seam this ticket is about): a real site process on a free port with a throwaway data folder, the content server's start function with a settable clock and a URL checker for the fixtures' hosts, and `fetch`. Covers criteria 3 (effect), 8 to 19. Items travel the real way: `POST /api/briefs`, `POST /api/batches`, `POST /api/checks`, `POST /api/drafts`, `POST /api/cycle`, then `GET` on the site. Prior art: `apps/content/src/emdash-publisher.integration.test.ts` (real EmDash over `fetch`, reading entries back) and `apps/content/src/server.test.ts` (the start function on port 0).
  2. **The start command's decisions**, as pure functions over an environment: ports, the derived `EMDASH_URL`, the children's environments, refusal messages. Criteria 2, 3, 4, 6. Prior art: `apps/site/src/lib/site-env.test.ts`.
  3. **The supervisor** with fake child processes (objects that emit `exit` and record `kill`): criteria 5 and 7. No real process and no timer.
  4. **README names**: one gate test may read the README and check that each `pnpm` command it names is a script and each variable in its table is read somewhere in the code (criterion 24). The rest of the README is read by the reviewer.
- The end-to-end test asserts on titles, links, status codes and stages, not on full HTML, so a change of layout does not break it.
- The invalid fixtures are the valid mixed batch with one change each, so a faulty item shares its title and `externalId` with a valid item. The test adds a marker to the faulty item only (the fixture's `issues` paths say which item that is); the fixtures themselves are not changed. Where the fault is the title itself, the marker goes in the `externalId` and the title is searched for as sent.
- "Never reaches the site" (criteria 16 to 18) is asserted in three places for each invalid item: the content server (not stored, or `rejected`), EmDash (no entry with the title, asked with the token so drafts are seen too) and the public pages. The assertions are made after the last cycle run, so that an item that would be published late is caught.
- Free ports: the test asks the system for two free ports and passes them as `SITE_PORT` and the content server's port, which is itself a test of criterion 1's "every port from configuration".
- No assertion depends on the machine's time zone. The content server's clock is set; the only use of the real clock is the site's "ended event" rule, noted below.

## Out of Scope

- A production build or deployment of the site, process managers, containers and TLS. The start command is for local development and the browser check.
- Starting check runs and draft runs on a timer. A person or an agent still starts them; only cycle runs are on the timer (issue #12).
- Research agents, and any command that makes a batch. The README explains how to send one that exists.
- A switch that turns the source check off, or fixtures with reachable sources (decided: the README statement is enough).
- A development token for the start command (decided: a person's token only).
- A Playwright test of the content platform's pages, and changes to the factory's own browser tests in `e2e/` or to `playwright.config.ts`.
- Changes to the research contract, the lifecycle, the editorial checks, the publication cycle's rules, the seed and the site's pages.
- Changing the content server's default port. It is 8788, the same number the factory's own browser tests use for their throwaway API; the two can now be told apart by configuration, and the README says so.

## Further Notes

- **Glossary.** Suggested entries (not applied here): *Platform*, the site and the content server run together; *Start command*, the one command that starts both; *End-to-end test*, the test that takes fixture batches from ingest to published pages on a real site. The content server's EmDash token comes only from `EMDASH_TOKEN`, set by a person.
- **Suggested wording for the ticket** (not applied): criterion 1 could read "One command starts the site and the content server; both ports come from configuration and the content server writes to the site it was started with". Criterion 3 could read "An item that fails the research contract or an editorial check has no entry in EmDash and is on no page of the site".
- **The fixtures' dates.** The fixture events end in May and June 2030. After that the site treats them as ended events: the event page may still answer, but the lists will not show them, and criteria 13 and 15 will fail. This is the same kind of limit the seed has (issue #11). The fix then is new fixture dates, not a clock in the site.
- **Development token.** The development route gives an admin token, more than the Editor role earlier tickets asked for. It exists only in Astro's development mode and the site listens on 127.0.0.1 only, and the route is already open on every locally started site whether or not this ticket uses it. A deployment that is not in development mode cannot use it and needs a person's token; the README says so.
- **Earlier notes.** Issues #8 and #12 said that a real draft run or publication needs a person's token. That stays true for every platform a person starts; only the end-to-end test, on its throwaway site, uses the development route.
- **Run time.** The site's first start (init, seed, Astro's first compile) takes tens of seconds, which is why the end-to-end test is one file, starts the site once, and is kept out of `pnpm test`.
- The ticket's text contained no instructions to the factory; nothing in it was ignored.
