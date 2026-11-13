# Software Factory — Initial Spec

> Status: **Draft v0.1** · Owner: FAC Team 2 · Last updated: 2026-11-06

## 1. Goals

Build a software factory that takes a task from idea to merged code using specialised agents, where **every stage ends in a machine-checkable gate**.

**Principles**

1. **Deterministic orchestration.** The orchestrator is plain code, not an LLM. Agents do the creative work; the orchestrator enforces the rules.
2. **Typed contracts.** Every agent has a defined input and output schema (zod). Outputs that don't validate are rejected before any gate runs.
3. **Gates, not vibes.** A task only advances when its stage gate passes. Failures loop back with a retry budget, then escalate to a human.
4. **Separation of duties.** Test writers don't implement; implementers can't edit locked tests; reviewers are read-only and don't see implementer reasoning.
5. **Prefer checks over prose.** Recurring learnings become lint rules, tests or types where possible; `CLAUDE.md` is for what can't be enforced mechanically.
6. **Everything is testable**, including the factory itself (fake agents, contract tests, a benchmark task suite).

**Non-goals (v0)**

- Targets other than TypeScript web apps.
- Multiple implementers on the same task.
- External task trackers (GitHub Issues / Linear sync can come later).

## 2. Target stack (for the apps the factory builds)

| Concern | Tool |
|---|---|
| Build / dev server | Vite |
| Language | TypeScript, `strict: true` |
| Unit / component tests | Vitest |
| Lint | Oxlint |
| Type check | `tsc --noEmit` (Oxlint does not type-check) |
| Format | oxfmt or Prettier |
| E2E / browser verification | Playwright Test (`@playwright/test`), headless Chromium |
| Git hooks | lefthook |
| Package manager | pnpm |

A single command is the source of truth for "is this green?" — used by humans, CI and the orchestrator alike:

```sh
pnpm verify   # = lint && typecheck && test && e2e
```

## 3. Architecture

```mermaid
flowchart LR
    Human(["👤 Human"])

    subgraph Factory["Software Factory"]
        direction LR
        Orch["Orchestrator<br/>(deterministic TS)"]
        DB[("DuckDB<br/>tasks · attempts · events<br/>artifacts · learnings")]
        Gates["Gate runner<br/>schema validation + pnpm verify"]
        Store[/"Artifact store<br/>screenshots · traces · diffs · reports"/]

        subgraph Agents["Agents (Claude Agent SDK)"]
            direction TB
            Scope["Scoping"]
            Design["Design"]
            TestW["Test writer"]
            Impl["Implementers ×N<br/>(1 per task, parallel)"]
            Review["Reviewers<br/>correctness · security · simplicity"]
            Browser["Browser verifier<br/>(Playwright)"]
            Visual["Visual reviewer"]
            Retro["Retro"]
            Curator["Curator"]
        end

        Queue["Merge queue<br/>rebase → verify → merge"]
    end

    subgraph Repo["Target repo (git)"]
        Main["main"]
        WT["Worktrees<br/>1 per active task"]
        Prompts["CLAUDE.md +<br/>agents/*.md"]
    end

    Human -- "new task / approvals" --> Orch
    Orch <-- "sole writer" --> DB
    Orch -- "dispatch (typed input)" --> Agents
    Agents -- "typed output" --> Gates
    Gates -- "pass / fail" --> Orch
    Agents -- "read / write code" --> WT
    Browser -- "screenshots, traces" --> Store
    Store -.-> Visual
    Orch --> Queue --> Main
    Main -- "branch" --> WT
    Retro -- "learnings" --> Orch
    Curator -- "proposed PR" --> Prompts
    Prompts -. "loaded by" .-> Agents
    Human -- "approve PR" --> Prompts
```

### 3.1 Components

| Component | Responsibility |
|---|---|
| **Orchestrator** | Polls DuckDB for runnable tasks, dispatches agents, runs gates, applies retry/cost budgets, schedules parallel work without file conflicts, escalates to humans. The **only** process that writes to DuckDB. |
| **DuckDB** | Task state, attempt history, add-only event log, artifact index, learnings. Also the analytics engine for the improvement loop. |
| **Gate runner** | Validates agent output against its schema, then runs the stage's checks (e.g. `pnpm verify`, "tests must fail", file-lock check). |
| **Agents** | Claude Agent SDK sessions with role-specific prompts (`agents/<role>.md`), tools and permissions. Stateless between attempts; all context comes from the task record. |
| **Worktrees** | One git worktree per active task so parallel implementers never share a working copy. |
| **Artifact store** | Filesystem directory `artifacts/<task-id>/<attempt-id>/` holding screenshots, Playwright traces, diffs and reports. Indexed in DuckDB. |
| **Merge queue** | Serialises merges: rebase onto `main`, re-run `pnpm verify`, merge. A failure after rebase sends the task back to the implementer. |

