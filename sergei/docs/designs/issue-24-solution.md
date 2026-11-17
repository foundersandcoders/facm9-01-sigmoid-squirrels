# Issue 24 (CP-11): Make the end-to-end test pass and run it in CI

## Problem Statement

The end-to-end test (`pnpm platform:e2e`) has never passed. It is not part of `pnpm test`, so neither the factory's gate nor CI runs it, and three faults in the product went unnoticed:

- The publisher cannot publish to a real EmDash. Its writes that carry no content (publish, unpublish, clear the schedule) go out with no content type, and the site's cross-site check answers 403. Events stay `staged`/`scheduled` and nothing reaches the site. The unit tests use an injected fetch or the fake publisher, so they cannot see this.
- The news article page shows the title and body but not the summary. Readers lose the standfirst, and the end-to-end test looks for it.
- After SIGTERM, the start command (`pnpm platform:dev`) ends by the signal instead of exiting with code 0 after stopping both parts.

A fourth fault is in the test itself: it asks the site's dev-bypass route for a token with a POST that has no same-site `Origin`, so the site answers 403 and the test stops in its setup.

## Solution

- The EmDash publisher sends a JSON content type and a JSON body on every write. A write with no content sends an empty JSON object.
- The news article page shows the summary as the standfirst, between the heading block and the body. The event page already shows its summary; it gets a test id so the summary can be found the same way on both pages.
- The start command exits with code 0 after a stop signal, once both parts have stopped, when it is run the way the docs say (`pnpm platform:dev`).
- The end-to-end test sends `Origin: <site URL>` when it asks for the token.
- CI runs the end-to-end test on pull requests into `factory/main`, as a second job next to lint, typecheck and test. Deferred: added by a person after this PR, because .github/ is outside the project folder the factory commits.

## Acceptance criteria

1. `pnpm platform:e2e` passes on a clean checkout (after `pnpm install`): all 8 checks pass, with no check skipped or removed.
2. Every request the EmDash publisher sends with a method other than GET carries `content-type: application/json` and a JSON body. For publish, unpublish and clear-schedule the body is exactly `{}`. Writes that already carry content (create draft, update draft, set terms, schedule) keep their bodies unchanged.
3. GET requests from the EmDash publisher carry no body and no content type.
4. A unit test in the EmDash publisher's tests pins the request shape of criterion 2 for publish, unpublish and clear-schedule: method, URL, content type and the parsed body `{}`.
5. The news article page renders the article's summary, when it has one, in an element with `data-testid="article-summary"`, placed after the title/date and before the body. An article with no summary (or a blank one) renders no such element.
6. The event page renders the event's summary, when it has one, in an element with `data-testid="event-summary"`. An event with no summary renders no such element.
7. Sending SIGTERM to the process started by `pnpm platform:dev` stops the site and the content server (both ports refuse connections) and the process exits with `{ code: 0, signal: null }` within 30 s.
8. The start command's output never contains the EmDash token (already checked by the end-to-end test; must stay true).
9. **Deferred: added by a person after this PR, because .github/ is outside the project folder the factory commits.** The CI workflow `.github/workflows/factory-ci.yml` has a second job that runs `pnpm platform:e2e` on pull requests into `factory/main` (same triggers as the existing job). The job installs dependencies with the frozen lockfile and does not install Playwright's Chromium.
10. `pnpm lint`, `pnpm typecheck` and `pnpm test` still pass; `pnpm test` still does not collect the end-to-end test.

## User Stories

1. As an editor, I want an item the publication cycle publishes to appear on the site, so that the platform does what it says.
2. As an editor, I want unpublish and clear-schedule to work against the real EmDash too, so that archive and reschedule do not fail with 403.
3. As a reader, I want the summary at the top of a news article, so that I know what the article says before I read the body.
4. As a reader, I want the summary on the event page, so that I know what the event is.
5. As a developer, I want `pnpm platform:dev` to exit with code 0 when I stop it, so that scripts and process managers do not report a failure for a clean stop.
6. As a developer, I want the end-to-end test to pass on a clean checkout, so that a red run means a real fault.
7. As a reviewer, I want CI to run the end-to-end test on every pull request into `factory/main`, so that a break between the content server and the real EmDash is caught before merge.
8. As a maintainer, I want a unit test that pins the shape of the publisher's content-free writes, so that the 403 cannot come back without a failing fast test.

## Implementation Decisions

