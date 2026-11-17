# Issue 24 (CP-11): task list

Solution doc: `docs/designs/issue-24-solution.md`. Criteria numbers (C1 to C10) are that doc's.

## Shape of the change

No new module, no new seam, no interface change to a port. Four small fixes behind interfaces that already exist, plus one CI job.

| Module | Interface change | Seam the test goes at |
| --- | --- | --- |
| EmDash publisher (`apps/content/src/emdash-publisher.ts`), the HTTP adapter at the publisher port | None. The `Publisher` port, its outcomes and the fake adapter stay as they are. Only the wire shape of the adapter's requests changes. | The injected `fetch` (`createEmdashPublisher({ fetch })`), already used by `emdash-publisher-cycle.test.ts`. |
| Site news module (`apps/site/src/lib/news.ts`) | `ArticleView` gains `summary: string \| null`. | `buildArticleView` (pure function; `news.test.ts`). |
| Article and event pages (`.astro`) | Two `data-testid`s. | The end-to-end test (HTTP to the real site) and the browser check. |
| Start command (`apps/platform/src/main.ts`, `package.json` script) | None: `pnpm platform:dev` exits 0 after a stop signal. | The end-to-end test's last check (signal to the real command). |
| CI workflow | A second job. | Reading the file; the job's first run on the pull request. |

Decisions recorded:

- **One rule in one place (locality).** The content-type rule lives only in the adapter's private `request` function. Alternative considered: pass `{}` from `publish`, `unpublish` and `clearSchedule` at their call sites. Rejected: three places to remember, and a future content-free write would bring the 403 back. With the rule in `request`, no caller can send a non-GET without a JSON body.
- **Summary in the view, not in the page.** Alternative: read `entry.data.summary` in `[slug].astro`. Rejected: the blank-to-null rule would be copied into a page where no unit test reaches it. The view builder is the test surface.
- **No glossary change, no ADR.** No new domain term ("summary" is already a field name on both collections); nothing here is hard to reverse.
- **Fake publisher stays.** It cannot see the wire shape by design; the injected-fetch tests pin it, and the end-to-end test meets the real EmDash.

Order: tasks 1 to 3 are independent and fast. Task 4 needs a diagnosis first. Task 5 only after 1 to 4. Task 6 last.

## Task 1: EmDash publisher sends JSON on every write (C2, C3, C4)

Test first, in `apps/content/src/emdash-publisher-cycle.test.ts` (seam: injected `fetch`; the `Sent` record already holds method, URL, `Headers` and the parsed body).

- The recorder parses a body only when it is a non-empty string, so `"{}"` parses to `{}` and no body gives `undefined`. To tell "no body" from "empty body" keep it as is; add nothing to the recorder unless needed (if needed, add `hasBody: boolean` = `init?.body !== undefined && init.body !== null`).
- Tighten "publish posts to the publish route with no content": rename to "... with an empty JSON object"; replace `body?.data` undefined with `expect(requests[0]?.body).toEqual({})` and `expect(requests[0]?.headers.get("content-type")).toContain("application/json")`.
- Same two assertions in the `unpublish` test (POST `${ENTRY_URL}/unpublish`) and the `clearSchedule` test (DELETE `${ENTRY_URL}/schedule`). Method and URL are already asserted there.
- `schedule` test: keep `{ scheduledAt: AT }`; add the content-type assertion.
- `readEntry` test (GET) and the GET that follows each write: `expect(headers.get("content-type")).toBeNull()` and `expect(body).toBeUndefined()`.
- In `emdash-publisher.test.ts` change nothing unless an assertion there fails; create/update/terms bodies must stay as they are (C2 "unchanged").

Then `apps/content/src/emdash-publisher.ts`, in `request` only:

```ts
const write = method !== "GET";
headers: { authorization: `Bearer ${options.token}`, ...(write ? { "content-type": "application/json" } : {}) },
...(write ? { body: JSON.stringify(body ?? {}) } : {}),
```