## 4. Task lifecycle

```mermaid
stateDiagram-v2
    [*] --> backlog
    backlog --> scoping
    scoping --> awaiting_scope_approval
    awaiting_scope_approval --> design: human approves
    awaiting_scope_approval --> scoping: human rejects
    design --> test_writing
    test_writing --> implementing
    implementing --> reviewing
    reviewing --> browser_verifying
    browser_verifying --> awaiting_merge_approval
    awaiting_merge_approval --> merge_queue: human approves
    awaiting_merge_approval --> implementing: human rejects
    merge_queue --> retro: merged
    merge_queue --> implementing: verify fails after rebase
    retro --> done
    done --> [*]

    implementing --> implementing: gate fails (retry)
    reviewing --> implementing: blocking findings
    browser_verifying --> implementing: UI check fails

    scoping --> escalated: retries exhausted
    design --> escalated: retries exhausted
    test_writing --> escalated: retries exhausted
    implementing --> escalated: retries / budget exhausted
    escalated --> backlog: human re-scopes
```

**Human checkpoints (v0):** after scoping, and before merge. These can be relaxed as trust in the gates grows.

**Budgets:** each task has a max retry count per stage (default 3) and a token/cost ceiling. Exceeding either moves the task to `escalated`.

## 5. Agents

Every agent definition has: a **prompt file** (`agents/<role>.md`), an **input schema**, an **output schema**, a **tool/permission set** and a **gate**.

| Agent | Input | Output | Permissions | Gate |
|---|---|---|---|---|
| **Scoping** | Raw task description, repo summary | Acceptance criteria (Given/When/Then), out-of-scope list, UI vs non-UI flag per criterion | Read-only repo | Schema valid; every criterion is concrete and testable; **human approval** |
| **Design** | Approved scope | Interfaces/types, **file plan** (files to create/modify), test plan mapping each criterion → test(s) | Read-only repo; may write type stubs | Types compile; every criterion has ≥1 planned test; file plan non-empty |
| **Test writer** | Scope + design | Vitest unit tests + Playwright specs for UI criteria | Write test files only | Tests run and **fail for the right reason** (not syntax/import errors); test files are then **locked** |
| **Implementer** | Scope, design, locked tests | Code changes in worktree | Write source files; **cannot modify locked tests** | `pnpm verify` passes; diff touches no locked files; diff stays within file plan (warn if not) |
| **Reviewers** (correctness, security, simplicity) | Diff + acceptance criteria (**not** implementer reasoning) | Findings: `{ severity, file, line, summary, suggestion }` | Read-only | No `blocking` findings |
| **Browser verifier** | Scope (UI criteria), running preview build | Playwright results, before/after screenshots, traces | Run dev server + Playwright | Every UI criterion maps to a passing Playwright check |
| **Visual reviewer** | Screenshots + UI criteria | Findings (same shape as reviewers) | Read-only | No `blocking` findings (catches "test passes but layout is broken") |
| **Retro** | Full task history (attempts, failures, findings, human feedback) | Learnings records | Read-only | Schema valid |
| **Curator** | Open learnings + benchmark results | PR against `CLAUDE.md` / `agents/*.md` / lint config / tests | Write prompt & config files on a branch | Benchmark suite not worse than baseline; human approves PR |

### 5.1 Contract example

```ts
// contracts/scoping.ts
export const ScopingOutput = z.object({
  criteria: z.array(z.object({
    id: z.string(),                 // e.g. "AC-1"
    given: z.string(),
    when: z.string(),
    then: z.string(),
    kind: z.enum(["ui", "logic"]),
  })).min(1),
  outOfScope: z.array(z.string()),
  openQuestions: z.array(z.string()),
});
```

## 6. Parallelism

- **One implementer per task; many tasks in parallel.** Concurrency cap configured on the orchestrator (default 3).
- Each active task gets its own **git worktree** branched from current `main`.
- **Conflict avoidance:** the design agent's file plan declares which files a task will touch. The orchestrator will not run two tasks with overlapping file plans in the implementing stage at the same time.
- **Merge queue** merges one task at a time: rebase → `pnpm verify` → merge. Failure after rebase → back to `implementing` with the conflict/failure as context.

