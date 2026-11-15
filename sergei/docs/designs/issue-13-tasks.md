# Issue 13 tasks: CP-10 end-to-end, from research batch to published page

Solution: `docs/designs/issue-13-solution.md`. Criterion numbers below (C1 to C25) are that document's. Where this file differs from it, this file wins; every difference is listed under "Changes to the solution's criteria".

## Decisions already made (feedback), and where each is applied

| Decision | Applied in |
| --- | --- |
| The start command never fetches a token. It passes `EMDASH_TOKEN` through only when set and derives `EMDASH_URL` from the site's port. Only the end-to-end test calls the dev-bypass route, on its own throwaway site, token in memory, never printed. | Solution doc reworded (C7, C22, "EmDash token without a person"). Task 3, task 6, task 7. |
| `pnpm platform:e2e` is its own command, outside `pnpm test` and `pnpm verify`. Named in the README and `claude.md`. | Task 5, task 7. `verify` script not touched. |
| The README statement about reachable sources is enough. No switch for the source check, no reachable demonstration batch. | Task 7 (the three sentences it must hold). |
| `SITE_DATA_DIR`, default the present folder, read in one place, used by the start script and the Astro configuration, listed in the README. | Task 1, task 7. |

## What the installed code does

Read in this phase (the app was not started; the end-to-end test is the live confirmation, see task 6 step 3).

| Question | Finding |
| --- | --- |
| Dev-bypass route (`apps/site/node_modules/emdash/src/astro/routes/api/setup/dev-bypass.ts`) | `POST /_emdash/api/setup/dev-bypass?token=1` answers 403 unless `import.meta.env.DEV`. It runs migrations, applies the seed with `onConflict: "skip"`, makes the user `dev@emdash.local` (role 50, admin), marks setup complete and, with `?token`, creates a token with scopes `content:read`, `content:write`, `media:*`, `schema:*`, `admin`. The answer goes through `apiSuccess`, so the token is expected at `data.token`. |
| Is the route reachable without a login? | Yes. `middleware/auth.ts` lists `/_emdash/api/setup` as a public prefix. A `POST` there passes `checkPublicCsrf` when it carries `X-EmDash-Request: 1` or has no `Origin` header. The test sends the header, so it does not depend on what Node's `fetch` does with `Origin`. |
| May that token do what the publisher does? | By the code, yes. Scope rules: `/_emdash/api/content` and `/_emdash/api/taxonomies` need `content:read` for `GET` and `content:write` for writes; the token has both. `publish`, `unpublish` and `schedule` ask `content:publish_own` or `content:publish_any` of the user, which an admin has. |
| Home page | Lists at most `region.home.eventCount` upcoming events, soonest first (default 5). The seed has upcoming events in 2027; the fixture events are in 2030, so with the default only the earliest fixture event would be listed, and one more seed event would push it off. Decision 5 deals with this. |
| Clocks | The site and EmDash use the real clock. EmDash refuses a schedule time that is not in its future, and treats a scheduled entry as published once its time has passed (issue 12 findings). A slot in May 2030 is in EmDash's future, so the mirror is accepted and the entry stays hidden until the content server publishes it. |
| Astro configuration loading | `astro.config.mjs` is first loaded with Node's own `import`, then through Vite if that throws. Node here is 22.23, which loads a `.ts` file without TypeScript-only syntax by itself. `site-env.ts` has none. |

## Decisions

