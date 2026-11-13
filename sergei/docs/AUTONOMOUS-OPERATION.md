# Autonomous operation: an orchestrator agent driving the factory through the CLI

> Status: draft, 2026-11-13. Extends `BUILD-SPEC.md` (v2) and `PLAN.md`. **The current contract for external agents is `docs/INTERFACE.md`.**
> v2 says the factory never merges and a person reviews every PR. This document describes the **fully autonomous** mode we want instead, and the guardrails that replace the person.

## 1. Two kinds of orchestrator

There are two orchestrators, and they must not be confused:

| | Factory orchestrator | Orchestrator agent |
| --- | --- | --- |
| What it is | Plain code inside the factory server (v2 §5) | An LLM agent session (headless Claude Code) |
| Job | Move one task through its stages, run checks, do every git/GitHub write | Run the programme: turn specs into plans, add tasks, watch the board, handle escalations, report |
| Talks to | DuckDB, git, `gh`, the agent runtime | **Only the `factory` CLI** |
| Deterministic | Yes | No, so everything it does is limited and logged by the factory |

The agent sits **above** the factory as a client, the same way a person does. It never replaces the stage machine, never opens the database, and never runs `git push`, `gh pr merge` or `gh issue create` itself. Every action it takes goes through the CLI, so it goes through the same schema checks, stage rules and audit log as a person's.

```mermaid
flowchart LR
    Specs[/"specs/*.md"/]
    OA["Orchestrator agent<br/>(claude -p, on a schedule)"]
    CLI["factory CLI<br/>--json"]
    API["Factory API<br/>127.0.0.1"]
    FO["Factory orchestrator<br/>(stage machine)"]
    DB[("DuckDB")]
    GH[("GitHub<br/>issues, PRs")]
    Person(["Person<br/>(kill switch, high-risk PRs,<br/>notifications)"])

    Specs --> OA
    OA -- "shell, one command per call" --> CLI --> API --> FO
    API --> DB
    FO -- "issues, push, PR, merge" --> GH
    API -- "notify" --> Person
    Person -- "factory halt / dashboard" --> API
```

## 2. What "fully autonomous" means

There are no autonomy modes: the lifecycle (`shared/lifecycle.ts`) has no scope or design gates at all, and the decider answers every phase's questions, once per stage. Every phase is its own agent with its own model (`shared/models.ts`): by default Fable for scoping, design, review, the decider and the retro, Opus for tests, implement, browser check and PR text. The defaults are saved (`factory defaults`, the dashboard's Models page) and a task can override single phases (`factory models <task>`). On top of v2 we add:

1. **The orchestrator agent replaces the person at the plan gate and on escalations**, within the limits in section 4.
2. **The factory merges its own PRs** when the merge policy (section 5) passes. This reverses v2's "the factory never merges", on purpose.
3. **A person is still needed in three cases only:**
   - a PR that the risk policy marks **high risk** (`alwaysHuman` paths, deleted tests, oversized diffs). It waits for a person to merge it;
   - a circuit breaker trips (section 6);
   - the agent hands something over with `factory notify`.

The risk policy becomes the real line between "the machine ships it" and "a person ships it". That is why changes to `factory.policy.json` always need a person (claude.md rule 7).

## 3. The CLI contract

The CLI is a thin wrapper over the API (v2 §13). It is built for an agent caller first:

- **`--json` on every command**: one JSON document on stdout, nothing else. Without `--json` the output is a human table.
- **Exit codes:** `0` ok, `2` invalid input (400), `3` not found (404), `4` conflict or not allowed in this stage (409), `5` refused by policy (403), `1` anything else. The agent branches on the code, not on the text.
- **Idempotent where it can be:** `add` with a ticket that already has a task exits `4` and prints the existing task id. Re-filing a plan updates its issues instead of creating new ones.
- **Actor:** every call sends `X-Factory-Actor` (`human` by default, `agent:<name>` from `FACTORY_ACTOR` or `--actor`). The API rejects any other value (400), records the actor as `by` in every event, and refuses actor-restricted actions (section 4) with 403, which the CLI turns into exit code `5`.
- **One command per call.** The agent's allow list matches one command at a time (v2 lesson 41), so there are no compound commands.

### Running it

```sh
bin/factory help                     # from the sergei/ folder
export PATH="$PWD/bin:$PATH"         # or put it on PATH, then: factory list --json
FACTORY_URL=http://127.0.0.1:8787    # default
FACTORY_ACTOR=agent:conductor        # how an agent identifies itself
```

`bin/factory` runs `cli/bin.ts` with the project's own `tsx`, so it works from any directory, including a task worktree. An agent's allow list is `Bash(factory:*)`. The code is in `cli/factory.ts`: a pure `runCli(argv, io)`, tested against the in-process app in `cli/factory.test.ts`.