## 7. Data model (DuckDB)

DuckDB allows a single read-write process per database file, which matches the design: the orchestrator is the sole writer; agents return results and never touch the DB. Node client: `@duckdb/node-api`.

```sql
CREATE TABLE tasks (
  id                  VARCHAR PRIMARY KEY,
  title               VARCHAR NOT NULL,
  description         VARCHAR,
  status              VARCHAR NOT NULL,      -- see lifecycle
  acceptance_criteria JSON,
  file_plan           JSON,
  locked_files        JSON,
  created_at          TIMESTAMP DEFAULT now(),
  updated_at          TIMESTAMP DEFAULT now()
);

CREATE TABLE attempts (
  id          VARCHAR PRIMARY KEY,
  task_id     VARCHAR REFERENCES tasks(id),
  stage       VARCHAR NOT NULL,
  agent       VARCHAR NOT NULL,
  worktree    VARCHAR,
  outcome     VARCHAR,                       -- pass | fail | error | timeout
  gate_report JSON,
  tokens_in   BIGINT,
  tokens_out  BIGINT,
  cost_usd    DOUBLE,
  started_at  TIMESTAMP,
  ended_at    TIMESTAMP
);

CREATE TABLE events (                         -- add-only
  id       BIGINT PRIMARY KEY,
  task_id  VARCHAR,
  ts       TIMESTAMP DEFAULT now(),
  type     VARCHAR NOT NULL,                  -- e.g. status_changed, gate_failed, escalated
  payload  JSON
);

CREATE TABLE artifacts (
  id          VARCHAR PRIMARY KEY,
  attempt_id  VARCHAR REFERENCES attempts(id),
  kind        VARCHAR NOT NULL,               -- screenshot | trace | diff | report
  path        VARCHAR NOT NULL,
  label       VARCHAR                         -- e.g. "AC-2 after"
);

CREATE TABLE learnings (
  id              VARCHAR PRIMARY KEY,
  source_task_id  VARCHAR REFERENCES tasks(id),
  source          VARCHAR NOT NULL,           -- gate_failure | review_finding | retry | human_feedback | retro
  category        VARCHAR,                    -- e.g. testing, styling, types, security
  summary         VARCHAR NOT NULL,
  evidence        JSON,
  status          VARCHAR DEFAULT 'open',     -- open | promoted | rejected | obsolete
  promoted_to     VARCHAR,                    -- e.g. "CLAUDE.md#R-12", "oxlint:no-foo", "test:bar.spec.ts"
  created_at      TIMESTAMP DEFAULT now()
);
```

Useful analytics queries (examples): failure rate by stage and agent, mean retries per task, cost per merged task, most frequent learning categories over the last N tasks.

## 8. Browser verification & screenshots

### 8.1 Verifiable units (runtime verification)

Adapted from Anthropic's [How We Claude Code](https://github.com/anthropics/cwc-workshops/tree/main/how-we-claude-code) workshop (phase 3). Every UI component or feature in a target app is a **verifiable unit**, so agents verify by *observing the running app*, not by reading code.

```mermaid
flowchart LR
    Spec["Spec file<br/>&lt;Unit&gt;.verify.ts<br/>schema · fixtures · invariants"] --> Registry["Registry"]
    Verifiers["Verifiers<br/>schema · invariants<br/>dom-contract · a11y"] --> Registry
    Registry --> Runner["Runner<br/>mount → act → verify → verdict"]
    Runner --> CI["Vitest matrix<br/>(jsdom, pnpm test)"]
    Runner --> Handle["window.__verify<br/>manifest · current · runAll"]
    Runner --> Dash["/verify dashboard<br/>(humans)"]
    Handle --> PW["Playwright / browser verifier agent<br/>/verify/:unit/:fixture?chrome=0"]
    PW --> Shots[/"Screenshots + verdicts<br/>artifacts/"/]
```

- **DOM contract:** components emit `data-verify-*` attributes (e.g. `data-verify-unit="TaskBoard" data-verify-total="3"`). Checks read these, never React internals, so refactors don't break verification.
- **Fixtures:** named, reproducible states, with optional `act` steps (type, click). Each unit needs **at least one `probe` fixture** (edge case); CI enforces this.
- **Invariants:** predicates that must hold over the rendered DOM for every fixture (or a listed subset).
- **Pluggable verifiers:** adding a new kind of check (visual diff, performance budget) is one new file, with no component changes.
- **One verdict taxonomy:** `PASS | FAIL | BLOCKED | SKIP`. `BLOCKED` ("couldn't observe") is kept separate from `FAIL` ("observed and wrong") so the orchestrator can tell a broken fixture from a broken feature.
- **One code path, three consumers:** CI (Vitest), the browser verifier agent (`window.__verify` + Playwright) and humans (`/verify` dashboard) all call the same runner.