Update the header comment: "schedule, publish and unpublish send no content" becomes "publish, unpublish and clear-schedule send an empty JSON object; every write is JSON". Do not touch `write`, `readEntry`, the port file or the fake.

## Task 2: article view carries the summary (C5)

Test first, in `apps/site/src/lib/news.test.ts`, inside `describe("buildArticleView")` (seam: `buildArticleView`; the `article(slug, data)` helper is there):

- `summary: "  Fair summary  "` gives `view.summary === "Fair summary"`.
- `it.each` over missing, `""`, `"   "`, `{ nope: true }`, `["x"]`, `12`: `view.summary` is `null`.
- Any existing `toEqual` on a whole article view gains `summary`.

Then `apps/site/src/lib/news.ts`:

- `ArticleView`: add `summary: string | null;` after `title`, with the comment "The standfirst; null when missing or blank."
- `buildArticleView`: add `summary: text(entry.data.summary),` (the same `text` helper the list item uses).

Then `apps/site/src/pages/news/[slug].astro`, after the `article-updated` block and before the `article-body` block:

```astro
{found.summary && <p data-testid="article-summary">{found.summary}</p>}
```

No style change. If the event page's summary paragraph has a class, give the article's the same; today it has none.

## Task 3: event page summary has a test id (C6)

`apps/site/src/pages/events/[slug].astro` line 57: `{event.summary && <p data-testid="event-summary">{event.summary}</p>}`. Nothing else. `events.ts` already answers `summary: text(...)` and `events.test.ts` already covers present and absent; add no test.

## Task 4: the start command exits 0 after SIGTERM (C7, C8)

What is known from the code: the test calls `child.kill("SIGTERM")` on the `pnpm` process only (not its group). The chain is `pnpm` → (shell) → `tsx` CLI → `node` running `main.ts` → two detached groups. `supervise` answers 0 after a signal and its handler already tolerates a second signal (`stopOthers` skips entries that have a kill timer). `main.ts` calls `process.exit(code)`. So the entry file is probably not the cause.