- **EmDash publisher.** The single request function decides the shape from the method: GET sends no body and no content type; every other method sends `content-type: application/json` and `JSON.stringify(body ?? {})`. The publisher port, its outcomes and the fake publisher do not change. The module's header comment ("send no content") is updated to say an empty JSON object is sent.
- **Note on the ticket's wording.** The ticket lists `schedule` among the writes with no body; in the code `schedule` already sends `{ scheduledAt }`, and the third content-free write is clear-schedule (DELETE). The rule "every non-GET request" covers all of them.
- **News article page.** The article view already has no `summary` field (only the list item has). Add `summary: string | null` to the article view built in the site's news module, using the same blank-to-null rule as the list item, and render it in the article page as a paragraph with `data-testid="article-summary"` between the date/updated lines and the body.
- **Event page.** The event page view already carries `summary` and the page already renders it in a bare paragraph. Add `data-testid="event-summary"` to that paragraph; nothing else changes.
- **Start command stop.** The supervisor already answers 0 after a stop signal and the entry file exits with that code, so the signal death happens in the layers around it: the test signals the `pnpm` process, which runs `tsx`, which runs the entry file. The implementer must first find which layer ends by the signal (pnpm re-raising the signal, tsx forwarding it, or the entry file not living long enough to exit itself), then fix it in the product, not by weakening the test's expectation. Candidate fixes, in order of preference:
  1. Make the entry file robust to the wrapper: keep handling SIGTERM/SIGINT until both parts have ended and exit 0 itself, and tolerate receiving the signal more than once (wrappers forward it as well as the terminal).
  2. If the wrapper chain itself turns a clean child exit into a signal death, change the `platform:dev` script so the entry file is the process that receives the signal (for example run it with `node --import tsx` instead of the `tsx` wrapper).
  The `platform:dev` script name and its documented use stay the same. The same fault may exist in the children's own chains (`pnpm run site:dev`, `pnpm run content:server`); the supervisor already tolerates a child that ends by a signal after a stop, so those need no change unless criterion 7 fails because a port stays open.
- **End-to-end test.** Only the token request changes: it adds `Origin: <site URL>`. No expectation is loosened. If a check still fails for a reason not in the ticket, the product is fixed, or the reason goes back as a question; the check is not edited to pass.
- **CI.** A second job in the existing workflow, same checkout, pnpm and Node setup as the first, `working-directory: sergei`, running `pnpm install --frozen-lockfile` then `pnpm platform:e2e`. Timeout 20 minutes (the test allows 240 s for the site to start and 120 s per check). No Playwright install step. The workflow file sits at the repository root, one level above this package (`sergei/`).
- **Docs.** Deferred: added by a person after this PR, because .github/ is outside the project folder the factory commits. (The README's line that says how to run the end-to-end test says that CI runs it, once the CI job exists; no other doc changes.)

## Testing Decisions

A good test here checks what an outside caller sees: the HTTP request the publisher sends, the HTML the page returns, the exit of the command. None checks private helpers.

- **Publisher request shape (unit).** Seam: the injected `fetch` in the EmDash publisher's cycle tests, which already records method, URL, headers and parsed body. Add assertions for publish, unpublish and clear-schedule: content type contains `application/json` and the body parses to `{}`. Add one for a GET (read entry): no content type, no body. Prior art: `emdash-publisher-cycle.test.ts` and `emdash-publisher.test.ts`. The existing "publish ... with no content" test's name and assertion stay valid (`body.data` undefined) but should be tightened to the exact `{}`.
- **Article summary (unit).** Seam: the article view builder in the site's news module. Tests: a summary is trimmed and returned; missing, blank or non-string summary gives `null`. Prior art: `news.test.ts`, and the event page's "shows the summary when present" test in `events.test.ts`.
- **Page rendering.** Seam: the end-to-end test, which already fetches the article page and expects the fixture's summary text. No new browser test is needed; the browser check of this ticket looks at the article and event pages.
- **Start command stop.** Seam: the end-to-end test's last check (signal to the real `pnpm platform:dev`, expects `{ code: 0, signal: null }` and both ports refused). The supervisor's unit tests (`supervise.test.ts`) already cover "0 after a stop signal"; add a unit case only if the fix changes the supervisor (for example a second signal while stopping).
- **Whole path.** `pnpm platform:e2e` is the acceptance test for criteria 1, 7 and 8, and the only test that meets the real EmDash. It takes several minutes and stays out of `pnpm test`.
- **CI job.** Checked by reading the workflow and by the job's first run on the pull request.

## Out of Scope

- Adding the end-to-end test to `pnpm test` or to the factory's local gate.
- Changing the publisher port, the fake publisher, the publication cycle or the lifecycle.
- Restyling the article or event pages beyond showing the summary.
- Other EmDash API faults not named in the ticket (the dev-bypass route, authentication, CSRF settings of the site). The site's cross-site check stays on.
- Showing the summary in other places; the lists and the home page already show it.
- Running the Playwright browser tests in CI.

## Further Notes

- The CI workflow is at the repository root, outside this package's folder (`sergei/`), and `.github/**` is in the risk policy's always-human list, so the pull request will be `risk:high`. So will the changes to `*.test.ts` files and, if the script changes, `package.json`.
- The summary text appears nowhere else in the article page's HTML, so the end-to-end check for the summary can only pass through criterion 5.
- The ticket's fixes 1 and 2 are marked "checked" by its author; the stop fault (4) has no confirmed cause and carries the most uncertainty in this ticket.
- Suggested wording for the ticket's second criterion: "The EmDash publisher sends a JSON content type and a JSON body on every non-GET request; publish, unpublish and clear-schedule send an empty JSON object; a unit test pins the request shape."