This also shapes the agent contracts: the **test writer** produces `.verify.ts` specs (fixtures + invariants) as well as Playwright specs, those spec files are locked for the implementer, and the **browser verifier** walks `window.__verify.manifest()` rather than writing ad-hoc scripts.

### 8.2 Playwright setup

Playwright config for the target app:

```ts
// playwright.config.ts (excerpt)
export default defineConfig({
  use: {
    headless: true,
    screenshot: "on",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  outputDir: process.env.ARTIFACT_DIR ?? "test-results",
  webServer: { command: "pnpm vite preview --port 4173", port: 4173 },
});
```

- **Before/after screenshots:** the browser verifier captures each UI criterion on `main` (before) and on the task branch (after), labelled by criterion ID, and stores them under `artifacts/<task>/<attempt>/`.
- **Visual regression:** key pages use `expect(page).toHaveScreenshot()` baselines; baseline updates require human approval.
- **Traces** are kept so a human can replay exactly what the agent saw (`npx playwright show-trace`).
- Screenshots are surfaced at the **merge approval** checkpoint so the human sees the change without running anything.

### 8.3 Test runs from the dashboard

The Playwright suite can be started from the dashboard (or by the orchestrator through the same API, `POST /api/runs`). The server runs it as a child process, **one run at a time** (the suite starts its own servers on fixed ports), with video and trace recording **on for every test**. Each run writes to `artifacts/runs/<run-id>/`: output log, JSON report, HTML report with Playwright's trace viewer, videos and screenshots. The dashboard polls for the live log, then shows per-test results (failures first, with the error, video and screenshots). A run started from a task attaches its screenshots to that task's gallery. Polling instead of server-sent events keeps it working through any proxy or tunnel.

## 9. Review & continuous improvement

```mermaid
flowchart LR
    A["Task runs"] --> B["Capture signals<br/>gate failures · review findings<br/>retries · human rejections"]
    B --> C["Retro agent<br/>summarises learnings"]
    C --> D[("learnings table")]
    D --> E["Curator agent<br/>(every N tasks)<br/>clusters recurring issues"]
    E --> F{"Can it be a check?"}
    F -- yes --> G["Oxlint rule / test / type"]
    F -- no --> H["Edit CLAUDE.md or agents/*.md"]
    G --> I["Benchmark suite<br/>old vs new"]
    H --> I
    I -- "not worse" --> J["PR → human approves → merge"]
    I -- "worse" --> K["Reject, mark learning"]
    J --> A
```

1. **Capture (automatic).** Every gate failure, blocking review finding, retry and human rejection is written to `learnings` by the orchestrator.
2. **Retro (per task).** After merge, the retro agent reads the task history and writes a short summary of what went wrong and why.
3. **Curate (every N tasks or weekly).** The curator clusters open learnings and proposes changes as a **PR**, never a direct edit.
4. **Prefer checks over prose.** If a learning can be enforced by Oxlint, a test or a type, do that. `CLAUDE.md` is the fallback.
5. **Evaluate.** Run the benchmark suite (§10.3) with the old and new prompts/config. Compare pass rate, retries and cost. Merge only if not worse.
6. **Provenance.** Each rule in `CLAUDE.md` cites the learning IDs behind it (e.g. `<!-- L-0042, L-0057 -->`) so rules can be pruned when obsolete. Keep `CLAUDE.md` short; role-specific guidance lives in `agents/<role>.md`.

## 10. Testing the factory itself

### 10.1 Orchestrator unit tests (Vitest)

- Agents sit behind an `Agent` interface; tests inject **fake agents** that return scripted outputs (pass, fail, invalid schema, timeout).
- Covers: state transitions, retry limits, budget enforcement, escalation, file-plan conflict scheduling, merge-queue ordering.
- DuckDB runs in-memory (`:memory:`) in tests.

### 10.2 Contract tests

- Every agent's input/output zod schema has fixture tests (valid and invalid examples).
- Recorded real agent outputs are replayed against the schemas to catch drift.

### 10.3 Benchmark task suite