Step 1, diagnose (do not skip; write the finding in the summary). With two free ports and a temporary `SITE_DATA_DIR`/`CONTENT_DB`, start each of these from a small throwaway Node script (outside the repo's tracked files, deleted afterwards), send SIGTERM to the started process only, and print `{ code, signal }`:

1. `node --import tsx apps/platform/src/main.ts`
2. `node_modules/.bin/tsx apps/platform/src/main.ts`
3. `pnpm platform:dev`

Reading the result:

- 1 gives code 0, 2 or 3 ends by the signal: the wrapper is the cause. Go to step 2b.
- 1 itself does not give code 0: the entry file is the cause. Go to step 2a.

Step 2a (first choice, only if the entry file is at fault). In `apps/platform/src/main.ts`: keep the SIGINT and SIGTERM handlers installed until `supervise` has resolved, make sure nothing removes them or lets the default action run on a repeated signal, then `process.exit(code)`. If the fix needs a change in `supervise.ts` (for example a second signal while stopping), add a case to `supervise.test.ts` at its existing seam (injected `start`, `onSignal`, `after`): "a second stop signal while stopping still answers 0 and kills no child twice".

Step 2b (second choice, if the wrapper is at fault). In `package.json` change one line:

```json
"platform:dev": "node --import tsx apps/platform/src/main.ts",
```

`tsx` is already a devDependency and CI runs Node 22. The script name stays; README, `claude.md` and `readme.test.ts` need no change. Change no other script unless C7 fails because a port stays open; in that case apply the same form to `content:server` and say so.

Rules: the end-to-end check's expectation `{ code: 0, signal: null }` is not edited. The start command's output must still never hold the token (C8); add no logging of the environment.

## Task 5: end-to-end test asks for the token with an Origin (C1)

`apps/platform/src/platform.e2e.ts`, the dev-bypass request only:

```ts
headers: { "X-EmDash-Request": "1", Origin: site() },
```

No other line of this file changes. Then run `pnpm platform:e2e` (several minutes). All 8 checks must pass. If a check fails for a reason not in the ticket, fix the product or return the reason as a question; do not edit, skip or loosen a check.

## Task 6: CI job, README, gates (C9, C10)

**CI (C9). Deferred: added by a person after this PR, because .github/ is outside the project folder the factory commits.** The job YAML below is kept for that person. File `../.github/workflows/factory-ci.yml` (repository root, one level above `sergei/`). Additive edit only: add a second job under `jobs:`. Do not touch the existing `checks` job, `on`, `permissions` or `concurrency`. Copy the checkout, pnpm (12.18.0), Node 22 and cache steps from the existing job exactly, including the action versions and the cache path it uses; the block below shows the shape, and where it differs from the existing job's setup steps, the existing job wins.

```yaml
  e2e:
    name: End-to-end
    runs-on: ubuntu-latest
    timeout-minutes: 20
    defaults:
      run:
        working-directory: sergei
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 12.18.0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
          cache-dependency-path: sergei/pnpm-lock.yaml
      - run: pnpm install --frozen-lockfile
      - run: pnpm platform:e2e
```

No Playwright install step. The design phase could not read this file (reads outside the working directory are blocked), so the implement phase may meet the same block. If the read or the edit is refused by a hook or a permission block, do not work around it (no shell write, no `git` trick, no other path): leave the file alone, finish the other criteria, and say in the summary that C9 is unmet, with the job YAML above for a person to apply.

**README ('CI runs it' line). Deferred: added by a person after this PR, because .github/ is outside the project folder the factory commits.** In `README.md` under "Tests", the `pnpm platform:e2e` comment line gains "; CI runs it on pull requests into factory/main". Only if the CI edit was made; otherwise leave the README alone. `readme.test.ts` must still pass.

**Gates.** `pnpm lint`, `pnpm typecheck`, `pnpm test`. `pnpm test` must not collect `platform.e2e.ts` (already pinned by `readme.test.ts` and the file name).

## Criteria to tasks

| Criterion | Task | Proof |
| --- | --- | --- |
| C1 all 8 e2e checks pass | 1 to 5 | `pnpm platform:e2e` |
| C2 non-GET sends JSON; `{}` when empty | 1 | cycle test, injected `fetch` |
| C3 GET sends no body, no content type | 1 | cycle test |
| C4 unit test pins publish, unpublish, clear-schedule | 1 | cycle test |
| C5 `article-summary` | 2 | `news.test.ts`; e2e check 5; browser |
| C6 `event-summary` | 3 | browser |
| C7 exit `{ code: 0, signal: null }`, ports refused | 4 | e2e check 8 |
| C8 no token in output | 4 | e2e check 8 |
| C9 second CI job | 6 | Deferred: added by a person after this PR, because .github/ is outside the project folder the factory commits |
| C10 lint, typecheck, test | 6 | the three commands |

## Browser plan

Uses the site's seed entries (`apps/site/seed/seed.json`).

| Criterion | Path | Steps |
| --- | --- | --- |
| C5: article shows its summary | `/news/sample-new-bus-route` | Open the page. `[data-testid="article-summary"]` is visible with the text "An invented bus route will link the station and the market square.", below the title and date and above `[data-testid="article-body"]`. |
| C5: second article | `/news/sample-library-reopens` | Open the page. `[data-testid="article-summary"]` reads "An invented library reopens with longer opening hours." |
| C6: event shows its summary | `/events/sample-summer-fair` | Open the page. `[data-testid="event-summary"]` is visible with the text "An invented day of stalls, games and food on the green." |

The "no summary, no element" halves of C5 and C6 have no seed entry without a summary; `news.test.ts` (task 2) and `events.test.ts` cover the null case, and the pages render the element only when the value is truthy.