### Commands

**Built** marks the commands that exist now, on the v1 API. The rest come with the milestone in section 8.

| Command | API | Purpose |
| --- | --- | --- |
| `factory help [--json]` **(built)** | | Commands and usage; `--json` lists them for an agent |
| `factory comment <task> --comment` **(built)** | `POST /api/tasks/:id/feedback` | Add a comment without moving the task |
| `factory models <task> [--level L] [--phase p=model]... [--clear p]...` **(built)** | `PUT /api/tasks/:id/models` | Show or change the task's model level and per-phase overrides |
| `factory step <task>`, `factory start`, `factory stop` **(built)** | `POST /api/tasks/:id/step`, `PUT /api/orchestrator` | One step now; start or pause the loop (503, exit 1, until the real effects exist) |
| `factory runs`, `factory run <run>` **(built)** | `GET /api/runs[/:id]` | Runs and one run's results and log. v2 replaces test runs with agent runs |
| `factory policy` **(built)** | `GET /api/policy` | The risk policy |
| `factory status` **(built: health and counts)** | `GET /api/health`, `/api/tasks`; later `/api/orchestrator`, `/api/control` | API up, tasks by status, how many wait. Later: loop, halt, budget and breaker state |
| `factory list [--status S] [--waiting]` **(built)** | `GET /api/tasks` | Tasks; `--waiting` lists what needs a decision |
| `factory show <task>` **(built)** | `GET /api/tasks/:id` | Task, runs, events, feedback, risk, escalation reason |
| `factory log <run>` | `GET /api/runs/:id` | One run's readable log |
| `factory plan <spec>` | `POST /api/plans` | Start a PM agent run on a spec. Prints the plan id |
| `factory plan show <plan>` | `GET /api/plans/:id` | The issue plan, check results, diff against issues already filed |
| `factory plan approve <plan> [--comment]` | `POST /api/plans/:id/decision` | File the plan: issues, then tasks with blockers |
| `factory plan changes <plan> --comment` | same | Re-run the PM with feedback |
| `factory add --title T [--description D] [--ticket #n] [--level L] [--phase p=model]...` **(built)**; later `--after T[:until]` | `POST /api/tasks` | One task per ticket (409, exit 4, on a second). Later with blockers in the same request (v2 lesson 24) |
| `factory approve <task> [--comment]` **(built)** | `POST /api/tasks/:id/feedback` (v2: `/decision`) | Retry an escalated stage, or approve a gate |
| `factory changes <task> --comment` **(built)** | same | Request changes |
| `factory ask <task> --question` | `POST /api/tasks/:id/questions` | Read-only question run |
| `factory step <task>` | `POST /api/tasks/:id/step` | Run one step now |
| `factory start` / `factory stop` | `PUT /api/orchestrator` | Start or pause the loop |
| `factory halt --reason` | `PUT /api/control` | **Kill switch**: pause the loop, cancel auto-merge, refuse new tasks. Only a person can lift it |
| `factory resume` | `PUT /api/control` | Lift a halt (person only) |
| `factory notify --message [--task T]` | `POST /api/notifications` | Hand something to a person (dashboard + push) |
| `factory learnings` **(built: list)**; later `approve\|reject <id>` | `/api/learnings` | Review retro proposals |

## 4. What the agent may and may not do

Enforced by the API from the actor header. Prompt instructions alone are not enough.

| Action | Person | Orchestrator agent |
| --- | --- | --- |
| Start a PM run, approve or re-run a plan | yes | yes |
| Add tasks and blockers | yes | yes |
| Retry an escalated task (`approve`) | yes | **once per escalation reason**. A second escalation of the same stage goes to a person |
| Request changes on an escalated task | yes | yes, at most 2 per task |
| Split or re-scope: close a task and add smaller ones | yes | yes. The original issue gets a comment linking the new ones |
| Approve learnings of kind `factory` | yes | yes |
| Approve learnings of kind `codebase` | yes | yes. They go out as a PR, which is high risk, so a person merges it |
| Merge a PR | through the merge policy | **never directly**. The factory merges when the policy passes |
| Merge or approve a high-risk PR | yes | **no** |
| `halt` | yes | yes. The agent should halt when unsure |
| `resume` | yes | **no** |
| Change the policy, budgets, models or tool lists | yes (by PR) | no |

## 5. Merge policy (new stage: `merging`)

> **Superseded (2026-11-13): the factory never merges.** It opens a draft PR, fixes failing CI, requested changes and conflicts itself, and marks the PR ready with a `risk:low|high` label when CI is green. An external merge agent merges. See `docs/INTERFACE.md` §4. The text below is the earlier design.


