# Software Factory: Build Spec

> As of 2026-11-06 · Reference implementation: branch `sergei/software-factory`, [PR #2](https://github.com/foundersandcoders/facm9-team-2/pull/2), folder `sergei/`
>
> This document describes what has been **built**, how it works, what was learned building it, and how to adapt it into an existing monorepo. The design rationale and future milestones live in `SPEC.md` in the same folder.

## Contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [Task lifecycle](#3-task-lifecycle)
4. [Autonomy and the risk policy](#4-autonomy-and-the-risk-policy)
5. [Data model](#5-data-model)
6. [API reference](#6-api-reference)
7. [Runtime verification framework](#7-runtime-verification-framework)
8. [Browser test runs](#8-browser-test-runs)
9. [Dashboard](#9-dashboard)
10. [Quality gates and tooling](#10-quality-gates-and-tooling)
11. [Security and remote access](#11-security-and-remote-access)
12. [Testing strategy and evidence](#12-testing-strategy-and-evidence)
13. [Lessons learned and gotchas](#13-lessons-learned-and-gotchas)
14. [Adapting this to an existing monorepo](#14-adapting-this-to-an-existing-monorepo)
15. [Not built yet](#15-not-built-yet)
16. [Configuration reference](#16-configuration-reference)

---

## 1. Overview

The software factory is a pipeline in which specialised AI agents take a task from idea to shipped code, and **every stage ends in a check a machine can run**. What exists today is the foundation: the task system, a review dashboard, runtime verification, browser test runs from the dashboard, pipeline progress views, and per-task autonomy settings. The orchestrator and the agents themselves are the next milestone.

The reference implementation is a TypeScript web app plus a small API server: about 55 source files, **125 unit/API tests** and **7 browser tests**, all run by one command, `pnpm verify`.

### Principles

1. **Deterministic orchestration.** The orchestrator is plain code, not an LLM. Agents do the creative work; code enforces the rules.
2. **Typed contracts.** Every API request and (later) every agent input/output is a zod schema, validated at the boundary.
3. **Checks, not judgement calls.** A task moves forward only when its stage's check passes. Failures loop back with a retry budget, then go to a human.
4. **Separation of duties.** Test writers don't implement, implementers can't edit locked tests, reviewers are read-only.
5. **Prefer a check over prose.** A recurring learning becomes a lint rule, test or type where possible; `CLAUDE.md` is the fallback.
6. **Whatever judges the work is protected.** Tests, verification code, build/lint config and the autonomy policy always need a human to change.
7. **Everything is testable**, including the factory itself (fake runners, in-memory DB, fixtures that must fail).

### Status

| Area | Status |
| --- | --- |
| Spec, tooling, `pnpm verify` gate | Built |
| Runtime verification framework | Built |
| Task API + DuckDB storage | Built |
| Review dashboard (tasks, screenshots, feedback) | Built |
| Browser test runs from the dashboard (video, trace, screenshots) | Built |
| Pipeline progress views | Built |
| Per-task autonomy + risk policy | Built (stored, shown and audited; not yet acted on) |
| Password login + remote access via tunnel | Built |
| Orchestrator, agents, merge queue | Not built |
| Staging deploys, retro and curator loop | Not built |

---

## 2. Architecture

One API process owns all state and is the **only writer** to DuckDB. Everything else (the dashboard today, the orchestrator later) talks to it over HTTP. The dashboard is a Vite + React app that proxies `/api` and `/artifacts` to the API, so one port and one password cover the whole system.

```mermaid
flowchart LR
    Human(["👤 Human<br/>(browser, local or via tunnel)"])

    subgraph Box["Dev box"]
        direction LR
        Vite["Vite dev server :5199<br/>dashboard + /verify harness<br/>Basic auth (optional)"]
        API["Factory API :8787<br/>Hono, 127.0.0.1 only"]
        DB[("DuckDB<br/>data/factory.duckdb")]
        Runner["Test runner<br/>child process: playwright test"]
        Store[/"artifacts/<br/>screenshots · videos · traces · reports"/]
        Policy[["factory.policy.json"]]
    end

    Orch["Orchestrator + agents<br/>(not built)"]

    Human -- "HTTPS" --> Vite
    Vite -- "proxy /api, /artifacts" --> API
    API -- "only writer" --> DB
    API -- "POST /api/runs" --> Runner
    Runner -- "writes" --> Store
    API -- "serves /artifacts" --> Store
    Policy -- "validated at startup" --> API
    Orch -. "HTTP (planned)" .-> API
```

| Component | Code | Responsibility |
| --- | --- | --- |
| Shared contracts | `shared/` | Lifecycle, pipeline stages, autonomy modes, zod API schemas, risk classifier. Imported by server and dashboard. |
| Factory API | `server/app.ts`, `server/index.ts` | Hono routes; validates every input; binds to `127.0.0.1` only. `createApp(db, {runner, policy})` is pure, so it is tested in-process. |
| Storage | `server/db.ts` | DuckDB schema, queries, transactions, in-place migrations. The only code that writes the database. |
| Test runner | `server/runner.ts`, `server/report.ts` | Runs the Playwright suite as a child process, parses its JSON report, attaches screenshots to tasks. |
| Seed | `server/seed.ts` | Demo data for dev and e2e (stand-in for the orchestrator). |
| Login | `server/basic-auth.ts` | Vite plugin adding HTTP Basic auth when `DASHBOARD_PASSWORD` is set. |
| Dashboard | `src/dashboard/` | Tasks, screenshot review, feedback, autonomy, test runs, pipeline views. Components are verifiable units; pages fetch data. |
| Verification framework | `src/verify/` | DOM contracts, fixtures, invariants, pluggable verifiers, `window.__verify`, `/verify` routes. |
| Artifact store | `artifacts/` (gitignored) | Screenshots, videos, traces, reports, run logs. |
| Orchestrator + agents | not built | Will read tasks from the API, dispatch agents into git worktrees, run checks, move tasks. |

**Stack:** TypeScript 7.0 (Microsoft's Go-native compiler, `strict` + `noUncheckedIndexedAccess`), React 19, Vite 8, Hono 4 (`@hono/node-server`), DuckDB (`@duckdb/node-api` 2.0), zod 4, Vitest 5 (jsdom), Playwright 1.64 (headless Chromium), Oxlint 1.91, pnpm 12, tsx.

### Repository layout

```
sergei/
├── SPEC.md                    design + roadmap (§15: autonomy & staging)
├── claude.md                  rules every agent follows in this project
├── factory.policy.json        what always needs a human
├── package.json               scripts: dev, verify, factory:server, factory:seed …
├── vite.config.ts             Vite + Vitest config, /api proxy, basic-auth plugin
├── playwright.config.ts       e2e config: throwaway API + preview build, video/trace switches
├── tsconfig.json  .oxlintrc.json  .gitignore
├── shared/                    lifecycle.ts, api.ts, risk.ts (+ tests)
├── server/                    app.ts, db.ts, runner.ts, report.ts, basic-auth.ts, index.ts, seed.ts (+ tests)
├── src/
│   ├── App.tsx, main.tsx, styles.css
│   ├── dashboard/             api.ts, usePolling.ts, components/, pages/
│   └── verify/                core/, verifiers/, specs/, harness/, matrix.test.ts
└── e2e/                       *.spec.ts, fixtures/ (fake-playwright.mjs, fixture screenshots)
```

---

## 3. Task lifecycle

A task moves through **12 stages in a fixed order**. Two are human decisions; `escalated` sits outside the line for when retries or budget run out. Stages, actors and transitions are defined once in `shared/lifecycle.ts` and used by both server and dashboard.

```mermaid
flowchart LR
    A[Backlog] --> B[Scoping<br/>agent]
    B --> C{{"Scope review<br/>👤"}}
    C -- approve --> D[Design<br/>agent]
    C -- request changes --> B
    D --> E[Tests<br/>agent]
    E --> F[Implement<br/>agent]
    F --> G[Review<br/>agent]
    G --> H[Browser check<br/>agent]
    H --> I{{"Merge review<br/>👤"}}
    I -- approve --> J[Merge queue]
    I -- request changes --> F
    J --> K[Retro<br/>agent]
    K --> L([Done])
    X{{"Escalated 👤"}} -- approve / request changes --> A
```

| # | Status | Label | Actor | What happens |
| --- | --- | --- | --- | --- |
| 1 | `backlog` | Backlog | factory | Waiting for the orchestrator |
| 2 | `scoping` | Scoping | agent | Writes testable acceptance criteria |
| 3 | `awaiting_scope_approval` | Scope review | human | Approve scope or request changes |
| 4 | `design` | Design | agent | Types, file plan, test plan |
| 5 | `test_writing` | Tests | agent | Failing tests, then locked |
| 6 | `implementing` | Implement | agent | Codes until `pnpm verify` passes |
| 7 | `reviewing` | Review | agent | Correctness, security, simplicity |
| 8 | `browser_verifying` | Browser check | agent | Playwright run + screenshots |
| 9 | `awaiting_merge_approval` | Merge review | human | Review screenshots, approve or request changes |
| 10 | `merge_queue` | Merge | factory | Rebase, re-run `pnpm verify`, merge |
| 11 | `retro` | Retro | agent | Records learnings |
| 12 | `done` | Done | factory | Shipped |
| – | `escalated` | Escalated | human | Re-scope or retry |

**Human decisions** are the only status changes the API makes today (`DECISION_TRANSITIONS`):

| Decision | From scope review | From merge review | From escalated |
| --- | --- | --- | --- |
| Approve | → design | → merge queue | → backlog |
| Request changes (comment required) | → scoping | → implementing | → backlog |
| Comment | no change | no change | no change |

- Any other decision/status pair is refused with **409** and changes nothing.
- Every **request changes** is also saved as a `human_feedback` **learning**, which seeds the improvement loop.
- Feedback can target one screenshot (`artifactId`); the API refuses a screenshot that belongs to another task.
- `pipelinePosition(status, autonomy)` returns the current stage, index, total and next stage for the progress views.

---

## 4. Autonomy and the risk policy

Autonomy is **chosen per task**, defaults to supervised, and a fully autonomous task **falls back to a human sign-off whenever its change is high risk**.

| Mode | Scope review | After browser verification | Ships to staging | Stages shown |
| --- | --- | --- | --- | --- |
| `supervised` (default) | Human | Human signs off | After sign-off | 12 |
| `signoff` | Automatic | Human signs off once ("Sign-off") | After sign-off | 11 |
| `autonomous` | Automatic | Automatic, unless high risk | On its own | 10 |

- `humanGates(mode)` lists the human stages a mode stops at.
- `pipelineFor(mode, current)` removes skipped gates, but keeps one the task is already sitting in (mode changed mid-flight).
- `effectiveAutonomy(mode, risk)` downgrades `autonomous` → `signoff` when risk is `high`.
- Set on the new-task form or task page (`PUT /api/tasks/:id/autonomy`). Every change writes an `autonomy_changed` event, shown in the task history.

### Risk check (`shared/risk.ts`)

Deterministic, no LLM. A change (`FileChange[]`: path, status, lines added/removed) is **high risk** if any of these holds:

1. A changed path matches a pattern in `factory.policy.json` → `alwaysHuman`.
2. A test file is deleted (`*.test.*`, `*.spec.*`, `*.verify.*`, `e2e/`, `__tests__/`).
3. More than `maxChangedFiles` (20) files, or more than `maxChangedLines` (400) lines.

The result carries human-readable reasons, e.g. `"Changes the verification framework or specs: src/verify/specs/TaskTable.verify.ts"`.

**Starter `alwaysHuman` rules (17):**

| Pattern | Reason |
| --- | --- |
| `factory.policy.json` | Changes the autonomy policy itself |
| `e2e/**` | Changes the browser tests that judge the work |
| `src/verify/**` | Changes the verification framework or specs |
| `**/*.test.ts` | Changes unit tests |
| `playwright.config.ts` | Changes how browser verification runs |
| `vite.config.ts` | Changes build, test or proxy configuration |
| `.oxlintrc.json` | Changes lint rules |
| `tsconfig.json` | Changes type-checking rules |
| `package.json` | Adds or changes dependencies or scripts |
| `pnpm-lock.yaml` | Changes installed dependencies |
| `server/basic-auth.ts`, `**/auth/**` | Touches authentication |
| `**/payments/**` | Touches payments |
| `**/migrations/**` | Changes the database schema |
| `server/db.ts` | Changes the factory's database schema or queries |
| `**/.env*` | Touches secrets or environment configuration |
| `.github/**` | Changes CI or deployment |

Globs support `**`, `*` and `?`; `*` and `?` never cross a `/`. The server **validates the policy with zod at startup and refuses to start if it is invalid**, so a typo can never silently loosen what needs a human.

---

## 5. Data model

DuckDB, one file (`data/factory.duckdb`, or `:memory:` in tests). DuckDB allows **one read-write process per file**, which matches the design: the API is the only writer.

| Table | Key columns | Notes |
| --- | --- | --- |
| `tasks` | `id`, `title`, `description`, `status`, `autonomy`, `acceptance_criteria` JSON, `file_plan` JSON, `locked_files` JSON, `created_at`, `updated_at` | JSON columns reserved for agents |
| `events` | `id` (sequence), `task_id`, `ts`, `type`, `payload` JSON | Add-only audit log |
| `artifacts` | `id`, `task_id`, `attempt_id`, `kind` (screenshot/trace/diff/report), `path` (relative to artifact root), `label` | |
| `feedback` | `id`, `task_id`, `decision`, `comment`, `artifact_id` | Human decisions |
| `test_runs` | `id`, `task_id`, `status` (running/passed/failed/error), `started_at`, `ended_at`, `exit_code`, `summary` JSON, `results` JSON, `report_path` | |
| `learnings` | `id`, `source_task_id`, `source`, `category`, `summary`, `evidence` JSON, `status` (open/promoted/rejected/obsolete), `promoted_to` | Fed by "request changes" today |

**Event types:** `task_created`, `artifact_added`, `human_feedback`, `status_changed` (`{from, to, by}`), `autonomy_changed`, `test_run_started`, `test_run_finished`.

### Rules that matter

- **One connection, serialised access.** All requests share one DuckDB connection. Without care, statements from concurrent requests interleave with each other's transactions (`cannot start a transaction within a transaction`, or a rollback undoing someone else's insert). `FactoryDb` queues every statement; a transaction holds the queue until it commits, and statements inside it (tracked with `AsyncLocalStorage`) run straight through.
- **Migrations in place.** The schema is `CREATE TABLE IF NOT EXISTS` plus `ALTER TABLE … ADD COLUMN IF NOT EXISTS` (e.g. `autonomy` with default `'supervised'`). Tested against a database file created with the old schema.
- **Timestamps** are returned as second-precision ISO strings via `SELECT * REPLACE (strftime(...) AS created_at)`. A plain `SELECT *, strftime(...) AS created_at` produces two `created_at` columns and the raw one wins.
- **Interrupted runs:** on startup, any `test_runs` row still `running` is marked `error` (the process that owned it is gone).

---

## 6. API reference

All routes are under `/api` and accept/return JSON. Inputs are validated with the zod schemas in `shared/api.ts`; errors are `{ "error": "<message>" }`.

| Method | Path | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/tasks` | – | `200 TaskSummary[]` (newest first) | |
| POST | `/api/tasks` | `{title, description?, autonomy?}` | `201 Task` (status `backlog`) | `400` blank/too long |
| GET | `/api/tasks/:id` | – | `200 {task, artifacts, feedback, events}` | `404` |
| PUT | `/api/tasks/:id/autonomy` | `{autonomy}` | `200 Task` | `400`, `404` |
| POST | `/api/tasks/:id/artifacts` | `{kind, path, label?}` | `201 Artifact` | `400` path outside artifact root, `404` |
| POST | `/api/tasks/:id/feedback` | `{decision, comment?, artifactId?}` | `201 {feedback, task}` | `400` no comment / foreign screenshot, `404`, `409` decision not allowed in this status |
| GET | `/api/learnings` | – | `200 Learning[]` | |
| GET | `/api/policy` | – | `200 RiskPolicy` | `404` none loaded |
| GET | `/api/runs` | – | `200 TestRun[]` (newest first, max 50) | |
| POST | `/api/runs` | `{taskId?}` | `202 TestRun` (status `running`) | `404` task, `409 {runningId}` busy, `503` runner disabled |
| GET | `/api/runs/:id` | – | `200 {run, results, log}` (log = last 64 KB) | `404` |
| GET | `/artifacts/*` | – | static files from the artifact root | |

**Artifact paths** must be relative and stay inside the artifact root (`../x`, `/etc/passwd` and `a/../../x` are refused). URLs are built per segment with `encodeURIComponent`.

---

## 7. Runtime verification framework

Adapted from Anthropic's [How We Claude Code](https://github.com/anthropics/cwc-workshops/tree/main/how-we-claude-code) workshop (phase 3, Apache-2.0). The idea: **verification is observing the running UI**, and every component is built so an agent (or CI, or a human) can observe it reliably.

```mermaid
flowchart LR
    Spec["Spec file<br/>&lt;Unit&gt;.verify.ts<br/>schema · fixtures · invariants"] --> Registry
    Verifiers["Verifiers<br/>schema · invariants · dom-contract · a11y"] --> Registry
    Registry --> Runner["Runner<br/>mount → act → verify → verdict"]
    Runner --> CI["Vitest matrix (jsdom)<br/>pnpm test"]
    Runner --> Handle["window.__verify<br/>manifest · current · runAll"]
    Runner --> Dash["/verify dashboard"]
    Handle --> PW["Playwright / browser agent<br/>/verify/:unit/:fixture?chrome=0"]
    PW --> Shots[/"Screenshots + verdicts"/]
```

### Building blocks

| Concept | What it is | Where |
| --- | --- | --- |
| **DOM contract** | Each component's root emits `data-verify-*` attributes describing its state, e.g. `data-verify-unit="TaskTable" data-verify-count="4" data-verify-awaiting="2"`. Checks read these, never React internals, so refactors don't break verification. | `verifyAttrs()` in `core/contract.ts` |
| **Verifiable unit** | `{id, kind, render(props), propsSchema, fixtures, invariants, verifiers?}` registered from a spec file. | `src/verify/specs/<Unit>.verify.ts` |
| **Fixture** | A named, reproducible state: props + optional `act` steps (`type`, `click`, `wait`). | in the spec |
| **Probe** | A fixture marked `probe: true`: an edge case (empty, whitespace, error, long text). **Every unit must have at least one**; the matrix test enforces it. | in the spec |
| **Invariant** | A predicate over the rendered DOM + contract that must hold for every fixture (or `onlyFixtures`). Returns `true`, or a string explaining what was observed. | in the spec |
| **Verifier** | Pluggable check run on every mounted fixture: `schema` (props match zod), `invariants`, `dom-contract` (contract present and names the unit), `a11y` (buttons named, inputs labelled, images have alt). New kind of check = one file. | `src/verify/verifiers/` |
| **Verdict** | `PASS`, `FAIL` (observed and wrong), `BLOCKED` (couldn't observe, e.g. an `act` selector matched nothing), `SKIP` (no fixtures). A throwing verifier becomes a failed check, never swallowed. | `core/runner.ts` |

### One code path, three consumers

- **CI:** `src/verify/matrix.test.ts` runs every unit × fixture in jsdom (`pnpm test`).
- **Agents / Playwright:** `window.__verify.manifest()` lists every unit × fixture and its route; `/verify/<unit>/<fixture>?chrome=0` mounts one in isolation; wait for `body[data-verify-verdict]`, then `window.__verify.current()` returns `{verdict, checks, domSnapshot}`. `window.__verify.runAll()` runs the whole matrix in the browser.
- **Humans:** `/verify` lists everything with a "Run all" button.

### Example spec (abridged)

```ts
registerUnit<NewTaskFormProps>({
  id: "NewTaskForm",
  kind: "component",
  render: (props) => createElement(NewTaskForm, props),
  propsSchema: z.object({ onCreate: z.function(), error: z.string().nullish() }),
  fixtures: [
    { id: "empty", description: "Nothing typed; Add is disabled.", props: { onCreate: record } },
    {
      id: "whitespace-submit", probe: true,
      description: "Probe: a whitespace-only title can't be submitted.",
      props: { onCreate: record },
      act: async (ctx) => { await ctx.type("#task-title", "   "); await ctx.click("button[type=submit]"); },
    },
  ],
  invariants: [
    {
      id: "submit-disabled-iff-cannot-submit",
      description: "Add button is disabled if and only if the form can't submit",
      check: ({ root, contract }) => {
        const btn = root.querySelector<HTMLButtonElement>("button[type=submit]");
        return btn?.disabled === (contract["can-submit"] !== "true") || `disabled=${btn?.disabled}`;
      },
    },
  ],
});
```

**Evidence it works:** planting a bug (allowing whitespace-only tasks) made the `whitespace-submit` probe fail with a precise message; a deliberately lying contract makes the runner return `FAIL`; a missing selector returns `BLOCKED`.

---

## 8. Browser test runs

The Playwright suite can be started from the dashboard (or by the orchestrator through `POST /api/runs`). Runs record **a video and a trace of every test**, so a remote reviewer can watch each session afterwards.

```mermaid
sequenceDiagram
    participant U as Dashboard
    participant A as Factory API
    participant R as TestRunner
    participant P as playwright test (child)
    U->>A: POST /api/runs {taskId?}
    A->>R: start(taskId)  (409 if busy)
    R->>A: createRun → status running
    A-->>U: 202 {run}
    R->>P: spawn with ARTIFACT_DIR=artifacts/runs/<id>, PW_VIDEO=on, PW_TRACE=on
    P-->>R: stdout/stderr → output.log
    loop every second while running
        U->>A: GET /api/runs/<id>
        A-->>U: {run, log tail}
    end
    P-->>R: exit code + e2e-report.json + HTML report
    R->>R: parseReport → results, summary
    R->>A: attach screenshots to task (if taskId)
    R->>A: finishRun → passed / failed / error
    U->>A: GET /api/runs/<id>
    A-->>U: results with video, screenshots, trace links
```

- **One run at a time.** The suite starts its own servers on fixed ports, so concurrent runs would collide. The slot is claimed **before any `await`**, so two simultaneous starts can't both succeed (tested).
- **Outcome:** `passed` = exit 0 and no failures; `failed` = report shows failures; `error` = no parseable report (crash, missing binary). The log is kept in every case.
- **Report parsing** (`server/report.ts`): flattens nested `describe` titles, maps `expected/unexpected/flaky/skipped` → `passed/failed/flaky/skipped`, classifies attachments (image → screenshot, video → video, `trace` → trace), **drops any attachment path outside the artifact root**, strips ANSI colour codes from errors.
- **Per run on disk:** `artifacts/runs/<id>/output.log`, `e2e-report.json`, `playwright-report/index.html` (includes Playwright's trace viewer), `test-results/**/video.webm` and `trace.zip`, `screenshots/*.png`.
- **Polling, not server-sent events.** Plain polling works through any proxy or tunnel without depending on streaming support along the way.
- **Fake runner for tests:** `FACTORY_TEST_COMMAND="node e2e/fixtures/fake-playwright.mjs"` writes a Playwright-shaped report (`FAKE_OUTCOME=pass|fail|crash`, `FAKE_DELAY_MS`). The e2e suite uses it because running the real suite from inside itself would fight over ports.
- **Video/trace switches:** `playwright.config.ts` reads `PW_VIDEO` / `PW_TRACE` (default `retain-on-failure`; dashboard runs set `on`).

Verified end to end: a real run started through the password-protected proxy passed 6/6 with a video, trace and screenshot per test; videos are served as `video/webm`, and media without the password gets 401.

---

## 9. Dashboard

Pages fetch data; **components are verifiable units** with their own specs and probes.

| Route | Page | What it shows |
| --- | --- | --- |
| `/` | `HomePage` | New-task form (with autonomy), pipeline overview (tasks per stage, how many need you), task table with progress bars |
| `/tasks/:id` | `TaskPage` | Pipeline progress (stage N of M, who acts, what's next), screenshot gallery, autonomy picker with the always-needs-a-human list, feedback panel, history, "Run browser tests" |
| `/runs` | `RunsPage` | Run list + "Run browser tests" |
| `/runs/:id` | `RunPage` | Live log while running; then per-test results (failures first) with video, screenshots, trace / report link |
| `/verify`, `/verify/:unit/:fixture` | harness | Verification dashboard and isolated fixture mounts |

| Component (unit) | Contract highlights | Probes |
| --- | --- | --- |
| `TaskTable` | `count`, `awaiting` | empty; long title + id needing URL encoding |
| `NewTaskForm` | `can-submit`, `submitting`, `has-error`, `autonomy` | whitespace submit; server error |
| `ScreenshotGallery` | `count`, `selected` | deselect; no screenshots; non-screenshots ignored + missing label |
| `FeedbackPanel` | `status`, `awaiting`, `has-comment`, `artifact` | not awaiting (no Approve); whitespace comment; no screenshots; server error |
| `PipelineProgress` | `status`, `autonomy`, `step`, `total`, `actor`, `next` | first stage; last stage; escalated; mode changed mid-flight |
| `PipelineOverview` | `total`, `in-flight`, `awaiting`, `done`, `escalated` | empty; escalated column |
| `RunTable` | `count`, `running` | empty; crashed run without summary |
| `RunResults` | `count`, `failed`, `videos` | empty; trace without report |
| `AutonomyPicker` | `value`, `rules` | disabled; autonomous without a policy |

**UI details worth copying:**

- **Optimistic autonomy change:** the radio moves immediately on click and rolls back with an error if saving fails (a browser test caught the original version waiting for the server).
- **Prop-to-state sync without effects:** `FeedbackPanel` follows the gallery's selection with React's "adjust state during render" pattern (the linter rejects `setState` in an effect).
- **No emoji in the UI:** headless Chromium on the server has no emoji font, so screenshots showed empty boxes. Plain symbols (✓ ✕ ! –) render everywhere.

---

## 10. Quality gates and tooling

One command is the source of truth for "is this green?", used by humans, CI and (later) the orchestrator:

```sh
pnpm verify   # = pnpm lint && pnpm typecheck && pnpm test && pnpm e2e
```

| Step | Tool | Config |
| --- | --- | --- |
| Lint | Oxlint `--deny-warnings` | `.oxlintrc.json`: plugins typescript, react, import, vitest; `correctness` = error, `suspicious` = warn (warnings fail the gate). Off: `react/react-in-jsx-scope`. Allowed: `__verify` underscore, side-effect imports for CSS / registries. |
| Type check | `tsc --noEmit` (TypeScript 7.0 native) | `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals/Parameters`. ~0.66 s on this project. |
| Unit / API | Vitest 5 | jsdom by default; `// @vitest-environment node` for server tests. Includes `src/**`, `server/**`, `shared/**`. |
| Browser | Playwright 1.64, headless Chromium | Starts its own seeded API on :8788 (DB under `artifacts/e2e/`) + a production preview on :4173; one worker (shared DB); JSON + HTML reporters into `ARTIFACT_DIR`. |

**Lint findings that were real bugs or smells:** reassigning a variable inside an async effect (`react/immutability`), `setState` inside an effect, an effect depending on a value it never read, and `toThrow()` without the expected message.

### tsrs evaluation

[tsrs](https://github.com/oxc-project/tsrs) (a Rust port of the TypeScript 7 checker) was trialled from a scratch folder, not added to the project:

| Checker | Time on this project |
| --- | --- |
| `tsc` 7.0.2 | ~0.66 s |
| `tsrs` 0.18 | ~0.16 s |
| `tsrs --fast` | ~0.06 s |

Both reported the same 5 planted errors with identical messages, but exit codes differ (1 vs 2), tsrs targets TypeScript 7.1 beta while the project uses 7.0 stable, and `--fast` can change diagnostics in known edge cases. **Decision: keep `tsc` as the gate.** Revisit at tsrs 1.0, or when parallel agents make the time/memory savings matter. Its type-aware lint rules are the more interesting future addition.

---

## 11. Security and remote access

| Control | How |
| --- | --- |
| Dashboard login | `DASHBOARD_PASSWORD` enables HTTP Basic auth (user `factory`) on every HTTP request Vite serves, including the `/api` and `/artifacts` proxies. Constant-time comparison (`timingSafeEqual`). **Gap:** Vite's hot-reload WebSocket upgrade does not pass through this middleware, so it is not password-protected; when sharing publicly, serve a production build (`vite preview`, no HMR) or add an upgrade check. |
| API exposure | The API binds to `127.0.0.1`; it has no auth of its own and is reachable only through the dashboard proxy. |
| Host check | Vite only accepts `localhost`, plus `.trycloudflare.com` when a password is set. |
| Input validation | zod on every route; artifact paths confined to the artifact root; report attachments outside it are dropped. |
| Policy integrity | Invalid `factory.policy.json` stops the server; changing it always needs a human. |
| Secrets | The password lives in gitignored `data/dashboard-password` (mode 600). |

### Viewing the dashboard from a laptop

SSH port forwarding was disabled on the team box (`channel open failed: administratively prohibited`), so the dashboard is shared through a **Cloudflare quick tunnel**:

1. `cloudflared` runs on the box and opens an **outbound** connection (QUIC, falling back to HTTP/2) to Cloudflare. No inbound port is opened.
2. Cloudflare assigns a random `https://<words>.trycloudflare.com` hostname and terminates HTTPS.
3. Requests travel back down the open connection to `localhost:<dashboard port>`, where the password check runs.

```sh
pnpm factory:server &
DASHBOARD_PASSWORD=$(cat data/dashboard-password) pnpm exec vite --port 5199 &
~/bin/cloudflared tunnel --url http://localhost:5199     # prints the public URL
```

**Caveats:** the URL is public and changes on every restart; Cloudflare decrypts traffic at its edge (fine for demo data, not for anything sensitive); quick tunnels have no uptime guarantee. For a stable setup, use a **named tunnel** on your own domain with **Cloudflare Access** (SSO) instead of a shared password. Never run the tunnel without `DASHBOARD_PASSWORD`.

---

## 12. Testing strategy and evidence

| Layer | Files | What it proves |
| --- | --- | --- |
| Verification matrix | `src/verify/matrix.test.ts` | Every unit × fixture passes all verifiers; every unit has a probe (9 units, 44 fixtures) |
| Framework self-tests | `src/verify/core/runner.test.ts` | Lying contracts FAIL, missing selectors are BLOCKED, throwing verifiers fail, no fixtures = SKIP |
| API | `server/app.test.ts` | Task CRUD, validation, path escapes, feedback transitions, 409s, learnings, timestamps, autonomy |
| Storage | `server/db.test.ts` | Concurrency (fails without the lock), rollback, interrupted runs, migration from the old schema |
| Runner + report | `server/runner.test.ts`, `server/report.test.ts` | Pass/fail/crash/missing binary, single-run slot under simultaneous starts, task attachments, report parsing, path confinement |
| Shared logic | `shared/lifecycle.test.ts`, `shared/risk.test.ts` | Pipeline covers every status, human gates per mode, glob matching, risk rules against the real policy file |
| Auth | `server/basic-auth.test.ts` | Correct credentials only |
| Browser | `e2e/*.spec.ts` | Create task; review screenshots + request changes; start a run and watch it live; pipeline progress + run screenshots landing in a task; choosing autonomy; every unit × fixture in Chromium; `runAll()` agrees |

**Totals:** 125 unit/API tests in 9 files, 7 browser tests in 4 files; full gate ~25 s.

**Techniques worth reusing:**

- **Prove a test can fail.** For the concurrency fix and the whitespace probe, the bug was reintroduced temporarily to confirm the test catches it, then restored.
- **In-memory DuckDB** (`:memory:`) and `createApp(db)` without ports make API tests fast and isolated.
- **Fake external processes** (`fake-playwright.mjs`) instead of mocking `child_process`: the real spawn/log/parse path is exercised.
- **Order-independent e2e:** tests share one seeded DB, so assertions compare views with each other (overview total = table count) rather than assuming counts.
- **Look at the screenshots.** Several visual bugs (unstyled components, giant images, emoji boxes, a card inside a table cell) passed every test and were only caught by reading the screenshots. That is the gap the planned visual-review agent fills.

---

## 13. Lessons learned and gotchas

| # | Gotcha | Fix |
| --- | --- | --- |
| 1 | Shared DuckDB connection interleaved concurrent transactions | Serialise statements; hold the queue for a whole transaction (`AsyncLocalStorage`) |
| 2 | `SELECT *, strftime(x) AS x` returned the raw column | `SELECT * REPLACE (strftime(x) AS x)` |
| 3 | `GROUP BY ALL` + `ORDER BY` an unselected column failed in DuckDB | Correlated subquery for counts |
| 4 | `.gitignore` `artifacts/` also ignored `e2e/fixtures/artifacts/` (would have broken CI for anyone cloning) | Anchor patterns: `/artifacts/` |
| 5 | Headless Chromium missing system libs (`libnss3` …), no sudo | `playwright install-deps` by an admin; workaround: unpack `.deb`s locally + `LD_LIBRARY_PATH` |
| 6 | Port 5173 already used by a teammate on the shared box | Configurable ports; never kill processes by name on a shared machine |
| 7 | SSH forwarding disabled | Outbound tunnel + password |
| 8 | Node resolving `localhost` to `::1` while the API listens on `127.0.0.1` | Proxy to `http://127.0.0.1:<port>` explicitly |
| 9 | Vite rejects unknown `Host` headers (tunnel hostnames) | `allowedHosts: [".trycloudflare.com"]`, only when a password is set |
| 10 | Playwright inside Playwright fights over fixed ports | Fake runner via `FACTORY_TEST_COMMAND` in e2e |
| 11 | Emoji render as boxes in headless screenshots | Plain symbols |
| 12 | Controlled radio waiting for the server looked like an ignored click | Optimistic state + rollback |
| 13 | pnpm 10+ blocks dependency build scripts (`esbuild`, `lefthook`) | `pnpm approve-builds` / `allowBuilds`; prebuilt binaries mostly work anyway |
| 14 | Git hooks need the repo root; the root was a shared team repo | Deferred lefthook until the project has its own repo |
| 15 | A whole-run screenshot attach adds ~47 images to a task | Follow-up: group the gallery by run |
| 16 | The `/verify` harness ships in the production build | Follow-up: gate behind `import.meta.env.DEV` or a build flag |
| 17 | Basic auth middleware doesn't cover Vite's HMR WebSocket upgrade | Share a preview build publicly, or check credentials on `upgrade` |

---

## 14. Adapting this to an existing monorepo

The pieces split cleanly into **shared packages** (used by every app), **factory apps** (run once per repo), and **per-app adoption** (specs and e2e in each app you want the factory to work on).

```mermaid
flowchart TB
    subgraph Root["monorepo root"]
        Policy[["factory.policy.json<br/>(paths per package)"]]
        Turbo[["turbo.json / nx.json<br/>verify pipeline"]]
    end
    subgraph Packages["packages/"]
        Shared["@factory/shared<br/>lifecycle · api schemas · risk"]
        Verify["@factory/verify<br/>core · verifiers · harness (React adapter)"]
    end
    subgraph Factory["apps/ (factory)"]
        Server["factory-server<br/>API · DuckDB · runner"]
        Dash["factory-dashboard<br/>review UI"]
    end
    subgraph Product["apps/ (your products)"]
        AppA["web-app<br/>src/verify/specs · e2e/"]
        AppB["admin-app<br/>src/verify/specs · e2e/"]
    end
    Shared --> Server
    Shared --> Dash
    Verify --> Dash
    Verify --> AppA
    Verify --> AppB
    Server -- "runs pnpm --filter &lt;app&gt; e2e" --> AppA
    Server -- "runs pnpm --filter &lt;app&gt; e2e" --> AppB
    Policy --> Server
```

### Package map

| From this repo | To | Notes |
| --- | --- | --- |
| `shared/lifecycle.ts`, `shared/api.ts`, `shared/risk.ts` | `packages/factory-shared` | No React/Node deps beyond zod |
| `src/verify/core`, `verifiers` | `packages/verify` (framework-agnostic core) | `contract.ts`, `registry.ts`, `types.ts`, verifiers |
| `src/verify/core/runner.ts`, `harness/` | `packages/verify/react` | Mount/act use React DOM; keep the adapter separate if other frameworks exist |
| `server/*` | `apps/factory-server` | Add a `package` field to runs and tasks |
| `src/dashboard/*` | `apps/factory-dashboard` | Uses its own verify specs, like any app |
| `factory.policy.json` | repo root | Patterns become monorepo paths |
| `e2e/fixtures/fake-playwright.mjs` | `packages/verify/testing` or the server's test fixtures | |

### Step-by-step

1. **One gate per package, affected-only at the root.** Give every package `lint`, `typecheck`, `test`, `e2e` scripts and a `verify` task in Turborepo/Nx. At the root, verify only what changed: `turbo run verify --filter=...[origin/main]` or `nx affected -t verify`. The factory calls exactly this.
2. **Extract the verification framework** into `packages/verify`. Gate the harness (`/verify` routes, `window.__verify`) behind `import.meta.env.DEV` or a `VITE_VERIFY=1` build flag so production bundles exclude it (this repo doesn't yet).
3. **Pilot in one app.** Add DOM contracts + specs to 3–5 components with real logic (forms, lists, state). Add the matrix test and the generic `verify.spec.ts` e2e that walks `window.__verify.manifest()`. Expect the first specs to find bugs.
4. **Run the factory server standalone** (`apps/factory-server`), pointing at the repo root. Extend `TestRunner` so a run targets a package: `FACTORY_TEST_COMMAND="pnpm --filter {package} e2e"`, and store `package` on tasks and runs.
5. **Ports per worktree.** Playwright's `webServer` uses fixed ports; parallel tasks in parallel worktrees will collide. Derive ports from an env var (e.g. a per-worktree offset) in each app's `playwright.config.ts` and the API port, and keep "one run at a time" per package until this is done.
6. **Write the monorepo policy.** Start from the 17 rules and translate paths: `packages/verify/**`, `**/e2e/**`, `**/*.verify.ts`, `**/*.test.*`, `**/playwright.config.*`, `**/vite.config.*`, `turbo.json`/`nx.json`, root and package `package.json`, the lockfile, `.github/**`, plus your domain's sensitive areas. Consider generating rules from **CODEOWNERS** (owned paths → always human) and making `maxChangedLines` per package.
7. **Keep DuckDB outside the repo** (e.g. `~/.factory/<repo>.duckdb`) and keep the single-writer rule: only the factory server opens it. Artifacts likewise, or in object storage when CI runs the factory.
8. **Agents work in worktrees.** One git worktree per active task, branched from `main`, with dependencies installed against a shared pnpm store (`--store-dir`) so installs are hard-linked, not re-downloaded.
9. **CI mirrors the gate.** CI runs the same affected `verify` and uploads Playwright reports and videos as artifacts; the factory reads CI results for merge decisions instead of re-running everything locally.
10. **Remote access** for a team: a named Cloudflare tunnel + Access (or your existing internal ingress) in front of the dashboard; never expose the API directly.

### Monorepo-specific gotchas to expect

- pnpm's build-script approval (`allowBuilds` in `pnpm-workspace.yaml`) for `esbuild`, DuckDB and Playwright.
- TypeScript project references: run `tsc -b --noEmit` per package or at the root; the risk policy should protect `tsconfig*.json` everywhere.
- One Oxlint config at the root with per-package overrides keeps rules consistent; protect it in the policy.
- Shared machines: never kill processes by name pattern; stop only processes you started.
- If several apps use different UI frameworks, keep `packages/verify` core framework-agnostic and add one small adapter per framework (mount + act).

---

## 15. Not built yet

| Milestone | Scope |
| --- | --- |
| M1 Orchestrator core | State machine driving tasks through the pipeline, fake agents, retry and cost budgets, escalation; acts on each task's autonomy mode |
| M2 First real agents | Scoping → design → test writer → implementer on one task (Claude Agent SDK), role files in `agents/<role>.md`, typed outputs |
| M3 Review + browser verification agents | Reviewers (correctness, security, simplicity), browser verifier, visual reviewer |
| M4 Parallelism | Worktree per task, file-plan conflict scheduling, merge queue (rebase → verify → merge) |
| M5 Improvement loop | Retro agent, curator proposing `CLAUDE.md` / lint / test changes as PRs, benchmark tasks comparing old vs new |
| M6 Staging + autonomy | Risk check on real diffs, auto-approval with audit events, deploy to staging, post-deploy verification, automatic revert, kill switch, circuit breaker |
| M7 Trust ramp | Suggest autonomy per task category from measured outcomes (clean-approval rate, post-ship defects) |

**Known follow-ups:** protect or disable the HMR WebSocket when tunnelling; group task screenshots by run; gate the `/verify` harness out of production builds; the workshop-style replay page (watch fixtures run live with highlighted clicks); optional `tsrs` shadow type check; lefthook pre-commit hooks once the project has its own repo.

**Open questions:**

- Where does staging live: a preview server behind a named tunnel + Access, or a static host (Cloudflare Pages, Netlify, Vercel)?
- Which paths in your monorepo always need a human (the policy's starting rules)?
- What clean-approval rate, over how many tasks, should unlock each autonomy level?
- Which model per agent role, and what retry and cost budgets per stage?

---

## 16. Configuration reference

| Variable | Used by | Default | Purpose |
| --- | --- | --- | --- |
| `FACTORY_DB` | server, seed | `data/factory.duckdb` | DuckDB file (`:memory:` in tests) |
| `FACTORY_ARTIFACTS` | server, seed | `artifacts` | Artifact root served at `/artifacts` |
| `API_PORT` | server, Vite proxy | `8787` | API port (e2e uses 8788) |
| `FACTORY_POLICY` | server | `factory.policy.json` | Risk policy file |
| `FACTORY_TEST_COMMAND` | server | `pnpm exec playwright test` | Suite command for runs (space-separated) |
| `DASHBOARD_PASSWORD` | Vite | unset | Enables Basic auth (user `factory`) and tunnel hosts |
| `ARTIFACT_DIR` | Playwright | `artifacts` | Where reports, videos, traces, screenshots go |
| `PW_VIDEO`, `PW_TRACE` | Playwright | `retain-on-failure` | Set to `on` to record every test |
| `FAKE_OUTCOME`, `FAKE_DELAY_MS` | fake runner | `pass`, `300` | Drive the fake suite in tests |

| Script | Does |
| --- | --- |
| `pnpm dev` | Dashboard on :5173 (proxies to the API) |
| `pnpm factory:server` | API on 127.0.0.1:8787 (watch mode) |
| `pnpm factory:seed [--reset]` | Demo tasks + screenshots |
| `pnpm verify` | lint → typecheck → unit → browser |
| `pnpm lint` / `typecheck` / `test` / `e2e` | Individual gate steps |