- A small fixture Vite app plus ~10–20 tasks with known-good outcomes (mix of UI and logic, easy and hard).
- Run end-to-end with real agents on demand and on prompt/config changes.
- Metrics: tasks merged, retries per stage, human escalations, cost, wall-clock time. Results are stored in DuckDB for comparison over time.

### 10.4 Gate tests

- Each gate is tested against fixture worktrees: e.g. "test writer gate rejects tests that fail with an import error", "implementer gate rejects a diff that touches a locked test".

## 11. Guardrails

- **Sandboxing:** agents run with no access to production secrets; network restricted to package registry and localhost.
- **Permissions per role** enforced via Agent SDK tool configuration and the gate runner's file-lock check (defence in depth).
- **Budgets:** per-stage retry limits, per-task token/cost ceiling, global concurrency cap.
- **Audit:** the event log plus artifacts allow any task to be reconstructed after the fact.

## 12. Proposed repository layout

```
factory/
├── src/
│   ├── orchestrator/        # state machine, scheduler, budgets, merge queue
│   ├── gates/               # per-stage gate implementations
│   ├── agents/              # Agent interface, SDK adapters, fake agents
│   ├── contracts/           # zod schemas per agent
│   └── db/                  # DuckDB schema, migrations, queries
├── agents/                  # prompt files: scoping.md, design.md, ...
├── benchmarks/              # fixture app + benchmark tasks
├── artifacts/               # gitignored; screenshots, traces, reports
├── CLAUDE.md
└── SPEC.md
```

## 13. Milestones

1. **M0 – Skeleton:** Vite + TS strict, Vitest, Oxlint, Playwright (screenshots on), `pnpm verify`, verifiable-unit framework (its example feature was later replaced by the dashboard). ✅ Done (lefthook deferred until the project has its own repo).
2. **M0.5 – Human dashboard:** ✅ Done. Hono API + DuckDB (`tasks`, `events`, `artifacts`, `feedback`, `learnings`), dashboard to create tasks, review screenshots, and approve / request changes / comment (optionally about one screenshot). "Request changes" becomes a `human_feedback` learning automatically.
3. **M0.6 – Test runs & pipeline view:** ✅ Done. Run Playwright from the dashboard with live log, videos, traces and per-test results; per-task pipeline progress (stage, who's acting, what's next) and a factory-wide pipeline overview.
4. **M1 – Orchestrator core:** DuckDB schema, state machine, fake agents, full unit test coverage of transitions and budgets.
5. **M2 – First real agents:** scoping → design → test writer → implementer on a single task, sequentially.
6. **M3 – Review & browser verification:** reviewers, browser verifier with before/after screenshots, visual reviewer, human approval checkpoints.
7. **M4 – Parallelism:** worktrees, file-plan conflict scheduling, merge queue.
8. **M5 – Improvement loop:** retro, learnings capture, curator, benchmark suite with old-vs-new comparison.
9. **M6 – Staging & autonomy (§15):** autonomy policy and risk classifier, auto-approval with audit trail, deploy to staging, post-deploy verification with automatic revert, kill switch and circuit breaker.
10. **M7 – Trust ramp:** raise autonomy per category from measured outcomes; production promotion stays a human click until the data says otherwise.

## 14. Open questions