**(Built: `merging` in `server/orchestrator.ts`, with checks 1, 4, 5 (green checks; restack comes with stacking) and 7. A high-risk PR escalates.)** After `pr`, a task goes to `merging`. It merges only when **all** of these hold for the PR head commit:

1. The gate passed on this exact commit (lint, types and tests against the merge base).
2. The read-only review approved this round, with no blocking items. Light rounds do not skip review when the next step is a merge.
3. The browser check passed or marked criteria untestable, if the change is visible. Untestable criteria are allowed only if each one names a covering test.
4. The risk check on the whole PR diff is **normal**.
5. GitHub checks on the PR are green and the branch is up to date with `main`. If it is behind, restack (v2 §9) and run the gate again.
6. No unresolved review threads and no "changes requested" review from a person.
7. A cool-off has passed since the PR was opened (default 10 minutes), so a person watching can stop it.

If any check fails, the task goes back by the normal rules. A high-risk PR stays in `awaiting_pr_review` for a person, and `factory notify` is sent automatically. The merge is `gh pr merge --squash --match-head-commit <sha>`, so a push during the checks cannot be merged unseen.

**After the merge:** the factory runs the gate on `main` at the merge commit. If something that passed on the merge base now fails, it opens a revert PR, merges it through the same policy, and escalates the task. Then it halts if the breaker in section 6 trips.

## 6. Circuit breakers

> **Built:** spend per task, spend per day and escalations in a row (`server/orchestrator.ts`, `tripBreakers`). Reverts and a red `main` gate are not, because the factory no longer merges.

These replace the person who would otherwise notice that something is going wrong. Each one halts the loop and notifies a person:

| Breaker | Default |
| --- | --- |
| Spend per task | 30 USD, then escalate (v2 §19 "per-task budget") |
| Spend per day, all tasks and the orchestrator agent | 150 USD, then halt |
| Escalations in a row | 3 tasks escalated with no merge in between, then halt |
| Reverts | 1 automatic revert in 24 hours, then halt |
| `main` gate red | Halt until it is green again |
| Agent retry loop | The same task retried by the agent twice, then hand to a person |

Breaker state is shown by `factory status`. Settings live in `factory.policy.json`, so they are protected like the rest of the policy.

## 7. Running the orchestrator agent

It runs as a headless session on a schedule, for example every 10 minutes, or as a long `/loop` session. It follows the v2 headless contract (§5.4):

- `--allowedTools "Bash(factory:*)" Read Grep Glob`, plus write access to `specs/` only if it may draft specs. Deny `git push`, `gh`, `pnpm install`, subagents and network tools.
- `FACTORY_ACTOR=agent:conductor` in its environment.
- A system prompt file `prompts/conductor.md` with the rules below, plus approved learnings.
- Output schema: `{ "summary": string, "actions": [{ "command": string, "why": string }], "handedToPerson": [string] }`. The factory stores it as a run of kind `conductor`, so the dashboard shows what it did and why.

**One tick:**

```text
1. factory status --json            -> if halted, stop
2. factory list --waiting --json    -> handle each item in order:
     plan ready        -> read the plan, the checks and the diff; approve, or send changes
     escalated task    -> factory show; read the reason and last logs;
                          retry if the cause is transient (env, flaky test),
                          changes with a concrete comment if the cause is clear,
                          split if the task is too big, else notify
     high-risk PR      -> notify (never merge)
3. new or changed specs/*.md        -> factory plan <spec>
4. factory learnings --json         -> approve or reject proposals
5. return the JSON summary
```

**Rules in `prompts/conductor.md`:**

- Use only the `factory` CLI. Never read or write the database, never run git or gh.
- Act only on what the CLI shows. If information is missing, `factory ask` or `notify`. Do not guess.
- Prefer the smallest action: retry before re-scope, re-scope before notify, notify before halt, except for anything about money, security, stored data or legal text, which goes straight to `notify`.
- Every `approve` or `changes` carries a comment that says why.
- When unsure whether to continue, run `halt` with a reason. A halted factory costs nothing.

## 8. Build order

Adds to `PLAN.md` §6:

1. ~~CLI with `--json`, exit codes and the actor header, on the existing v1 routes.~~ Built (`cli/`, `bin/factory`, `shared/actor.ts`).
2. Actor-aware permissions and the `halt`/`resume` control in the API.
3. Plans: the PM run, plan checks, filing.
4. `merging` stage, merge policy, post-merge gate and revert, breakers, all with fakes first.
5. The conductor prompt and schedule. Run it in **dry run** (v2 `FACTORY_DRY_RUN_PR`, plus a new `FACTORY_DRY_RUN_MERGE`) until its decisions match what a person would do on 10 or more tasks.