1. **A new folder `apps/platform/src/` for the start command and the end-to-end test**, with no `package.json` (it is not a workspace package; it is run from the root with `tsx` like `apps/content`). Reason: `apps/*/src` is already inside the globs of `tsconfig.json`, `vite.config.ts` (`*.test.ts`) and oxlint, so the gate covers the new code and neither configuration file changes. Alternative rejected: a root `scripts/` folder, which needs both configuration files changed.
2. **Two modules, not one.** `platform-env` (pure: an environment in, a plan out) and `supervise` (two children through an injected start function). `main.ts` only wires them. The start function is a real seam: the real adapter (`node:child_process`) and the fake of the tests both satisfy it. Alternative rejected: one script that spawns directly, which leaves C4 to C7 without a gate test.
3. **The children are the existing root scripts**: `pnpm run site:dev` and `pnpm run content:server`. Nothing about how each part starts is copied. Each child is started in its own process group and stopped by signalling the group, because `pnpm`, `tsx` and `astro` are a chain of processes and a signal to the first does not always reach the last.
4. **Port defaults stay with their owners.** `sitePort(env)` (site) is reused. The content server's port parsing moves from `main.ts` into `contentPort(env)` in `apps/content/src/config.ts`, with `DEFAULT_PORT` beside it and re-exported from `server.ts`, so the start command reads the default without loading DuckDB. `main.ts` uses `contentPort`.
5. **The end-to-end test gives the platform its own region file**: a copy of `apps/site/config/region.json` with `home: { eventCount: 50, newsCount: 50 }`, written to the test's temporary folder and passed as `REGION_CONFIG` (absolute path) to the site and to the content server's `loadTimeZone`. The time zone stays the site's. Reason: C15 must not depend on how many seed events are upcoming. Alternative rejected: assert only the earliest fixture event on the home page, which breaks when the seed gains an event.
6. **The end-to-end test starts its site through the start command** (`pnpm platform:dev` with `SITE_PORT`, `CONTENT_PORT`, `SITE_DATA_DIR`, `CONTENT_DB`, `REGION_CONFIG` set and `EMDASH_TOKEN` removed from the environment). That one start gives the real site for the pipeline and covers C1 and C5 with real processes. The content server that drives the pipeline is a second one, started in the test's process with `startServer` (settable clock, URL checker for the fixtures' hosts, the token from dev-bypass). The command's own content server stays idle; the test only asks its status. Alternative rejected: starting the site alone and the command a second time, which doubles the slowest step.
7. **`startServer` gains `checkUrl?: UrlChecker`**, used instead of the real checker when given, next to `publisher` and `now`. Two adapters (the real checker, the test's), so the seam is real.
8. **`SITE_DATA_DIR` is read by `siteDataDir(env, cwd)` in `apps/site/src/lib/site-env.ts`**, which answers an absolute path (`resolve(cwd, env.SITE_DATA_DIR || "data")`). `scripts/start.ts` and `astro.config.mjs` both call it. If the build finds that `astro.config.mjs` cannot import the `.ts` file on this machine, the fallback is: `start.ts` stays the only caller, always sets the child's `SITE_DATA_DIR` to the absolute path, and `astro.config.mjs` reads `process.env.SITE_DATA_DIR ?? "./data"`; say so in the summary.
9. **Slugs are read from EmDash**, not rebuilt: the item document gives `publication.entryId`, and `GET /_emdash/api/content/<collection>/<entryId>` with the token gives `data.item.slug`.
10. **No ADR.** Nothing here is hard to reverse: a script, a variable with a default, a test.
11. **Glossary**: three terms are introduced (*Platform*, *Start command*, *End-to-end test*); the wording is in task 7.

## Changes to the solution's criteria

- C1, C5: covered by the end-to-end test through decision 6, and by the gate with fakes.
- C4: equal ports are refused with a message that names both variables. A port in use is refused with a message that names that port's variable (`assertPortFree` gains the variable name as a parameter, default `SITE_PORT`).
- C5: the command exits 0 after SIGINT or SIGTERM once both children have ended; it exits with the child's code, or 1 when that code is 0 or the child was ended by a signal, when a child ends by itself. A child still alive `STOP_GRACE_MS` (5000) after SIGTERM is sent SIGKILL.
- C8: the test also sets `REGION_CONFIG` (decision 5).
- C15: every fixture event and both fixture articles are on the home page (possible through decision 5).
- C16: "no EmDash entry carries a marker title" is asserted more strongly as: the ids of the entries in `events` and `news` after the last run, minus the ids before the first ingest, are exactly the `publication.entryId` of the six valid items. The marker titles are still looked for on the three public pages.

## Modules and interfaces

### `apps/platform/src/platform-env.ts` (new, pure)

```ts
export type Env = Record<string, string | undefined>;
export interface ChildSpec { name: "site" | "content"; command: string; args: string[]; env: Env }
export interface PlatformPlan { sitePort: number; contentPort: number; children: [ChildSpec, ChildSpec] } // site first
export class PlatformConfigError extends Error {}
/** Throws PlatformConfigError naming the variable(s). */
export function planPlatform(env: Env): PlatformPlan;
```

- Ports: `sitePort(env)` and `contentPort(env)`; their errors are rethrown as `PlatformConfigError` with the same message. `CONTENT_PORT=0` is refused here (the content server alone still allows 0). Equal ports are refused.
- Site child: `pnpm run site:dev`, environment `{ ...env, SITE_PORT }`.
- Content child: `pnpm run content:server`, environment `{ ...env, CONTENT_PORT, EMDASH_URL }` where `EMDASH_URL` is `env.EMDASH_URL` when set and not empty, otherwise `http://127.0.0.1:<sitePort>`. `EMDASH_TOKEN` is neither added nor removed.
- No port number is written in this file.

### `apps/platform/src/supervise.ts` (new)

```ts
export interface Child { kill(signal: NodeJS.Signals): void; exited: Promise<number> } // the exit code; 1 when ended by a signal or never started
export type StartChild = (spec: ChildSpec) => Child;
export function supervise(
  specs: readonly ChildSpec[],
  deps: {
    start: StartChild;
    onSignal: (handler: (signal: "SIGINT" | "SIGTERM") => void) => void;
    after?: (ms: number, fn: () => void) => () => void; // default setTimeout, unref'd
  },
): Promise<number>; // the command's exit code
export const realStart: StartChild; // spawn, stdio inherit, detached, kill sends the signal to the process group
```

The interface is one call and one number; the ordering rules (start in order, stop the other when one ends, forward signals, escalate to SIGKILL, never print an environment) are inside. It logs nothing but one line per child end (`<name> ended with code <n>`), never a value of the environment.

### `apps/platform/src/main.ts` (new, wiring only)

`planPlatform(process.env)`, then `assertPortFree` for each port with its variable name, then `supervise(plan.children, { start: realStart, onSignal })`, then `process.exit(code)`. A `PlatformConfigError` or a port in use prints the message and exits 1 before any child starts. Prints the two addresses, nothing else.

### Changed interfaces

- `apps/site/src/lib/site-env.ts`: `siteDataDir(env, cwd): string`; `assertPortFree(port, host?, variable = "SITE_PORT")`.
- `apps/content/src/config.ts`: `DEFAULT_PORT`, `contentPort(env): number` (0 to 65535, message as today's in `main.ts`, thrown as an `Error`).
- `apps/content/src/server.ts`: `export { DEFAULT_PORT } from "./config"`; `startServer` option `checkUrl?: UrlChecker`.

## Tasks, in order

Tests first in each task. New tests go in new files; no existing test file is edited.

### 1. Site data folder

- Test `apps/site/src/lib/site-data-dir.test.ts` (node environment): `siteDataDir({}, "/x")` is `/x/data`; an empty value is the default; a relative value resolves against `cwd`; an absolute value is kept. `assertPortFree(port, host, "CONTENT_PORT")` on a port the test holds open rejects with a message containing `CONTENT_PORT`; without the third argument the message still names `SITE_PORT`.
- `site-env.ts`: add `siteDataDir`, add the parameter.
- `apps/site/scripts/start.ts`: `DATA_DIR` becomes `siteDataDir(process.env, process.cwd())`; nothing else changes (database, uploads, secrets and the seeded marker already hang off it).
- `apps/site/astro.config.mjs`: `import { siteDataDir } from "./src/lib/site-env.ts"`; the database is `file:${join(dir, "site.db")}` and the uploads folder `join(dir, "uploads")`. Update the two "must match" comments.
- The `seed` script in `apps/site/package.json` keeps its fixed folder; it is not used by the start script.

### 2. Content server: port function and URL checker option

- Test `apps/content/src/config-port.test.ts`: default 8788 from `DEFAULT_PORT`; `"0"` and `"65535"` accepted; `"abc"`, `"70000"`, `"1.5"`, `"-1"` throw with `CONTENT_PORT` in the message.
- Test `apps/content/src/server-check-url.test.ts` (seam: the content server's HTTP interface on port 0, as `server.test.ts`): start with `dbPath: ":memory:"`, the fake publisher not needed, `checkUrl` answering `{ status: 200 }`, and `now` in May 2030; register the demo brief, send the `mixed` batch, `POST /api/checks`; both items are `checked`, and the stub was called with the fixtures' source URLs.
- `config.ts`, `server.ts`, `main.ts` as under "Changed interfaces". `main.ts` behaves as before.

### 3. Start command decisions (`platform-env`)

Test `apps/platform/src/platform-env.test.ts` (node environment), seam: `planPlatform`.

- Empty environment: ports 4321 and 8788 (compared with `sitePort({})` and `DEFAULT_PORT`, not with literals written in the module); content `EMDASH_URL` is `http://127.0.0.1:4321`. (C2, C3)
- `SITE_PORT=5001`, `CONTENT_PORT=5002`: each child has its port; `EMDASH_URL` is `http://127.0.0.1:5001`. (C1, C3)
- `EMDASH_URL` set: kept. (C3)
- `SITE_PORT` or `CONTENT_PORT` of `abc`, `0`, `65536`, `1.5`: `PlatformConfigError` naming the variable. Equal ports: names both. (C4)
- Every other variable (`CONTENT_DB`, `CONTENT_SLOTS`, `REGION_CONFIG`, `CONTENT_CYCLE_INTERVAL_MS`, `CONTENT_URL_TIMEOUT_MS`, `SITE_DATA_DIR`, `EMDASH_AUTH_SECRET`) is in both children's environments unchanged. (C6)
- `EMDASH_TOKEN` set: the content child has the same value. Not set: the key is absent from both children. (C7)
- The commands are `pnpm run site:dev` and `pnpm run content:server`, site first.

### 4. Supervisor

Test `apps/platform/src/supervise.test.ts` (node environment), seam: `supervise` with a fake `start` (children that record `kill` calls and end when the test says), a fake `onSignal` and a fake `after`. No real process, no real timer.

- Both specs are started, in order. (C1)
- SIGTERM (and SIGINT): each child gets SIGTERM; when both have ended the answer is 0. (C5)
- The site child ends with 3 by itself: the content child gets SIGTERM; the answer is 3. The same with the content child first. A child that ends with 0 by itself gives 1. (C5)
- A child that ignores SIGTERM gets SIGKILL when the `after` callback fires; a child that ended in time gets none. (C5)
- A second signal while stopping does not start anything and does not throw.
- With a spec whose environment holds `EMDASH_TOKEN: "secret-value"`, nothing passed to the injected log contains `secret-value`. (C7)

Then `supervise.ts`, `main.ts`, and the root script `"platform:dev": "tsx apps/platform/src/main.ts"`.

### 5. End-to-end runner

- `apps/platform/vitest.e2e.config.ts`: `include: ["apps/platform/src/**/*.e2e.ts"]`, `environment: "node"`, `fileParallelism: false`, `testTimeout: 120_000`, `hookTimeout: 300_000`. It does not extend `vite.config.ts`.
- Root script `"platform:e2e": "vitest run --config apps/platform/vitest.e2e.config.ts"`. `test` and `verify` are not changed. The file name `platform.e2e.ts` does not match `*.test.ts`, so `pnpm test` does not collect it (C20), and it is type-checked and linted with the rest of `apps/platform/src`.

### 6. End-to-end test: `apps/platform/src/platform.e2e.ts`

Seam: the whole platform over HTTP. The test imports `startServer`, `loadSlotConfig`, `loadTimeZone` and the fixtures; it imports nothing from the site and opens no database.

Setup (`beforeAll`):

1. `mkdtemp` a folder. Write the region file of decision 5 into it. Ask the system for a free port twice (listen on 0 at 127.0.0.1, read, close): `S` and `C`.
2. Spawn `pnpm platform:dev` (detached, output captured into a buffer) with `SITE_PORT=S`, `CONTENT_PORT=C`, `SITE_DATA_DIR=<tmp>/site`, `CONTENT_DB=<tmp>/idle.duckdb`, `REGION_CONFIG=<tmp>/region.json`, `CONTENT_CYCLE_INTERVAL_MS=0`, and `EMDASH_TOKEN` and `EMDASH_URL` removed. Poll `GET http://127.0.0.1:S/` until 200, at most 240 s; on timeout, or if the command ends first, throw `The site did not answer on port S within 240 s` followed by the captured output. (C19)
3. Token: `POST http://127.0.0.1:S/_emdash/api/setup/dev-bypass?token=1` with `X-EmDash-Request: 1`; read `data.token`. If the answer is not 200 or has no token, fail with the status and the error code only. The token is held in a variable; no assertion message, log or snapshot may contain it. **This is the live confirmation of the route**; if it fails, stop and report in the summary instead of working round it.
4. `startServer({ port: 0, dbPath: "<tmp>/content.duckdb", emdash: { url: "http://127.0.0.1:S", token }, checkUrl, now: () => clock, slots: await loadSlotConfig({}, repoRoot), timeZone: await loadTimeZone({ REGION_CONFIG: "<tmp>/region.json" }, repoRoot), cycle: { intervalMs: 0 } })`.
   - `checkUrl`: `{ error: "not reachable" }` for the host `unreachable.example`, `{ status: 200 }` for any other host ending in `.example`, `{ error: "unexpected host" }` otherwise. It never calls the network.
   - `clock` starts at `2030-05-04T09:00:00Z`: after every fixture's `researchedAt`, before every fixture event, and before the 12:00 and 17:00 news slots of that day in Europe/London.

Teardown (`afterAll`, always): close the in-process server; send SIGTERM to the command's process group and wait for it to end, SIGKILL to the group after 15 s; remove the folder.

Tests, in file order (one `describe`, the tests share the state; use `describe.sequential` or plain order with one worker):

- **The start command serves both parts on the configured ports** (C1, C8): `GET /` on `S` is 200 and holds the region's name; `GET http://127.0.0.1:C/api/status` is 200 with `total: 0`. Neither `apps/site/data` nor `data/content.duckdb` is touched: compare their modification times (or absence) before setup and at the end of the file.
- **Ingest** (C10, C16, C18): `POST /api/briefs` with `demoBrief()`. Record the ids of every entry in `events` and `news` in EmDash (list route, with the token). Send each of `validBatches()` to `POST /api/batches`: every result is `accepted`. Then send each of `invalidBatches()` after marking: for each index named by an issue path `items.<n>...`, set `externalId` to `e2e-invalid-<fixture name>` and, unless the fault is the title, `title` to `E2E invalid <fixture name>`; for a fault of the batch itself (`schemaVersion`), mark both items. Expect: batch fault answers 400; otherwise the marked item is `invalid` and the other is `accepted`. Then send one batch with a copy of the `bareNews` fixture: `externalId` `e2e-unreachable`, title `E2E unreachable source`, source URL `https://unreachable.example/e2e`; it is `accepted`. `GET /api/items?limit=500` has no `externalId` starting with `e2e-invalid-`.
- **Checks and drafts** (C11, C17): `POST /api/checks`: the six valid items are `checked`, `e2e-unreachable` is `rejected` with a failure of the sources check. `POST /api/drafts`: the six are `staged` and each item document has a `publication.entryId`. `/events`, `/news` and `/` on the site hold none of the six titles.
- **Publication through a slot** (C12): `POST /api/cycle`: the four events are `published`; the two news items are `scheduled`, and `/news` still holds neither title. Set the clock to `2030-05-04T16:30:00Z`; `POST /api/cycle`: both news items are `published`. For each news item, the history has a `scheduled` entry before the `published` entry, and the `scheduled` entry's reason names its slot instant (compare with `publication.slot` read after the first run; confirm the reason's wording in `publication-cycle.ts` and match on the instant, not the sentence).
- **Published pages** (C13, C14, C15): for the Lantern evening and for "Summer ferry timetable adds evening crossings", read the slug (decision 9). `/events/<slug>` is 200 and holds the title, `The old quay` and a `<time` element whose `datetime` parses to the fixture's `startsAt` instant. `/events` holds the title and `href="/events/<slug>"`. `/news/<slug>` is 200 and holds the title and the summary; `/news` holds the title and `href="/news/<slug>"`. `/` holds all four event titles and both news titles. Compare text after decoding HTML entities (a small helper for `&#39;`, `&amp;`, `&quot;`), since titles hold apostrophes.
- **An invalid item never reaches the site** (C16, C17, C18), after the last cycle run: `GET /api/items?limit=500` has no `e2e-invalid-` id; the item `e2e-unreachable` is at `rejected`, its `publication` is null, and `POST /api/items/<id>/publish` answers 409. The EmDash entry ids now, minus those recorded before ingest, are exactly the six `publication.entryId` values. `/`, `/events` and `/news` hold no `E2E invalid`, no `E2E unreachable source` and not the 141-character title. Each valid title appears in exactly one `data-testid="event-row"` or `news-item` element of its list page.
- **Stopping the start command stops both** (C5), last: send SIGTERM to the command's process (not the group); it ends within 30 s with code 0; a connection to `S` and to `C` is then refused. The captured output does not contain the token. (C7)

Build notes:

- Confirm in `apps/site/node_modules/emdash/src/astro/routes/api/content/[collection]/index.ts` how the list route pages and whether it lists drafts by default; follow `nextCursor` if there is one.
- Run `pnpm platform:e2e` in the build phase; it is the proof for C8 to C19. It needs no network and no person. If the sandbox cannot start the site, say so in the summary with the output; do not weaken the test.
- The fixtures' dates end in 2030; nothing to do now (solution, Further Notes).

### 7. README, agent guide, glossary

- `README.md` (new, root), sections: what the content platform is (site, content server, research contract, in the glossary's words); install (`pnpm install`); run (`pnpm platform:dev`, the two addresses, how to stop); configuration table with defaults for `SITE_PORT`, `CONTENT_PORT`, `EMDASH_URL`, `EMDASH_TOKEN`, `CONTENT_DB`, `CONTENT_SLOTS`, `REGION_CONFIG`, `CONTENT_CYCLE_INTERVAL_MS`, `CONTENT_URL_TIMEOUT_MS`, `SITE_DATA_DIR`; the EmDash token (a person registers in the admin at `/_emdash/admin`, makes an API token with the Editor role and sets `EMDASH_TOKEN`; without it draft runs and the publication cycle are off; the start command never makes one); sending a batch (brief, batch, check run, draft run, cycle run or publish now, where to look; each step as a `pnpm content ...` command with its HTTP route; the three ingest answers); the three sentences about sources (checks ask each source URL; the fixture batches use invented hosts and are rejected by the check run of a locally started platform; `pnpm platform:e2e` is the way to see them published); tests (`pnpm platform:e2e`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm verify`); the note that the content server's default port 8788 is also used by the factory's browser tests and can be changed with `CONTENT_PORT`; links to `specs/content-platform.md`, `GLOSSARY.md`, `SPEC.md` and `claude.md`. Take the `content` CLI command names from `apps/content/src/cli.ts`; do not invent any.
- Test `apps/platform/src/readme.test.ts` (node environment), seam: the files as a person reads them. Every `pnpm <name>` in the README whose name is not a pnpm built-in (`install`, `exec`) is a key of `scripts` in `package.json`; every variable in the configuration table occurs in a non-test source file under `apps/`; the README names `platform:dev` and `platform:e2e`; `package.json`'s `verify` and `test` scripts do not name `platform:e2e`. (C20, C24)
- `claude.md`: two lines in Commands, `pnpm platform:dev` (site and content server together, ports from `SITE_PORT` and `CONTENT_PORT`) and `pnpm platform:e2e` (end-to-end test, starts its own site, not part of `pnpm verify`); one Layout line for `apps/platform/`.
- `GLOSSARY.md` (the edit was refused in the design phase, so the build phase adds it), under "Language", before "Research contract":
  - **Platform**: The site and the content server run together, the content server writing to that site. _Avoid_: stack, system
  - **Start command**: The one command that starts the platform and stops both parts together.
  - **End-to-end test**: The test that takes fixture batches from ingest to published pages on a platform it starts itself. _Avoid_: integration test (a test of one part against a real EmDash), browser test (the factory's)

## Files

New: `README.md`; `apps/platform/src/platform-env.ts`, `platform-env.test.ts`, `supervise.ts`, `supervise.test.ts`, `main.ts`, `platform.e2e.ts`, `readme.test.ts`; `apps/platform/vitest.e2e.config.ts`; `apps/site/src/lib/site-data-dir.test.ts`; `apps/content/src/config-port.test.ts`, `server-check-url.test.ts`.

Changed: `package.json` (two scripts); `claude.md`; `GLOSSARY.md`; `apps/site/src/lib/site-env.ts`; `apps/site/scripts/start.ts`; `apps/site/astro.config.mjs`; `apps/content/src/config.ts`, `server.ts`, `main.ts`.

Not changed: `vite.config.ts`, `tsconfig.json`, `playwright.config.ts`, `e2e/`, `factory.policy.json`, the fixtures, every existing test file.

Risk: about 23 files and more than 400 lines, and `package.json` changes, so a person merges (`factory.policy.json`).

## Criteria and where each is checked

| Criteria | Check |
| --- | --- |
| C2, C3 (address), C4, C6, C7 | `platform-env.test.ts`, `site-data-dir.test.ts`, `config-port.test.ts`, `supervise.test.ts` |
| C5 | `supervise.test.ts`; last test of `platform.e2e.ts` |
| C1, C3 (effect), C8 to C19 | `platform.e2e.ts` |
| C20, C24 | `readme.test.ts`; the gate |
| C21 to C23 | read |
| C25 | browser |