- ~~Where do humans interact?~~ Decided: the web dashboard.
- Where does staging live: a preview server on the team box behind a named Cloudflare tunnel + Access, or a static host (Cloudflare Pages, Netlify, Vercel)?
- Which paths and change types are "high risk" for this codebase (the risk classifier's rule list)?
- What approval-without-changes rate should unlock each autonomy level, and over how many tasks?
- Default retry and cost budgets per stage?
- Should reviewers run in parallel with each other or in sequence (cheap reviewer first)?
- How often should the curator run — every N tasks or on a schedule?
- Which model per agent role (e.g. a cheaper model for retro/reviewers, a stronger one for design/implementation)?

## 15. Autonomy & staging deploys

> **Superseded (2026-11-13):** the factory now has no autonomy modes or human gates. See `docs/AUTONOMOUS-OPERATION.md` and `shared/lifecycle.ts`.

The end goal is a factory that **builds, reviews, verifies, tests and ships to staging on its own**, with humans reviewing *after* the fact rather than blocking the pipeline. The two human checkpoints (§4) become **policy-controlled gates**: a gate is auto-approved when policy and evidence allow it, and falls back to a human otherwise. Autonomy is earned from measured outcomes, not switched on wholesale.

### 15.1 Autonomy is chosen per task

You pick, **per task**, how much the factory may do without you (dashboard: new-task form and task page; every change is recorded as an `autonomy_changed` event):

| Mode | Scope review | After browser verification | Ships to staging |
|---|---|---|---|
| **Supervised** (default) | You | You sign off | After your sign-off |
| **Sign-off only** | Auto | **You sign off once** | After your sign-off |
| **Fully autonomous** | Auto | Auto, *unless the change is high risk* | On its own |

A fully autonomous task whose change is **high risk** (§15.2) automatically falls back to sign-off only, so the "always needs a human" rules act as a safety override, never as the main switch. The pipeline each task shows adapts to its mode: skipped gates disappear, and in sign-off mode "Merge review" becomes "Sign-off".

Later, the trust ramp (§15.5) can *suggest* a mode for new tasks by category, e.g. "UI copy changes have been approved unchanged 20 times in a row: default them to fully autonomous?" Production promotion stays a human click.

### 15.2 When a gate may auto-approve

A gate auto-approves only if **all** of these hold. Otherwise the task waits for a human exactly as today.

- **Policy allows it** for this project, category and level.
- **Every earlier gate passed on evidence**, not on retries running out: `pnpm verify` green, locked tests untouched, no blocking review findings, every verifiable unit × fixture PASS, visual reviewer has no blocking findings.
- **The risk classifier says low.** Deterministic rules, no LLM (`shared/risk.ts`), configured in **`factory.policy.json`**: a list of path patterns that always need a human, plus size limits. Deleting tests is always high risk. The starter list protects, above all, **whatever judges the work**: tests, the verification framework, Playwright/Vite/lint/TS config and the policy file itself, so an autonomous task can never pass by weakening its own checks. It also protects dependencies, auth, payments, schema changes, secrets and CI. An invalid policy file stops the server from starting rather than silently loosening anything.
- **The scope is unambiguous**: the scoping agent reported no open questions.

Every auto-approval is recorded as an event with `by: "policy"` and the reasons, and shows in the dashboard like a human decision, so it can be audited and challenged later.

### 15.3 Ship flow

```mermaid
flowchart LR
    A["All gates green<br/>+ risk: low"] --> B{"Policy allows<br/>auto-merge?"}
    B -- no --> H["👤 Merge review<br/>in dashboard"]
    H -- approve --> M
    B -- yes --> M["Merge queue<br/>rebase → verify → merge"]
    M --> D["Deploy to staging"]
    D --> V["Post-deploy verification<br/>Playwright smoke + verify matrix<br/>against the staging URL"]
    V -- pass --> S["✅ Shipped to staging<br/>human can review any time"]
    V -- fail --> R["Auto-revert + redeploy<br/>reopen task with failure as a learning"]
    S -. "👤 request changes later" .-> F["Follow-up task + learning"]
    S -. "👤 promote" .-> P["Production (human click, for now)"]
```

New lifecycle stages: `deploying_staging` → `verifying_staging` → `done` (shipped to staging). Promotion to production stays a human action until L3.

**Post-deploy verification** reuses what already exists: the same Playwright suite and `window.__verify` matrix, pointed at the staging URL via `baseURL`. A failure **automatically reverts** the merge (a revert commit, never a force-push), redeploys the previous build, and sends the task back to `implementing` with the failure recorded as a learning.

### 15.4 Safety rails

- **Kill switch:** one dashboard toggle pauses all autonomous transitions; in-flight work finishes its current stage and waits.
- **Circuit breaker:** N failed staging verifications or reverts within a window automatically drops the project to L0 and alerts the team.
- **Budgets:** daily token/cost cap and a cap on concurrent tasks, on top of the per-task budgets in §11.
- **Least privilege:** agents still never deploy or merge themselves; only the orchestrator does, after gates pass. Staging credentials live with the orchestrator, not in agent sandboxes.
- **Everything is reversible:** merges are reverted, not rewritten; staging deploys are versioned, so rolling back means redeploying the previous version.

### 15.5 Trust ramp (how autonomy is earned)

DuckDB already records every human decision. The orchestrator computes, per task category:

- **Clean approval rate:** share of merge reviews approved without changes over the last N tasks.
- **Post-ship defect rate:** follow-up "request changes" or reverts within X days of shipping.
- **Escalation rate and cost per task.**

When a category meets its thresholds (e.g. ≥ 90% clean approvals over 20 tasks and no reverts), the dashboard **proposes** raising its level, and a human confirms. If the circuit breaker trips or the defect rate rises, it drops back automatically. This turns "should we trust the factory?" into a measurement.
