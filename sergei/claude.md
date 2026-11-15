# Software Factory: agent guide

See `SPEC.md` for the full design. This file holds the rules every agent working in this project must follow. Keep it short; role-specific guidance belongs in `agents/<role>.md`. New rules should cite the learning IDs that motivated them (see SPEC §9).

## Commands

```sh
pnpm factory:seed --reset   # fresh dev DB (data/factory.duckdb) with a demo task + screenshots from artifacts/
pnpm factory:server         # factory API (Hono + DuckDB) on :8787, serves /api and /artifacts
pnpm dev                    # dashboard on http://localhost:5173 (proxies /api to :8787), verification at /verify
pnpm verify       # the gate: lint → typecheck → unit tests → browser tests. Must pass before any handoff.
pnpm lint         # oxlint --deny-warnings
pnpm typecheck    # tsc --noEmit
pnpm test         # vitest (jsdom): verification matrix + unit tests
pnpm e2e          # playwright (headless chromium); screenshots land in artifacts/screenshots/
pnpm site:dev     # the site (EmDash + Astro) on http://localhost:$SITE_PORT, default 4321; creates and seeds its database on first run
pnpm platform:dev # site and content server together, ports from SITE_PORT and CONTENT_PORT (see README.md)
pnpm platform:e2e # end-to-end test: starts its own site, fixture batches to published pages; not part of pnpm verify
bin/factory help  # the factory CLI (talks to the API on FACTORY_URL); add --json for machine output
```

The factory runs with no human input and never merges (`docs/INTERFACE.md` is the contract for external agents). Agents drive the factory **only through `bin/factory`**, with `FACTORY_ACTOR=agent:<name>` set, never through the database. Exit codes and what agents may do: `docs/AUTONOMOUS-OPERATION.md` §3–4.

## Layout

- `shared/`: lifecycle and API contracts (zod), used by both server and dashboard.
- `server/`: factory API. `db.ts` is the only code that writes DuckDB. `app.ts` holds the routes (tested in-process with `:memory:`).
- `src/dashboard/`: humans give tasks, review screenshots and send feedback. Components are verifiable units; pages do data fetching.
- `src/verify/`: the runtime verification framework and the specs for each unit.
- `apps/site/`: the regional site. Logic lives in `src/lib/*.ts` (under the gate); `.astro` files only place values.
- `apps/platform/`: the start command (`src/main.ts`, decisions in `platform-env.ts` and `supervise.ts`) and the end-to-end test (`src/platform.e2e.ts`, own runner config).

## Rules

1. **Every UI component or feature is a verifiable unit.** It must:
   - emit a DOM contract with `verifyAttrs({ unit: "<Id>", ...state })` on its root element;
   - have a spec in `src/verify/specs/<Id>.verify.ts` (registered in `specs/index.ts`) with a zod `propsSchema`, fixtures, and invariants;
   - include **at least one `probe: true` fixture** (an edge case). `matrix.test.ts` enforces this.
2. **Invariants read the DOM contract and the rendered DOM, never React internals.** Return `true`, or a string explaining what was observed.
3. **Don't weaken a check to make it pass.** If a fixture or invariant fails, fix the code. Changing tests or specs written by the test-writer agent is not allowed for implementers.
4. **BLOCKED ≠ FAIL.** BLOCKED means "couldn't observe" (e.g. an `act` selector didn't match). Fix the fixture, don't ignore it.
5. **Add a new kind of check as a verifier** in `src/verify/verifiers/` (one file + one line in `index.ts`), not inside components.
6. **API input is validated with the zod schemas in `shared/api.ts`.** Status changes go through `DECISION_TRANSITIONS` in `shared/lifecycle.ts`, never ad-hoc updates.
7. **Never loosen `factory.policy.json` as part of a task.** It decides what always needs a human; changing it always needs a human.
8. TypeScript is `strict` with `noUncheckedIndexedAccess`. No `any` without an `oxlint-disable` comment explaining why.

## How agents verify UI

1. Open `/verify` and call `window.__verify.manifest()` to list every unit × fixture and its route.
2. Navigate to `/verify/<unit>/<fixture>?chrome=0` (a clean mount for screenshots).
3. Wait for `body[data-verify-verdict]`, then read `window.__verify.current()` for a structured result (`verdict`, `checks`, `domSnapshot`).
4. `window.__verify.runAll()` runs the whole matrix in the browser.

## Sharing the dashboard

SSH port forwarding is disabled on the team box. To view the dashboard from a laptop, use a password-protected quick tunnel:

```sh
DASHBOARD_PASSWORD=<secret> pnpm dev     # login user: factory
cloudflared tunnel --url http://localhost:5173
```

The API listens on 127.0.0.1 only and is reached through Vite's proxy, so it is behind the same password. Never run the tunnel without `DASHBOARD_PASSWORD`.

## Environment notes

- **Headless Chromium without root.** The team box lacks Chromium's system libraries (`libnss3`, `libnspr4`, …) and there's no sudo. Either ask an admin to run `pnpm exec playwright install-deps chromium`, or run `bin/setup-browser-libs` once (downloads the Debian 12 `.deb`s with apt into a private list dir, unpacks them with `dpkg-deb -x` into `~/.local/share/factory/chromium-libs`, no maintainer scripts; idempotent) and then prefix browser commands with `bin/with-browser-libs`, e.g. `bin/with-browser-libs pnpm e2e` (it prepends that folder's lib dirs to `LD_LIBRARY_PATH`).
- Git hooks (lefthook) are deferred until this project has its own repository; the current git root is the shared team repo.
