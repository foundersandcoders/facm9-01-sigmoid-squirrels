# Software Factory: Build Spec, version 2

> As of 2026-11-11. This version replaces version 1 (BUILD-SPEC-v1.md).
>
> Version 1 described a prototype: a task store, a review dashboard and browser test runs. The orchestrator and the agents were not built. They are now built, and one implementation ran real tickets from scope to a merged pull request for two days. This version describes the full system in general terms, so that a team can build it for any codebase. It keeps the principles, the data model, the API, the risk policy and the lessons of version 1, and adds what the real runs taught.
>
> How this repo adapts it (DuckDB, a product-manager agent, GitHub Issues, the content pipeline): see `PLAN.md`.

## How to read this document

Each statement is one of two kinds:

- **Requirement.** The system needs this property. A team that leaves it out will meet the problem that the requirement prevents. Requirements use "must".
- **Reference choice.** The implementation chose this tool or value. Another choice is fine if it has the property that the text names. Reference choices are marked **(reference)**.

The document uses general names:

| Name in this document | Meaning | Examples |
| --- | --- | --- |
| the issue tracker | where tickets live | Jira, Linear, GitHub Issues |
| the code host | where branches and pull requests live | GitHub with the `gh` CLI (reference), GitLab |
| the agent runtime | the program that runs one agent in one phase, without a person | headless Claude Code, `claude -p` (reference) |
| the local environment | the running app that the browser check uses | a dev server, a docker compose stack |
| the base branch | the trunk that pull requests target | `main` |
| a person | a human operator or reviewer | |

## Contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [The lifecycle](#3-the-lifecycle)
4. [The phases](#4-the-phases)
5. [The orchestrator](#5-the-orchestrator)
6. [Autonomy modes and the decider](#6-autonomy-modes-and-the-decider)
7. [The gate](#7-the-gate)
8. [Risk policy](#8-risk-policy)
9. [Dependencies and stacking](#9-dependencies-and-stacking)
10. [Local environment and browser verification](#10-local-environment-and-browser-verification)
11. [The learnings loop](#11-the-learnings-loop)
12. [Data model](#12-data-model)
13. [API](#13-api)
14. [Dashboard](#14-dashboard)
15. [Cost and budgets](#15-cost-and-budgets)
16. [Security](#16-security)
17. [Adopting the factory in a codebase](#17-adopting-the-factory-in-a-codebase)
18. [Lessons table](#18-lessons-table)
19. [Not built yet and open questions](#19-not-built-yet-and-open-questions)
20. [Configuration reference](#20-configuration-reference)

---

## 1. Overview

The software factory takes a ticket to a draft pull request. A separate AI agent does each phase of the work: scope, design, tests, implementation, review, browser check and the pull request text. Plain code moves the task between phases and checks each result. A person approves the scope when the mode asks for it, reviews the pull request and merges it. **The factory never merges.**

### What changed from version 1

| Area | Version 1 | Version 2 |
| --- | --- | --- |
| Orchestrator | Not built | Built. A deterministic stage machine, one step at a time |
| Agents | Not built | One headless agent run per phase, with a JSON output schema, tool lists, a budget and its own model |
| Autonomy | Stored and shown, not acted on | Acted on. Three modes, and a read-only decider agent for autonomous mode |
| Gate | One command on the whole repo | Compares the change with the merge base, so faults already on the base branch do not count |
| Tests | Locked after the test phase | Locked, with four learned exceptions (section 4.6) |
| Browser check | A test suite started from the dashboard | An agent drives a real browser against the local environment, with before and after evidence per acceptance criterion |
| Merge | A merge queue in the factory | A person merges on the code host. The factory polls the pull request |
| Dependencies | Not built | Three modes, including stacked branches that move onto the base branch when the blocker merges |
| Learnings | Every change request saved as a learning | A short retro run proposes at most 3 learnings, and a person approves each one |

### Principles

1. **Deterministic orchestration.** The orchestrator is plain code, not a model. Agents do the creative work. Code enforces the rules and does every write to git, the code host and the issue tracker.
2. **Typed contracts.** Each API input and each agent output has a schema, and the code checks it at the boundary.
3. **Checks, not judgement calls.** A task moves forward only when the check at the end of its stage passes. A failure loops back with a retry limit, then goes to a person.
4. **Judge the change, not the branch.** Every comparison uses the merge base. The base branch can already have type errors and failing tests. These must not block a correct change.
5. **Separation of duties.** The test writer does not implement. The implementer cannot edit the locked tests. Reviewers, the decider, the retro and the question run can only read.
6. **Phases share files, not sessions.** Each phase is a new agent run. It reads what earlier phases wrote (the solution doc, the design, the task list). So each phase can use a different model and a different tool list.
7. **Load only what a phase needs.** Each run gets only its own tools and its own tool servers. A run that loads everything costs about ten times more.
8. **Whatever judges the work is protected.** Tests, the gate, build and lint configuration, agent instructions and the risk policy need a person to change.
9. **Prefer a check over prose.** A recurring learning becomes a lint rule, a test or a type where possible. A line in an instructions file is the fallback.
10. **Everything is testable, the factory too.** Every side effect goes through one interface, so tests use fakes for the agent runtime, git, the code host and the local environment.

### Status of the reference implementation

| Area | Status |
| --- | --- |
| Task store, API, CLI, dashboard | Built |
| Orchestrator and stage machine | Built |
| Agents for every phase, decider, question run, retro | Built |
| Gate against the merge base | Built |
| Risk policy | Built. It labels the pull request. It does not add a gate, because a person reviews every pull request |
| Dependencies and stacking | Built. A three-level stack was moved onto the base branch |
| Browser check with before and after evidence | Built |
| Ticket image download | Built |
| Learnings loop | Built |
| Parallel steps, staging deploys, automatic merge | Not built (section 19) |

---

## 2. Architecture

One server process owns all state. It is the only process that opens the database. The orchestrator runs inside it. The dashboard, the CLI and any helper skill talk to the server over HTTP. Agents never touch the database.

```mermaid
flowchart LR
    Person(["Person<br/>(dashboard, CLI)"])
    subgraph Box["Developer machine"]
        Dash["Dashboard<br/>(polls the API)"]
        API["Factory server<br/>API + orchestrator<br/>bound to 127.0.0.1"]
        DB[("Task store<br/>single writer")]
        Art[/"Artifacts<br/>logs, screenshots, reports"/]
        WT["Git worktree<br/>one per task"]
        Base["Base worktree<br/>clean merge base"]
        Agent["Agent runtime<br/>one process per phase"]
        Env["Local environment<br/>one lease"]
        Browser["Browser automation<br/>tool server"]
    end
    Tracker[("Issue tracker")]
    Host[("Code host")]

    Person --> Dash
    Dash -- "HTTP" --> API
    API -- "only writer" --> DB
    API -- "spawns" --> Agent
    Agent -- "works in" --> WT
    Agent -- "reads tickets" --> Tracker
    Agent -- "drives" --> Browser
    Browser -- "HTTP" --> Env
    API -- "starts, stops" --> Env
    API -- "gate" --> WT
    API -- "gate" --> Base
    API -- "commit, push, draft PR, poll" --> Host
    API -- "writes" --> Art
```

| Component | Responsibility | Requirement or reference |
| --- | --- | --- |
| Shared contracts | Stages, transitions, autonomy modes, API schemas, risk check. Used by the server and the dashboard | Requirement: one definition of the stages and transitions, in a pure module |
| Factory server | HTTP API, input checks, the only database writer, runs the orchestrator loop | Requirement: single writer. Hono with zod schemas **(reference)**. The property: a typed API that you can test in process without a port |
| Task store | Tasks, runs, events, artifacts, feedback, learnings, leases, settings | DuckDB **(reference)**. The property: one file, fast local queries, one writer. SQLite is a fine alternative |
| Orchestrator | Picks the next task, runs one stage, checks the result, moves the task | Requirement: plain code; every side effect behind one interface |
| Agent runtime | Runs one phase without a person and returns structured output | Headless Claude Code, `claude -p` **(reference)**. The properties: an output schema, allow and deny tool lists, a budget, a model choice, tool hooks, a stream log |
| Worktrees | One git worktree per task, on its own branch. One shared worktree on the merge base for the gate | Requirement |
| Local environment | The running app for the browser check | Any dev server or stack. Requirement: the factory starts and stops it, and holds a lease |
| Browser automation | A browser that an agent drives through tool calls | Playwright MCP server **(reference)**. The property: an agent can open pages, click, type and save screenshots |
| Dashboard | Board, task page, decisions, evidence, learnings, models, environment | Any web UI. Requirement: it polls, and it never writes the database directly |
| CLI | The same actions as the dashboard, from a terminal or from another agent | Optional, but useful |

**Stack (reference):** TypeScript run with Node type stripping (no build step), Hono, DuckDB, zod, React and Vite for the dashboard, Jest for the factory's own tests, headless Claude Code, the `gh` CLI, a Playwright MCP server with a pinned version.

**Paths (requirement):** keep the database, the artifacts and the task worktrees outside the repository (reference: a folder in the user's home directory). A branch change or `git clean` must not delete them.

---

## 3. The lifecycle

A task moves through a fixed line of stages. Two stages sit off the line: **escalated** (a person must decide) and **blocked: environment** (the local environment did not start or the browser could not sign in). One pure module defines every stage, every move on success, every move on failure and every human decision.

### Stage machine

```mermaid
stateDiagram-v2
    [*] --> backlog
    backlog --> scoping: worktree ready
    scoping --> scope_review: supervised, or open questions
    scoping --> design: signoff or autonomous, no questions
    scope_review --> design: approve
    scope_review --> scoping: request changes
    design --> design_review: supervised
    design --> test_writing: signoff or autonomous
    design_review --> test_writing: approve
    design_review --> design: request changes
    test_writing --> test_writing: new tests have type faults
    test_writing --> implementing: tests fail for the right reason
    implementing --> test_writing: locked tests are wrong
    implementing --> implementing: gate fails
    implementing --> reviewing: gate passes
    implementing --> browser_check: light round, normal risk, visible change
    implementing --> pull_request: light round, normal risk, no visible change
    reviewing --> implementing: blocking findings
    reviewing --> browser_check: approve, visible change
    reviewing --> pull_request: approve, no visible change
    browser_check --> implementing: a criterion fails
    browser_check --> blocked_env: environment down or sign-in fails
    browser_check --> pull_request: all criteria pass or untestable
    browser_check --> pr_review: check-only round
    blocked_env --> browser_check: approve (retry)
    blocked_env --> implementing: request changes
    pull_request --> pr_review: draft PR pushed
    pr_review --> implementing: changes requested
    pr_review --> browser_check: comment (check only)
    pr_review --> done: merged by a person
    pr_review --> escalated: closed without merge
    escalated --> backlog: request changes, before code exists
    escalated --> implementing: request changes, code exists
    escalated --> retry_stage: approve
    done --> [*]
```

`retry_stage` means "the stage that escalated". The orchestrator stores it when it escalates. Any agent stage can also escalate (section 4.14). The diagram leaves out these arrows to stay readable.

### Stages

| # | Stage | Actor | What happens | Ends when |
| --- | --- | --- | --- | --- |
| 1 | `backlog` | factory | Makes the worktree and the branch, installs dependencies | The worktree exists |
| 2 | `scoping` | agent | Reads the ticket, writes the solution doc, lists open questions | Valid output |
| 3 | `awaiting_scope` | person | Approves the scope or answers questions | A decision |
| 4 | `design` | agent | Writes the design, the task list and a browser plan. The factory takes "before" pictures | Valid output, no questions |
| 5 | `awaiting_design` | person | Checks the plan and the before pictures (supervised mode only) | A decision |
| 6 | `test_writing` | agent | Writes failing tests | The tests exist, have no type faults and fail |
| 7 | `implementing` | agent | Makes the locked tests pass and finishes the task list | The gate passes |
| 8 | `reviewing` | agent, read only | Reviews the diff | No blocking finding |
| 9 | `browser_check` | agent | Checks each acceptance criterion in a real browser | Each criterion passes or is untestable |
| 10 | `pr` | agent, then factory | The agent writes the title and body. The factory commits, pushes and opens a draft PR | The draft PR exists |
| 11 | `awaiting_pr_review` | person | Reviews on the code host or on the dashboard | Merged, closed, or a review round |
| 12 | `done` | factory | Runs the retro | |
| - | `escalated` | person | Retries the stage, or sends changes | A decision |
| - | `blocked_env` | person | Fixes the environment, then retries | A decision |

### Human decisions

There are three decisions: **approve**, **request changes** (a comment is required) and **comment**. A decision that the current stage does not allow returns HTTP 409 and changes nothing.

| Stage | Approve | Request changes | Comment |
| --- | --- | --- | --- |
| Scope review | design | scoping | added to the feedback |
| Design review | test writing | design | added to the feedback |
| Escalated | retries the stage that escalated | implementing if code exists, else the stage that escalated | added to the feedback |
| Blocked: environment | browser check (retry) | implementing | added to the feedback |
| PR review | not allowed (a person merges on the code host) | implementing, as a review round | a browser check only, no code change |

Rules that the real runs added:

- **Approve with open questions needs answers.** If the agent left questions, an approval without a comment returns HTTP 400. Without this rule, the next phase asked the same questions again.
- **Request changes on an escalated task goes to implement when code exists.** The first version sent it to the backlog. That redid the scope, the design and the tests for a small fix.
- **A comment at PR review means "check only".** People typed check requests into comments, and no agent received them. Now a comment at PR review starts a browser check round that reports back and changes no code.
- **Questions get their own run.** People typed questions into "request changes", which started a code round. A separate "ask a question" action now starts a read-only run that answers on the dashboard (section 4.11).
- **There is no approve at PR review in the factory.** On some code hosts the author of a pull request cannot request changes on it, and the factory opens the PR as its operator. So the dashboard offers "request changes" for the operator, and the code host's own review works for everyone else.

---

## 4. The phases

Every agent phase has the same shape:

- **One new agent run** in the task's worktree. No session is shared between phases.
- **A prompt** that names the phase, the ticket and any feedback. The prompt can start with a phase skill that people also use (reference: the repository's own scope, design, implement, review and document skills). One set of instructions then serves people and the factory.
- **A system prompt addition** for headless work (section 5.4). It replaces the parts of the skills that expect a person.
- **An output schema.** The agent runtime refuses to finish until the output matches.
- **An allow list and a deny list of tools.** Anything not allowed is refused, so a run never stops at a permission prompt.
- **A budget** in money and **a model**.
- **A check by the orchestrator** that ends the phase. The orchestrator never trusts what the agent says about its own checks.

### 4.1 Backlog: set up

| | |
| --- | --- |
| Purpose | Give the task an isolated place to work |
| Inputs | The task (ticket key, or title and description), any stack blocker |
| Actions | Fetch the base branch. Make a worktree on a new branch from the base branch, or from the blocker's branch head for a stacked task. Install dependencies |
| Ends when | The worktree exists. The orchestrator stores the branch and the path |
| Failure | Any error escalates the task |

Learned:

- A new worktree has no installed dependencies, so tests and commit hooks fail. Install them at set up.
- Use the install mode that the local environment needs. A package manager mode that does not hoist (for example pnpm's global virtual store) breaks packages that import dependencies they do not declare. The local environment then fails to start, and the failure looks like an environment problem.
- One task per ticket. A second task for the same ticket would reuse the worktree and the branch, so the API refuses it until a person deletes the first task.
- A branch name can depend on the ticket type, which is not known before scoping. Nothing is committed before the PR stage, so scoping can rename the branch safely.

### 4.2 Scoping

| | |
| --- | --- |
| Purpose | Turn the ticket into a solution doc with testable acceptance criteria |
| Inputs | The ticket from the issue tracker, the codebase, feedback from a scope review |
| Tools | Read only, issue tracker read, write to the design docs folder only |
| Output | See below |
| Ends when | Valid output. Questions stop the task at scope review in every mode. In autonomous mode the decider answers them first |
| Failure | A failed run escalates |

```json
{
  "title": "string: the ticket title",
  "summary": "string: five short sentences or fewer",
  "solutionDoc": "string: path of the doc it wrote",
  "questions": ["string"],
  "needsBrowser": "boolean: the change has a visible effect",
  "ticketType": "task | fix"
}
```

Learned:

- **Take the title from the tracker.** A task created from a ticket key alone has the key as its title. Scoping reads the ticket, so the orchestrator copies the real title when the current title is the key. A title that a person typed stays.
- The prompt says that the factory already searched the base branch and the open pull requests for this ticket. Without that, agents spent turns on the search.
- Do not let the agent propose ticket changes. Suggested ticket wording goes into the PR description.
- If the ticket points to a pull request that the agent cannot read, the agent writes its own fix and does not ask about it.

### 4.3 Scope review (gate)

A person reads the solution doc and the open questions. Supervised mode always stops here. Sign-off and autonomous modes stop here only when scoping left questions that nobody answered. An approval with open questions must carry the answers. The answers go to design as feedback.

### 4.4 Design

| | |
| --- | --- |
| Purpose | Decide how to build it: the design, the task list and the browser plan |
| Inputs | The solution doc, the codebase, feedback |
| Tools | Read only, issue tracker read, write to the docs folder |
| Output | See below |
| Ends when | Valid output and no questions. Supervised mode then stops at design review |
| Failure | Open questions escalate the task (after the decider in autonomous mode). A failed run escalates |

```json
{
  "summary": "string",
  "tasksDoc": "string: path of the task list",
  "questions": ["string"],
  "needsBrowser": "boolean",
  "browserPath": "string: the page to start from",
  "browserPlan": [
    { "criterion": "string", "path": "string", "steps": "string: how to reach the state to check" }
  ]
}
```

**Before pictures.** When the design needs a browser and has a plan, the orchestrator takes the local environment lease and starts the environment on the merge base worktree. A capture-only agent opens each planned screen and saves one screenshot per criterion, with the exact criterion text. These are evidence, not a gate: if the environment does not start, the task moves on and records why. If the lease is busy at design time, the browser check takes the before pictures later, after its own pass.

Learned:

- **A browser plan cuts cost.** Without a plan, the browser check explored freely and cost about a third of the task. With one entry per criterion (page, steps), it follows the plan and explores only when a step fails.
- **Show the before pictures at design review.** On the first real ticket, both review rounds were visual polish that the acceptance criteria did not describe. A person who sees the current screen before implementation catches these earlier.
- The plan must use pages and data that exist in the local environment.

### 4.5 Design review (gate, supervised only)

A person checks the plan and the before pictures. Approve goes to test writing. Request changes goes back to design with the comment.

### 4.6 Test writing

| | |
| --- | --- |
| Purpose | Write tests that fail now and pass when the change is correct |
| Inputs | The task list, the design, feedback (including test fixes from implement) |
| Tools | Read, write, edit, run tests, typecheck and lint. No production code changes by instruction |
| Output | See below |
| Ends when | The orchestrator confirms: the files exist, the new tests have no type faults, and the tests fail. It then records them as locked files |
| Failure loops | Type faults: back to test writing, with the errors. Missing files, tests that already pass, or questions: escalate |

```json
{
  "summary": "string",
  "testFiles": ["string: paths from the repository root"],
  "noTestsReason": "string: optional",
  "questions": ["string"]
}
```

Checks by the orchestrator, in order:

1. **No tests, with a reason.** If `testFiles` is empty and `noTestsReason` is set, the task goes on with no locked files. The reason goes into the PR body.
2. **The files exist.** Otherwise escalate.
3. **Type check the new tests** against the merge base. Errors that point to code that implement will add are expected. Every other new type error is a fault, and the task goes back to the test phase with the error text.
4. **Red check.** Run the new tests. If they pass, they do not test the change, so escalate. If they fail, lock them.
5. **Skip the red check when code exists.** When the task came back from implement with test fixes, the code is already there, so the tests should pass. The implement gate runs them instead.

**Locked tests, and the four learned exceptions.** The implement phase must not edit a locked test (section 4.7). Strict locking failed in four ways, so the implementation has these exceptions:

| # | Exception | Why |
| --- | --- | --- |
| a | "No unit tests, because ..." is a valid output | Sometimes a lint rule or the browser check is the failing check. Forcing a unit test produced useless tests |
| b | Type errors for code that does not exist yet are expected | A test written first refers to a new property, export, argument or relative module. **Reference (TypeScript):** error codes TS2339, TS2353, TS2305, TS2551, TS2554, TS2555, TS2614, TS2724, and TS2307 for a relative module. Any other type error is a fault, and the test phase must fix it before the tests lock. Implement cannot fix a locked file |
| c | Implement can say "these locked tests are wrong" | Implement returns `testFixes`. The task goes back to the test phase with the fixes as feedback. This counts as an attempt. When it returns, the red check is skipped (step 5) |
| d | A change request at PR review unlocks the tests | A request such as "merge these two props" can need a test change. A person now reviews the whole PR, so the lock has done its job |

Note on (d): in the reference code, a change request from the dashboard clears the locked list. A change request read from the code host review (polling) starts a review round but does not clear the list. Treat both the same in a new build.

Learned:

- **Feedback must reach the test phase.** In one task the test writer ignored the type errors three times. Its prompt had no feedback block. Every phase that can loop must print its feedback.

### 4.7 Implement

| | |
| --- | --- |
| Purpose | Make the locked tests pass and finish the task list |
| Inputs | The design, the task list, the locked file list, feedback (gate output, review findings, browser failures, decider answers, review notes) |
| Tools | Read, write, edit, run tests, typecheck and lint. A hook refuses edits to locked files |
| Output | See below |
| Ends when | The orchestrator runs the gate (section 7) and it passes. The orchestrator then runs the risk check |
| Failure loops | Gate fails: back to implement with only the new errors, up to the attempt limit (reference: 3), then escalate. Test fixes: to test writing. Questions: escalate |

```json
{
  "summary": "string",
  "questions": ["string"],
  "followUps": ["string: work for a later ticket, listed in the PR"],
  "testFixes": ["string: optional, one per wrong locked test"]
}
```

**The locked-file hook.** The orchestrator writes the locked list to a file in the run folder and passes a settings file with a pre-tool-use hook on edit and write tools. The hook resolves the target path against the worktree. If the path is locked, it exits with code 2 and a message: "this file is locked; change the code under test". The agent runtime then refuses the tool call and shows the message to the model. **(Reference:** Claude Code `PreToolUse` hook, which works with `--setting-sources project` and `--settings`.**)**

Learned:

- The prompt tells the agent that the factory compares failures with the merge base. Without this, agents asked "does this also fail on the base branch?" and stopped.
- A light review round (section 4.11) can skip the read-only review when the round's own diff is normal risk.

### 4.8 Review

| | |
| --- | --- |
| Purpose | A read-only review of correctness, integration risk and simplicity |
| Inputs | The diff against the base branch, the ticket |
| Tools | Read only, git read commands, issue tracker read |
| Output | `{ "verdict": "approve" \| "request_changes", "summary": "string", "blocking": ["string: file:line and the problem"] }` |
| Ends when | Verdict approve and no blocking items |
| Failure loops | Blocking items go to implement as feedback, within the attempt limit |

Learned:

- Review is the phase that reads the most context. **Reference:** it stays on the default model, not on the stronger reasoning model.
- Skip it for a small, normal-risk review round. A person reviews the PR anyway, and the browser check sees the change.

### 4.9 Browser check

| | |
| --- | --- |
| Purpose | Show each acceptance criterion working in the real app |
| Inputs | The browser plan, the start page, review notes, the locked environment URL |
| Tools | Read only, issue tracker read, the browser automation tools |
| Output | See below |
| Ends when | Every criterion passes or is untestable |
| Failure loops | A failing criterion goes to implement with the evidence. Blocked (cannot sign in, page does not load, environment did not start): `blocked_env` |

```json
{
  "summary": "string",
  "blocked": "boolean",
  "criteria": [
    {
      "criterion": "string",
      "pass": "boolean",
      "untestable": "boolean: optional",
      "evidence": "string",
      "screenshots": ["string: absolute paths"]
    }
  ]
}
```

Sequence:

1. Take the environment lease. If another task holds it, wait.
2. If the environment answers but the factory did not start it, do not use it. Record who owns the port and wait (section 10).
3. Start the environment from the task worktree, as its own process group. Wait until every health URL answers, or stop waiting as soon as the process exits.
4. Run the browser agent with the plan and any review notes.
5. Move each reported screenshot into the artifacts and label it `AFTER: PASS|FAIL: <criterion>`.
6. If there are no before pictures yet, stop the environment, start it on the merge base and take them.
7. Always stop the environment and free the lease, also on errors.

Learned:

- **One screenshot per criterion.** Take a second one only when a criterion covers more than one screen. More pictures cost money and reviewer time.
- **"Untestable" is not a failure.** Some criteria need a user role or data that the local environment does not have. The agent marks these untestable and names the test that covers them. The PR body lists them, so a person checks them.
- **Review notes win over the saved plan.** When a person rescopes at PR review, the agent follows the request. A criterion that the request removes is reported as untestable with the evidence "removed by the reviewer".
- **A review round checks only what changed.** It checks the reviewer's requests and the criteria they affect.
- **A check-only round reports and stops.** It goes back to PR review with its findings in the run. A person decides whether they need a change.
- **Screenshots go to the artifacts, not the commit.** The reference browser server writes a named screenshot into the workspace root, which is the task worktree, not into its output folder. The orchestrator moves each one. Without this, screenshots would go into the commit.

### 4.10 Pull request

| | |
| --- | --- |
| Purpose | Publish the change as a draft pull request |
| Inputs | The diff, the repository's PR format |
| Tools (agent) | Read only. The agent writes only the title and the body |
| Output | `{ "title": "string", "body": "string" }` |
| Actions (factory) | Remove any attribution line that the agent added, add the factory footer, commit with a fixed message, push, open a draft PR (or update the body of the existing one) |
| Ends when | The draft PR exists |

**The factory footer** is in every PR body. It states:

- that the factory raised the PR and which task it is;
- that the gate compared lint, type errors and changed tests with the merge base;
- the risk level, and for high risk each reason and path;
- the estimated agent cost;
- stacking state (stacked on which branch, or moved onto the base branch after which merge, and which files had conflicts);
- the "no unit tests" reason, if any;
- each criterion that was not checked in the browser, with the reason;
- follow-ups from implement.

Learned:

- **Name the head branch.** The code host CLI uses the checked-out branch by default. A rename can make it differ from the pushed branch.
- **Keep the body true on every push.** A later round updates the body, so the risk, cost and follow-ups match the new diff.
- **Images.** The reference code host CLI cannot upload images. The dashboard copies the before and after pictures into one folder, named `NN-before-<criterion>.png` and `NN-after-<criterion>.png`, and opens it. A person drags the files into the PR description. The code host uploads them, and each file name becomes the alt text.
- **Dry run.** A switch makes the stage write the body to the artifacts and stop before commit, push and PR. Use it for the first runs in a new codebase.

### 4.11 PR review (person)

The orchestrator polls each open PR (reference: every 2 minutes). It reads the PR state, the reviews and the line comments that are newer than the last push.

| PR state | Next |
| --- | --- |
| Merged | done |
| Closed without merge | escalated |
| Changes requested | implementing, as a review round, with the review text as feedback and as review notes |
| Open, no new request | stay |

**Review rounds.** A change request at PR review (from the code host or the dashboard) starts a review round:

- The round number and its notes are stored. The PR body gets a "Review rounds" list.
- Implement runs with the notes. The gate runs.
- **Light round:** if the round's own diff (the change since the last push) is normal risk under the policy (no protected path, within the size limits), the read-only review is skipped. The browser check, if the change is visible, checks only the requests.
- **The PR agent does not run again.** The factory keeps the first title and body and appends the rounds.
- The push updates the same PR.

Note: the reference code skips the PR agent for every review round, not only for small ones. The size check decides only whether the read-only review runs.

**Check-only round.** A comment at PR review starts a browser check with the comment as review notes. It reports and goes back to PR review. No code changes.

**Ask a question.** A person can ask a question about the change from the task page. A read-only run reads `git diff` against the base branch and the code around it, and answers with `file:line` references. The answer shows on the task page. The task does not move. (Reference budget: 1 USD.)

Learned:

- Before light rounds, each small styling round cost a full loop of about 4 to 5 USD.
- People put questions into "request changes" until there was a separate question action.

### 4.12 Merge and done

A person merges on the code host. The poll sees the merge and moves the task to done. Done starts the retro. Done also releases any task that depends on this one (section 9).

### 4.13 Retro

| | |
| --- | --- |
| Purpose | Propose what later tasks should know |
| When | After a task moves to done or escalated |
| Inputs | The task's stage moves, its failed runs and gate runs, the human feedback, the escalation reason, the current learnings file |
| Tools | Read only. No tool servers |
| Output | `{ "learnings": [ { "summary": "string, under 30 words", "kind": "factory" \| "codebase", "target": "string" } ] }`, at most 3 items |
| Budget | 0.5 USD (reference) |

The retro proposes nothing when the problems were specific to the ticket or are already covered. A failed retro must not change what happens to the task. Section 11 describes what happens to the proposals.

### 4.14 Escalated and blocked: environment

**Escalated** means a person must decide. The orchestrator escalates when:

- an agent run fails (crash, budget exceeded, no valid output);
- a phase has questions that nobody can answer (after the decider in autonomous mode);
- the test phase wrote no usable files, or the new tests already pass;
- a stage reaches the attempt limit;
- the PR is closed without a merge;
- the orchestrator itself throws an error during a step.

The orchestrator stores the reason and the stage that escalated. The dashboard shows the reason word for word. Approve retries that stage. Request changes goes to implement if code exists, else to the stage that escalated. Either decision resets the attempt count and lets the decider run again.

**Blocked: environment** means the browser check could not run: the environment did not start, sign-in failed or the page did not load. This is not a failure of the change and does not count as an attempt. The dashboard shows the end of the environment log and a clear message (VPN, expired single sign-on token, missing certificate, ports in use). Approve retries the browser check cheaply. Request changes goes to implement.

---

## 5. The orchestrator

### 5.1 The loop

- A timer ticks (reference: every 5 seconds). If the loop is running and no tick is in progress, it takes **one step**.
- **The next task** is the ready task in a factory stage (backlog to PR) that is not already running, with the oldest `updated_at`. So tasks interleave: each step moves a different task forward.
- A second timer polls open pull requests (section 4.11).
- The loop starts paused. A person starts it from the dashboard or the CLI. A setting can start it with the server.
- A person can step one task now. In the reference code this runs beside the loop, on a different task.

Known limit: one step at a time across all tasks. A long browser check (several minutes for the environment to start) blocks unrelated steps. A future version can run read-only phases in parallel (section 19).

### 5.2 One step

```text
step(task):
  if backlog                 -> set up worktree
  if stacked and blocker done -> restack (section 9)
  if browser_check           -> browser check sequence (section 4.9)
  if pr and light round       -> publish with the stored body
  else                        -> run the agent for the stage, then check its output
  on any error                -> escalate with the error message
```

After an agent run:

1. If the run failed, escalate.
2. If there are questions and the mode is autonomous, run the decider (section 6).
3. Apply the stage's check (section 4). Move the task on success. On failure, add the feedback, count the attempt and move by the failure rule.

### 5.3 The side-effect boundary

Every side effect goes through one interface: run an agent, make a worktree, prepare the base worktree, branch head, restack, push, retarget a PR, rename a branch, diff, round diff, gate, type check tests, run tests, commit and push, create a draft PR, update a PR body, PR status, and the environment controller (start, health, busy, owner, running, log tail, stop).

**Requirement:** the stage logic never calls a shell directly. Tests then use fakes for each effect, including a fake agent runtime that writes a stream log in the real format. The factory's own tests run the real spawn, log and parse path against that fake.

### 5.4 The headless run contract

The reference runs each phase as one `claude -p` process with these flags:

| Flag | Why |
| --- | --- |
| `--strict-mcp-config --mcp-config <file>` | Loads only the tool servers in the file. **One turn with all the user's servers cost 3.18 USD. Seven turns with only the tracker server cost 0.28 USD.** |
| `--setting-sources project` | Leaves out the user's personal settings and plugins |
| `--permission-mode dontAsk` | Refuses every tool that is not allowed, so the run never waits for a person |
| `--allowedTools`, `--disallowedTools` | The phase's tool lists |
| `--append-system-prompt-file <file>` | The headless rules plus the approved learnings |
| `--json-schema <schema>` | Structured output that the orchestrator can check |
| `--max-budget-usd <n>` | Stops the run after the turn that goes over. Set it below the real limit |
| `--output-format stream-json --verbose` | A line-per-event log. The orchestrator reads the last `result` event for the output, cost, turns and session id |
| `--settings <file>` | The locked-file hook (implement only) |
| `--model <name>` | The phase's model |

**Tools that no phase gets (requirement):** ask the user; start a subagent (a subagent has its own context and can take a run over its budget); `git commit`, `push`, `reset`, `checkout`; the code host CLI; the command that starts the local environment; the package install command.

**The headless rules file** (reference: `prompts/headless.md`) tells every agent:

- No person reads this session. Do not ask. Put questions in `questions` and stop.
- At a "pause for review" step, put what you would show in `summary` and continue.
- Do only the phase in your prompt.
- Do not commit, push, open a PR or post to any service. The orchestrator does these.
- Do not start the local environment. The orchestrator gives you the URL.
- Do not edit locked files.
- Work in the current directory. Run `git` without `-C`, because the allow list matches one command at a time and does not match `git -C <path>`. Do not chain commands with `;` or pipes for the same reason. Use the read and search tools to read files.
- Keep `summary` to five short sentences or fewer.

**Ticket images.** Every prompt also says how to save a ticket image (section 10.6) and lists the images already saved for the task.

**Long text in the dashboard.** Agent summaries and questions show as lists, not as alert paragraphs. Long alert boxes were hard to read.

### 5.5 Restart safety

- On open, the store marks every run still `running` as `error` ("the factory stopped during this run").
- On start, the server frees an environment lease left by a stopped server and stops the environment process group that it records.
- **Operating rule:** restart the server only when no run is running and no task holds the environment lease. The reference enforces the delete case in the API (no delete while a run is running). It does not enforce the restart rule in code. A person or a helper skill checks it.

### 5.6 Models per phase

Each phase has its own model. The reference default: a stronger reasoning model for scoping, design and the decider (judgement-heavy, little context); the default model for test writing, implement, review, browser check and the PR text (context-heavy). A person sets the models per phase on the dashboard. The saved choice wins over environment variables and survives a restart. Each run records its model, so cost per model per phase can be compared. A typo in a phase name in the configuration stops the server at start.

---

## 6. Autonomy modes and the decider

Autonomy is chosen per task and defaults to supervised. In every mode a person reviews and merges the pull request.

| Mode | Scope review | Design review | Questions from agents | PR |
| --- | --- | --- | --- | --- |
| `supervised` (default) | always | always | a person answers at the gate | a person reviews and merges |
| `signoff` | only if scoping left questions | skipped | a person answers. Scoping questions stop at scope review. Questions in later phases escalate | a person reviews and merges |
| `autonomous` | only if the decider hands a question to a person | skipped | the decider answers, once per stage | a person reviews and merges |

**The decider** is a read-only agent. It runs when a phase returns questions in autonomous mode:

- Inputs: the questions, the phase's summary, the ticket, the repository's docs and instructions files, the existing code.
- It prefers the smallest change that meets the acceptance criteria and gives each answer with a reason.
- It sets `needsHuman` only when nothing in the ticket, the code or the repository rules settles the question **and** a wrong answer would cost more than one review round to undo. Examples: money, legal text, security, stored data.
- Output: `{ "summary": "string", "decisions": [ { "question": "string", "answer": "string", "needsHuman": "boolean" } ] }`.
- If every decision is settled, the answers become feedback, the decisions are stored and shown on the task page, and an event is recorded. Scoping then moves to design. Any other stage runs again with the answers.
- If the run fails, returns nothing, or any decision needs a person, the stage takes its normal human path.
- **Once per stage.** The decider does not run twice for the same stage, so a loop of questions reaches a person. A human decision resets this.

Learned: questions stopped tasks for a person even when the code or the ticket settled them. The decider removed most of these stops.

Version 1 planned that autonomous tasks would ship on their own unless high risk. Version 2 does not merge in any mode. The risk level only labels the PR.

---

## 7. The gate

The orchestrator runs the gate itself after each implement run. It does not trust the agent's report of its own checks.

**Requirement: judge the change, not the base branch.** The base branch moves while a task runs, and it can carry type errors and failing tests. On the first real run, a correct change was escalated twice: once because the whole-repo type check failed on the clean base branch, and once because an unrelated test that already failed on the base branch ran.

### Steps

| Step | Pass when |
| --- | --- |
| Diff | All files are staged, then diffed against the **merge base** of the task branch and the base branch (not the base branch tip) |
| Lint | The linter exits 0 on the changed script files |
| Type check | For each changed package: no more type errors and no more escape hatches than on the merge base. Escape hatches are counted per kind (reference: `as any`, `ts-ignore` and similar) |
| Tests | Tests related to files changed since the merge base pass, or every failing test file also fails on the merge base |

Note: in the reference code the lint step is not compared with the base. Any lint error in a changed file fails it. The type and test steps are compared.

### Details that matter

- **The base worktree.** One shared, detached worktree on the merge base. The gate makes it only when it needs it (a package to type check, or a failed test). It installs dependencies only when the merge base moves. The first build takes minutes.
- **Self-repair.** The base folder can lose its `.git` link (for example after a clean-up). Then it is not a worktree any more. The gate removes it, prunes git's worktree list, and makes it again.
- **Show only new type errors.** The count step gives only numbers. When counts rise, the gate runs the type checker on the change and on the base, keeps the errors in the changed files, and removes the base's errors. It matches errors **without line and column**, because the change moves lines. The agent sees only the new errors (up to 30). Before this, agents spent turns on errors that were already on the base.
- **Real paths.** Test reports use real paths. On some systems a temp folder is a symbolic link, so worktree paths and report paths differ. Resolve both before you compare.
- **Close the run record.** If the gate throws, the orchestrator closes its run record as `error` before it escalates. Otherwise the run stays `running` with nothing behind it.
- **Test phase type check.** The test phase uses the type step alone, on the new test files, with the "not yet implemented" errors allowed (section 4.6).

### Failure feedback

Each failed step becomes one feedback item: the step name and its output, cut to the end. Feedback is cleared when the gate passes.

---

## 8. Risk policy

The risk check is deterministic. No model is used. It runs on the diff after the gate passes, and again on the round diff for light rounds.

A change is **high risk** if any of these is true:

1. A changed path matches a pattern in `alwaysHuman`.
2. A test file is deleted (`*.test.*`, `*.spec.*`, `__tests__/`, `e2e/`).
3. More than `maxChangedFiles` files change (reference: 20).
4. More than `maxChangedLines` lines change (reference: 400).

**Exemption (learned):** tests that the factory's own test phase wrote and locked do not count as changed tests. Before this, every test-first task was high risk. A deleted locked test still counts.

**Effect:** the PR footer and the task page show the level and each reason. A person reviews every PR, so high risk does not add a gate. A team that adds automatic approval later can use the same check.

**Integrity (requirement):** the server checks the policy file against a schema at start and refuses to start if it is not valid. A typo must never loosen what needs a person.

**Globs:** `**` matches any depth, and `**/` also matches zero folders. `*` and `?` never cross `/`.

### Starter rules

Translate the paths to your repository. Start with these kinds:

| Pattern kind | Reason |
| --- | --- |
| The factory folder and its policy file | Changes the factory or its policy |
| Agent instruction files and skills, every `AGENTS.md` or equivalent | Changes what agents do |
| `**/*.test.*`, `e2e/**`, test configuration | Changes the tests that judge the work |
| Lint configuration, `tsconfig*.json`, type check baselines | Changes the rules that judge the work |
| `**/package.json`, lockfile, workspace configuration | Adds or changes dependencies or scripts |
| CI configuration, deployment, infrastructure as code | Changes how code ships |
| `CODEOWNERS` | Changes ownership |
| `**/auth/**`, payment paths, core business processing | Touches money, security or customer flows |
| `**/migrations/**` | Changes stored data |
| `**/.env*` | Touches secrets |

Consider generating rules from `CODEOWNERS` (owned paths need a person) and making the size limits per package.

---

## 9. Dependencies and stacking

A task can wait for another task. A dependency has a mode:

| Mode | The dependent task starts when | What it builds on | After start |
| --- | --- | --- | --- |
| `merged` (default) | the blocker is done (merged) | the base branch | |
| `pr` | the blocker reaches PR review | the base branch | the blocker going back for changes does not stop it |
| `stack` | the blocker reaches PR review | the blocker's branch head | the blocker going back for changes does not stop it |

**Requirement: `pr` and `stack` gate only the start.** A blocker often goes back to implement for a review round. In the first version, that stopped dependents that had already started.

Dependencies can be given at creation or added later. **Watch the race:** a task added without blockers is ready at once, and the loop can start it before a blocker added a moment later is stored. Give blockers in the create request when you can.

### Stacking

A stacked task:

- branches from the blocker's branch head and records that commit;
- diffs, runs the gate and opens its PR against the blocker's branch;
- shows "stacked on X: merge that PR first" in its PR footer.

When the blocker merges, the orchestrator moves the dependent's own change onto the base branch:

```mermaid
flowchart TD
    A["Blocker task reaches done (merged)"] --> B["Dependent's next step or PR poll"]
    B --> C["Stage all, then diff since the recorded blocker head<br/>= the dependent's own change, as one patch"]
    C --> D["Fetch base branch, hard reset the worktree onto it"]
    D --> E{"git apply --3way --index"}
    E -- "clean" --> F{"Dependent at PR review?"}
    F -- "no" --> G["Continue the current stage on the new base"]
    F -- "yes" --> H["Full gate against the base branch"]
    H -- "fails" --> I["Implement, with the gate output as feedback"]
    H -- "passes" --> J["Commit, push with --force-with-lease,<br/>retarget the PR to the base branch"]
    E -- "conflicts" --> K["Leave conflict markers in the files.<br/>Retarget the PR. Reset attempts"]
    K --> L["Implement, with the list of conflicted files as feedback"]
    L --> M["Full gate, review, browser check, PR again.<br/>Push with --force-with-lease"]
```

Why one patch and not a rebase: a rebase stops once per commit with conflicts. One patch of the whole change has one conflict step, and the agent resolves it once. This was proven on a three-level stack.

Why `--force-with-lease`: the moved branch no longer contains the commits on the remote, so it must replace them. The lease refuses the push if someone else pushed in the meantime.

The PR footer then says "moved onto the base branch after X merged" and lists the files that had conflicts, so a person checks them.

---

## 10. Local environment and browser verification

### 10.1 One environment, one lease

When the local environment uses fixed ports, only one copy can run on a machine. The factory then holds a **lease** in the store. The browser check, the before capture and a person's manual start all take the same lease. The lease records the task (or none for a person) and the process id.

Requirements learned:

- **Free a lease left behind.** On start, the server stops the environment that a stale lease records, then frees the lease. Otherwise every browser check waits for ever.
- **Never trust "the environment is up" if the factory did not start it.** Once, a person's own dev server answered on the ports, and the factory tested that server instead of the task's code. Now, if any health URL answers and the factory holds no running environment, the browser check looks up the process that listens on the port, shows its command line, and waits.
- **Stop the whole process group.** Start the environment as its own process group. To stop it, signal the group, wait for every member (not only the leader), then kill the group. A process manager that restarts its children can keep them alive after the leader exits.
- **Two environments at once** (a person's and the factory's) work only if every port comes from configuration. Fixed ports anywhere make this impossible.
- **Stop waiting early.** If the environment process exits during start (for example its start script checks the VPN or credentials and exits), stop waiting at once and go to `blocked_env` with the end of the log.
- **Name the cause.** VPN down, expired single sign-on tokens and a flaky certificate service caused most `blocked_env` states. Each needs a clear message and a cheap retry (approve), not an escalation.

### 10.2 The browser automation server

- Pin its version.
- Start it from a folder outside a large monorepo. Started inside, the package runner read every workspace and took about 15 seconds, which passed the tool server start limit (reference: 30 seconds) while the environment loaded the machine. Started outside, it took under 1 second.
- Run it headless, accept the local self-signed certificate, and give it an output folder in the run's artifacts.
- **Sign-in.** If the app binds its session to a key that cannot leave the browser profile, a saved cookie file does not work. A person signs in once in a fixed browser profile, and the browser check reuses that profile. Otherwise use an isolated profile.

### 10.3 Evidence

- Labels: `BEFORE: <criterion>` and `AFTER: PASS|FAIL: <criterion>`, with the exact criterion text from the plan, so before and after pair up.
- The task page shows one row per criterion of the latest check, with the newest before picture for the same criterion. Failed criteria come first. At design review, before any check, it shows the before pictures alone.
- Only screenshots that a criterion names are recorded, so a reviewer knows what each one proves.
- A person can delete a screenshot that does not help.

### 10.4 Pictures for the pull request

See section 4.10: one folder, files named after the criterion, dragged into the PR by a person, because the code host CLI cannot upload images. A manual upload flow was built first and removed.

### 10.5 Optional: make the UI easy to observe

Version 1 built a runtime verification framework: each component root emits `data-verify-*` attributes that describe its state, named fixtures (including edge-case "probes") mount it in isolation, invariants check the DOM, and one code path serves CI, the browser and people. The version 2 implementation did not need it, because it checks a large existing app through its normal pages. In a new or small app, this framework makes the browser check cheaper and less flaky: the agent reads a state attribute instead of guessing from pixels. See version 1, section 7.

### 10.6 Ticket images

Images in a ticket arrive in the agent's tool output as links that need the tracker's sign-in. The agent cannot open them.

The reference solution:

1. A newer tracker API gives the agent a short-lived download URL for an attachment.
2. One download script is on the agent's allow list. It accepts only `https` URLs on the tracker's hosts, only `image/*` content, at most 20 MB, and writes only into the task's `attachments` folder (absolute path, folder name checked). It prints the saved path.
3. After each run, the orchestrator registers new files in that folder as task artifacts. Later phases get the list in their prompt and open the images with the read tool. The dashboard shows them.

This replaced a manual upload by a person, which was slow and often forgotten.

---

## 11. The learnings loop

```text
task done or escalated -> retro run (read only, max 3 proposals)
  -> dashboard: a person edits, approves or rejects each one
  -> apply:
       kind "factory"  -> appended to the learnings file that every run reads
       kind "codebase" -> one draft PR that adds the lines to the target AGENTS.md files
```

- **Factory learnings** are about how the phases should work. They go into a short prompt file (reference: `prompts/learnings.md`). Every run appends it to the system prompt after the fixed rules. **Keep this file short.** It costs tokens in every run.
- **Codebase learnings** are facts about the repository that every agent and person should know. The target is the nearest instructions file above the code the fact is about. Approved lines go out as one draft PR on a fresh branch from the base branch, so a person reviews them like any rule change. Instructions files are high risk in the policy.
- **What did not work:** version 1 saved every "request changes" comment as a learning. Nearly all were specific to one task ("the empty state is missing"). They were noise. Only the retro proposes learnings now, and it is told to propose nothing for ticket-specific problems.
- **Prefer a check.** When a learning can be a lint rule, a test or a type, make that change instead.

---

## 12. Data model

One file, one writer. The reference uses DuckDB, which allows one read-write process per file. This matches the design: only the server opens it.

| Table | Key columns | Notes |
| --- | --- | --- |
| `tasks` | `id`, `ticket_key`, `title`, `description`, `stage`, `autonomy`, `branch`, `worktree`, `pr_number`, `attempts`, `cost_usd`, `context` JSON, `created_at`, `updated_at` | `context` holds the working state (below). One task per ticket key |
| `task_deps` | `task_id`, `blocked_by`, `until` (`pr`, `merged`, `stack`) | The task list query computes `ready` |
| `runs` | `id`, `task_id`, `stage`, `kind`, `status` (running, passed, failed, error), `model`, `session_id`, `cost_usd`, `turns`, `log_path`, `output` JSON, `summary`, `started_at`, `ended_at` | One row per agent run or check. Kinds: agent, decider, question, retro, before, verify, red-check, worktree, publish |
| `events` | `id` (sequence), `task_id`, `ts`, `type`, `payload` JSON | Add-only audit log |
| `artifacts` | `id`, `task_id`, `run_id`, `kind` (screenshot, attachment, log, doc, report), `path`, `label` | Paths are relative to the artifact root |
| `feedback` | `id`, `task_id`, `source` (dashboard, pr_review), `decision`, `comment`, `created_at` | Every human decision |
| `learnings` | `id`, `task_id`, `summary`, `kind` (factory, codebase), `target`, `status` (open, approved, rejected), `applied`, `evidence` JSON, `created_at` | `applied` says where an approved one went |
| `leases` | `resource`, `task_id`, `pid`, `acquired_at` | One row per shared resource (the local environment) |
| `settings` | `key`, `value` JSON | The saved models per phase |

**Event types:** `task_created`, `stage_changed` (`{from, to, by}`), `autonomy_changed`, `run_started`, `run_finished`, `artifact_added`, `artifact_removed`, `human_feedback`, `decisions_made`, `before_capture_skipped`.

**Task context fields** (reference): locked files, no-tests reason, feedback, review notes, open questions, decider stages used, decisions, needs-browser, browser path and plan, before captured, risk, untested criteria, follow-ups, light round, rounds, check-only, first PR title and body, last review time, stack state (`stackedOn`: task, branch, commit), force push, restacked (after, conflicts), code exists, environment wait message, escalation reason, escalated-from stage.

### Rules that matter

- **One connection, a queue.** All requests share one connection. Every statement goes through one promise queue. A transaction holds the queue until it commits. Without this, statements from two requests run inside each other's transactions.
- **Moves are compare-and-set.** A stage move gives the expected current stage. If the stage is different, nothing changes. Two writers then cannot both move a task.
- **Context updates merge.** An update merges new keys into the stored context, inside a transaction.
- **Migrations in place.** `CREATE TABLE IF NOT EXISTS` plus `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. Test them against a file made with the old schema.
- **Run cost rolls up.** Finishing a run adds its cost to the task in the same transaction.
- **Interrupted runs** become `error` on open (section 5.5).
- **Delete is complete.** Deleting a task removes its rows in every table and its artifact folder, and is refused while a run is running.

---

## 13. API

All routes are under `/api` and take and return JSON. Every input is checked against a schema. Errors are `{ "error": "<message>" }`. The server binds to `127.0.0.1` only.

| Method | Path | Body | Success | Errors |
| --- | --- | --- | --- | --- |
| GET | `/api/health` | | `200 {ok}` | |
| GET | `/api/tasks` | | `200 TaskSummary[]` with `blocked_by` and `ready` | |
| POST | `/api/tasks` | `{title, description?, ticketKey?, autonomy?, blockedBy?}` | `201 Task` in backlog | `400` input, `409` the ticket already has a task |
| GET | `/api/tasks/:id` | | `200 {task, runs, events, artifacts, feedback, pipeline}` | `404` |
| DELETE | `/api/tasks/:id` | | `200 {deleted}` | `404`, `409` a run is running |
| POST | `/api/tasks/:id/decision` | `{decision, comment?}` | `200 {task}` | `400` no comment for request changes, or approve with open questions and no answers; `404`; `409` not allowed in this stage |
| PUT | `/api/tasks/:id/autonomy` | `{autonomy}` | `200 Task` | `400`, `404` |
| POST | `/api/tasks/:id/step` | | `202` (runs one step now) | `404` |
| POST | `/api/tasks/:id/questions` | `{question}` | `202` (starts a read-only question run) | `400`, `404` |
| POST | `/api/tasks/:id/blockers` | `{blockedBy, until?}` | `201` | `400` unknown blocker or self, `404` |
| DELETE | `/api/tasks/:id/blockers/:blocker` | | `200` | |
| POST | `/api/tasks/:id/pr-screenshots` | | `200 {dir, files}` (copies and opens the folder) | `404` |
| DELETE | `/api/artifacts/:id` | | `200` (removes the row and the file) | `404` |
| GET | `/api/runs` | | `200 Run[]` (newest 100) | |
| GET | `/api/runs/:id` | | `200 {run, log}` (log as readable entries) | `404` |
| GET | `/api/learnings` | | `200 Learning[]` | |
| PUT | `/api/learnings/:id` | `{summary?, kind?, target?, status?}` | `200` | `400`, `404` |
| POST | `/api/learnings/apply` | | `200 {factory: n, pr: number \| null}` | `500` |
| GET | `/api/policy` | | `200 RiskPolicy` | |
| GET, PUT | `/api/orchestrator` | `{running}` | `200 {running}` | `400` |
| GET, PUT | `/api/models` | `{model, phaseModels}` | `200 Models` (saved) | `400` unknown phase or model name |
| GET | `/api/env` | | `200 {lease, up}` | |
| POST | `/api/env/start` | | `202` | `409` lease held |
| POST | `/api/env/stop` | | `200` | refused if a task holds the lease |
| GET | `/artifacts/*` | | the file, with a content type | `404`, also for paths outside the artifact root |

Artifact paths must be relative and stay inside the artifact root. Resolve the path and compare its prefix with the root plus a separator.

The CLI (reference: a `factory` command) wraps these routes: add, list, show, approve, changes, step, after, unblock, start, stop, env. A helper skill lets an interactive agent session drive the factory through the CLI, never through the database. The skill must not approve or request changes unless the person says so.

---

## 14. Dashboard

The dashboard polls the API. Polling works through any proxy or tunnel. It never writes the database directly.

| Page | Content |
| --- | --- |
| Board | Tasks by stage, what waits for a person, blocked and ready tasks, the loop switch, new task form (ticket key or title and description, autonomy, blockers) |
| Task | Pipeline progress for the task's mode; a decision card for the current gate (approve, request changes, comment or "ask for a browser check"); open questions as a list; decisions the decider made; high-risk reasons; before and after evidence per criterion; "get screenshots for the PR"; ticket images; "ask a question about the change" with the answers; runs with model, cost, turns and a link to the log; history |
| Run | One run's readable log and output |
| Learnings | Proposed learnings to edit, approve or reject; "apply" for approved ones |
| Models | The model for each phase, saved |
| Environment | Lease holder, up or down, start and stop |

UI details worth copying:

- Long agent text shows as lists, not as long alert paragraphs.
- The pipeline view leaves out gates that the mode skips, but keeps a gate the task sits in (the mode changed mid-flight). It leaves out the browser check when the change has no visible effect.
- No emoji in the UI. Headless browsers on servers often have no emoji font, so screenshots show empty boxes.

---

## 15. Cost and budgets

### Per-run budgets (reference, USD)

| Run | Budget |
| --- | --- |
| Scoping | 3 |
| Design | 4 |
| Test writing | 5 |
| Implement | 8 |
| Review | 3 |
| Browser check | 5 |
| Before capture | 5 |
| PR text | 1.5 |
| Decider | 1.5 |
| Question | 1 |
| Retro | 0.5 |

The budget flag stops a run only after the turn that goes over, so the real cost can be a little higher. A run that hits its budget escalates. There is no per-task budget yet (section 19). Each run records its cost, and the task shows the total. The PR footer shows the estimate.

### Measured cost

| Case | Cost |
| --- | --- |
| A tiny change (a helper with tests), clean run | about 2 USD |
| Simple UI tickets, end to end | about 4 to 10 USD |
| Tasks that hit broken tests, stale plans or environment problems | about 15 to 27 USD |
| The first real ticket, before the fixes in this version: 38 runs, 11 human decisions | about 26 USD |
| One small review round before light rounds | about 4 to 5 USD |
| One turn with all the user's tool servers loaded | 3.18 USD |

**Most cost came from factory bugs, not the work.** On the first ticket, about a quarter of the cost and half of the human decisions came from factory defects. Most of the rest came from full loops for small review rounds. The biggest savings, in order: load only the needed tool servers; compare with the merge base; light review rounds; a browser plan; the decider.

If the agent runtime runs on a subscription, the rate limit is the real limit, not the money. Measure several tasks before you let the loop start by itself.

---

## 16. Security

| Control | How |
| --- | --- |
| API exposure | The server binds to `127.0.0.1` and has no login. Reach it only from the machine or through the dashboard proxy |
| Remote viewing | If you share the dashboard, put a login in front of it (for example a named tunnel with single sign-on). Never expose the API directly. Version 1, section 11 describes a tunnel with a password |
| Agent writes | Agents cannot commit, push, call the code host CLI, post to services, install packages or start the environment. The orchestrator does these from fixed templates |
| Agent reads | Each phase loads only its tool servers. Tracker access is read only |
| Downloads | One script, an allow list of tracker hosts, images only, a size cap, one target folder per task |
| Locked tests | A pre-tool-use hook refuses edits |
| Input checks | A schema on every route. Artifact paths are confined to the artifact root |
| Policy integrity | An invalid policy stops the server. The policy, the headless rules and the tool lists are high risk, so a person reviews any change to them |
| Credentials | The server pushes and opens PRs with the operator's credentials. Use dry run until you trust it |
| Merge | Never by the factory |

A change to the policy file, the headless rules or the tool lists changes what an agent can do without a person. Treat it like a change to production access.

---

## 17. Adopting the factory in a codebase

Do these steps in order. Each step gives you something that works.

1. **Write down the gate.** Find the commands for lint on files, type check per package (with counts you can compare), and tests for files changed since a commit. If the type checker reports only text, write a small script that prints `{ total, hatches }` as JSON for one package.
2. **Make a clean merge base possible.** Check that a second worktree with its own dependencies works and that its tests run. Measure how long the first install takes.
3. **Write the risk policy.** Start from section 8. Translate the paths. Add your money, security and data paths. Check it against a schema at start.
4. **Write the headless rules file.** Start from section 5.4. Add the repository's own rules that agents broke in early runs.
5. **Reuse the phase skills that people use.** If the repository has scope, design, implement, review and PR skills, call them from the phase prompts. Do not fork them. The headless rules override the parts that expect a person.
6. **Build the store, the API and the lifecycle module.** Test the lifecycle as pure functions. Test the API in process with an in-memory database.
7. **Build the orchestrator with fakes.** Put every side effect behind one interface. Test each stage, each failure loop and each human decision with fakes, including a fake agent runtime that writes a real stream log.
8. **Run the first phases for real, in dry run.** Scoping to implement on one small task with no ticket. Expect to find gate defects. Fix them in the factory, not in the task.
9. **Add review and the PR stage.** Keep dry run on until the PR body is right. Then open one real draft PR.
10. **Add the local environment.** Make the start command, the health URLs and the stop safe for a process group. Add the lease, the port-owner check and `blocked_env`. Make every port come from configuration if you can.
11. **Add the browser check.** Pin the browser server version and start it outside the repository. Solve sign-in (a fixed profile if the session cannot be copied). Add the browser plan to design, and the before capture.
12. **Add autonomy modes and the decider.** Start with supervised. Move to sign-off for simple tickets, then autonomous, as the clean-approval rate rises.
13. **Add dependencies, then stacking.** Prove a two-level stack before you rely on it.
14. **Add the retro and the learnings page.** Keep the learnings file short.
15. **Watch the cost per task.** If a task costs more than about three times the simple-ticket cost, look for a factory bug first.

### Gotchas to expect

- The base branch is not green. Plan for it from day one (section 7).
- Large monorepos: tool server start times, workspace reads by package runners, and install modes that do not hoist.
- Shared machines: never stop processes by name. Stop only process groups that the factory started.
- The agent runtime's allow list matches one shell command at a time. Tell agents not to chain commands.
- A test runner can set environment variables (for example a module loader in `NODE_OPTIONS`) that break child processes in your own tests. Clear them for child processes.

---

## 18. Lessons table

| # | Problem | Fix |
| --- | --- | --- |
| 1 | A headless run loaded all the user's tool servers. One turn cost about ten times more | Load only the phase's servers (strict tool server configuration) and only project settings |
| 2 | The gate failed a correct change because the base branch had type errors | Compare type error and escape hatch counts with a merge base worktree |
| 3 | The gate failed a correct change because an unrelated test already failed on the base | A failed test file counts only if it passes on the merge base |
| 4 | Comparing with the base branch tip counted other people's commits | Diff against the merge base |
| 5 | No failed test matched on the base | Resolve real paths of both worktrees before you compare report paths |
| 6 | The agent saw every type error in the package, old and new | Show only new errors, matched without line and column |
| 7 | A crashed gate left a run "running" | Close the run record as `error` before you escalate |
| 8 | The base worktree lost its git link | Detect it, remove the folder, prune, make it again |
| 9 | New tests had type faults that implement could not fix (locked) | Type check the tests before you lock them. Allow only "not yet implemented" errors |
| 10 | Some changes have no useful unit test | Accept "no unit tests, because ..." from the test phase |
| 11 | Locked tests were wrong and no implementation could pass them | Implement returns test fixes. The task goes back to the test phase. Skip the red check on return |
| 12 | A reviewer's change request needed a test change | A change request at PR review unlocks the tests |
| 13 | The test writer ignored errors three times | Its prompt had no feedback block. Every looping phase prints its feedback |
| 14 | Request changes on an escalated task redid scope and design | Go to implement when code exists |
| 15 | People typed check requests into comments, and no agent saw them | A comment at PR review starts a check-only browser round |
| 16 | People typed questions into request changes | A separate read-only "ask a question" run |
| 17 | A small styling round cost a full loop | Light rounds: no read-only review for a normal-risk round diff, no new PR agent |
| 18 | The browser check explored freely and cost a third of the task | Design writes a browser plan, one entry per criterion |
| 19 | Visual polish showed up only at PR review | Before pictures at design time, and a design review in supervised mode |
| 20 | Questions stopped tasks for a person when the code settled them | A read-only decider in autonomous mode, once per stage |
| 21 | The next phase asked again questions that the gate left open | Approving with open questions needs answers in the comment |
| 22 | A task made from a ticket key kept the key as its title | Take the title from the tracker at scoping |
| 23 | A blocker going back for changes stopped started dependents | `pr` and `stack` dependencies gate only the start |
| 24 | A blocker added right after create came too late | Give blockers in the create request |
| 25 | A rebase of a stacked branch stopped at each commit | Re-apply the dependent's own change as one patch with a three-way apply |
| 26 | A person's dev server was tested instead of the task's code | Check the port owner, never trust an environment the factory did not start |
| 27 | A stale lease blocked every browser check after a restart | Free it and stop its environment on start |
| 28 | The environment's process manager restarted children after a stop | Signal the whole group, wait for all members, then kill the group |
| 29 | The environment failed to start after install | Do not use a non-hoisting store when packages import undeclared dependencies |
| 30 | The browser tool server timed out at start inside the monorepo | Start it from outside the repository, pin its version |
| 31 | VPN, expired single sign-on and certificate problems looked like failures | A separate `blocked_env` stage with the log tail and a cheap retry |
| 32 | Screenshots went into the task worktree and nearly into the commit | Move each reported screenshot to the artifacts |
| 33 | Criteria that need missing roles or data failed the check | Mark them untestable with the covering test. List them in the PR |
| 34 | A person rescoped at PR review, and the browser check followed the old plan | Review notes win over the saved plan |
| 35 | The code host CLI cannot upload images | One folder of named files for a person to drag into the PR |
| 36 | Ticket images were links that agents could not open | A short-lived URL plus one allowed download script with strict limits |
| 37 | Every change request saved as a learning was noise | A retro proposes at most 3, a person approves each |
| 38 | The PR body had two attribution lines | Remove the agent's line, add the factory footer |
| 39 | The code host CLI used the wrong head branch after a rename | Name the head branch explicitly |
| 40 | A subagent took a run over its budget | Deny subagents in every phase |
| 41 | The allow list refused `git -C` and chained commands | Tell agents to run one command at a time in the current folder |
| 42 | Every test-first task was high risk | Exempt the factory's own locked tests from the test-file rule |
| 43 | Shared single-writer database connection interleaved transactions (version 1) | One queue; a transaction holds it |
| 44 | `SELECT *, f(x) AS x` returned the raw column in DuckDB (version 1) | `SELECT * REPLACE (f(x) AS x)` |
| 45 | Emoji rendered as boxes in headless screenshots (version 1) | Plain symbols |
| 46 | Ports were taken on a shared machine (version 1) | Configurable ports; never stop processes by name |
| 47 | `localhost` resolved to IPv6 while the API listened on IPv4 (version 1) | Proxy to `127.0.0.1` explicitly |

---

## 19. Not built yet and open questions

| Item | Scope |
| --- | --- |
| Parallel steps | Run read-only phases (scoping, design, review, decider, retro, questions) for other tasks while a browser check holds the environment. Needs per-task resources for everything else |
| Parallel environments | Ports from configuration for the app and for any test containers, then one lease per environment |
| Per-task budget | A total cost limit per task that escalates when reached |
| Light-round size | Decide per round whether the PR agent runs, not only the review |
| Unlock on code host change requests | Clear the locked list for change requests read from the code host, as for the dashboard |
| Restart guard | Refuse a restart in code while a run is running or a lease is held |
| More than one app surface | A design output that names the surface (for example admin app or shop) so that the browser check starts the right extra servers under the same lease |
| Automatic approval | Use the risk level to approve low-risk PRs automatically. Needs a measured clean-approval rate |
| Staging and post-deploy checks | From version 1: deploy, verify, revert, kill switch |
| Trust ramp | From version 1: suggest a mode per ticket type from measured outcomes |

Open questions:

- Which clean-approval rate, over how many tasks, should move a ticket type from supervised to sign-off, and from sign-off to autonomous?
- Should the decider's answers go into the PR body so that a reviewer sees them?
- How short must the learnings file stay before the gain stops? When should old lines move into checks or instructions files?
- What is the right attempt limit per stage? The reference uses one limit (3) shared by all stages, reset at publish and at human decisions.
- How should the factory handle a ticket that needs a database migration or other stored-data change, which the risk policy always flags?

---

## 20. Configuration reference

The names are the reference names. A new build can use other names.

| Setting | Default (reference) | Purpose |
| --- | --- | --- |
| `FACTORY_HOME` | a folder in the home directory | Database, artifacts and worktrees |
| `FACTORY_REPO` | the repository that holds the factory | Repository to make worktrees from |
| `FACTORY_BASE` | `main` | Base branch |
| `FACTORY_DB` | `<home>/<repo>.duckdb` | Database file |
| `FACTORY_PORT`, `FACTORY_DASHBOARD_PORT` | configurable | API and dashboard ports |
| `FACTORY_POLICY` | the policy file in the factory folder | Risk policy |
| `FACTORY_TICK_MS` | 5000 | Loop interval |
| `FACTORY_PR_POLL_MS` | 120000 | PR poll interval |
| `FACTORY_MAX_ATTEMPTS` | 3 | Attempts before escalation |
| `FACTORY_MODEL` | the default model | Model for phases with no own setting |
| `FACTORY_PHASE_MODELS` | stronger model for scoping, design, decider | `phase=model` pairs. Saved dashboard choices win |
| `FACTORY_CLAUDE_COMMAND` | `claude` | Agent runtime command |
| `FACTORY_DRY_RUN_PR` | unset | `1`: no commit, push or PR. The body goes to the artifacts |
| `FACTORY_AUTOSTART` | unset | `1`: start the loop with the server |
| Environment start command | the repository's dev command | Starts the local environment |
| Environment health URLs | the app's URLs | Must all answer before the check starts |
| Environment start timeout | 300000 ms | Time for the environment to start |
| Browser base URL | the app's URL | Where the browser check starts |
| Browser profile | unset | A signed-in browser profile folder to reuse |
