# Spec: planning agents (product manager and conductor)

> Status: draft, 2026-11-13. Extends `docs/AUTONOMOUS-OPERATION.md` and `docs/PLAN.md` §3.
> Reference output: `specs/content-platform.md` and `specs/content-platform.tickets.json` (issues #3 to #13) were written by hand in exactly the shape this spec asks the PM agent to produce. They are its golden example and a test fixture.

## Problem Statement

The factory can build a single ticket, but someone still has to turn an idea into a spec, split the spec into tickets with the right order, file them on GitHub, and feed them to the factory one by one. Today a person (with Claude in a chat) does that by hand: the content platform took a spec, ten tickets, eleven issues and a JSON plan. That work is repeatable, and it is the bottleneck between "we want X" and "the factory is building X".

## Solution

Two agents in front of the factory, both driven by plain code like the rest of it:

1. **Product manager (PM) agent.** Given an idea (a rough GitHub issue, or a draft spec file), it writes a spec in the repository's spec format and a ticket plan: vertical-slice tickets with acceptance criteria and blocking edges. Code checks the plan. If it passes, the factory files the spec and tickets as GitHub issues and creates one factory task per ticket, with its blockers, so the factory builds them in order.
2. **Conductor agent.** A scheduled, read-mostly agent that runs the programme through the `factory` CLI: it starts PM runs for new ideas, handles escalated tasks (retry, send back with changes, split, or hand to a person), and reports. It never touches git, GitHub or the database.

Every write to GitHub or the factory is done by code from fixed templates. The agents only return JSON.

## User Stories

People with ideas
1. As a team member, I want to open a GitHub issue with the label `factory:intake` describing what I want, so that the factory plans and builds it without me writing tickets.
2. As a team member, I want to drop a draft spec into the specs folder and run one command, so that a larger piece of work is planned the same way.
3. As a team member, I want the PM to write the spec in our format (problem, solution, user stories, implementation and testing decisions, out of scope), so that every piece of work is described the same way.
4. As a team member, I want my intake issue to be linked to the spec issue and the tickets it produced, so that I can follow what happened to my idea.
5. As a team member, I want to change the spec file and re-run the PM, so that tickets are updated instead of duplicated.

The product manager agent
6. As the PM agent, I want the existing specs, the open and closed issues, and the codebase, so that I do not plan work that exists or conflicts with it.
7. As the PM agent, I want a fixed output schema for the spec and the ticket plan, so that code can check my work.
8. As the PM agent, I want to put open questions in my output, so that the decider (or a person) answers them before anything is filed.

The factory (code)
9. As the factory, I want to check every plan before filing it (schema, coverage, acyclic blockers, sizes, no duplicates), so that a bad plan never reaches GitHub.
10. As the factory, I want to file the spec as a parent issue and the tickets in dependency order, so that every "Blocked by" names a real issue.
11. As the factory, I want to create one task per ticket with its blockers in the same request, so that the loop never starts a ticket before its blockers are done.
12. As the factory, I want to start a task only when all its blockers are merged, so that tickets are built in order.
13. As the factory, I want a hidden marker in each issue linking it to its spec and ticket key, so that re-running a plan updates issues instead of creating new ones.
14. As the factory, I want plan runs, checks and filings recorded like any other run, so that their cost and history show on the dashboard.

The conductor
15. As the conductor, I want one CLI command that lists what needs a decision, so that each of my runs starts from the same view.
16. As the conductor, I want to retry an escalated task once when the cause looks transient (the app did not start, a flaky check), so that the factory keeps moving without a person.
17. As the conductor, I want to send an escalated task back with a concrete change, or split it into smaller tickets through the PM, so that a stuck task becomes doable.
18. As the conductor, I want to hand a task to a person with a notification when it touches money, security, stored data or legal text, or when I have already tried once, so that people decide what agents should not.
19. As the conductor, I want to halt the factory when I am unsure, so that nothing harmful continues while no one is watching.
20. As the conductor, I want my reasoning and every action stored as a run, so that people can audit what I did.

Operators
21. As an operator, I want the PM and the conductor to use the factory's model per phase (Fable by default), so that I control their cost like every other phase.
22. As an operator, I want a dry-run switch that writes the plan and the issue bodies to the artifacts without filing anything, so that I can trust the PM before it posts.
23. As an operator, I want the API to refuse actions an agent may not take (merge, resume after a halt, change policy), so that the limits do not depend on prompts.

## Implementation Decisions

Inputs
- **Intake issue:** a GitHub issue with the label `factory:intake`. The factory polls for them (same poll as PRs). One plan per intake issue.
- **Draft spec file:** any file under `specs/` without a matching tickets file, started with `factory plan specs/<file>.md`.

The PM run (a new agent phase `planning`, default model Fable, budget 4 USD)
- Read-only tools plus write access to `specs/` only. Same headless rules and denied tools as every phase.
- Its prompt includes the repository's `to-spec` and `to-tickets` skills as the format guide, with the headless rules overriding their interactive steps (no quiz, questions go in the output).
- Output schema (the shape of `specs/*.tickets.json`, plus the spec text):

```json
{
  "summary": "string",
  "questions": ["string"],
  "spec": { "path": "specs/<slug>.md", "title": "string" },
  "tickets": [
    {
      "key": "string: <PREFIX>-NN, stable across re-runs",
      "title": "string",
      "size": "S | M | L",
      "blockedBy": ["key"],
      "build": "string: the end-to-end behaviour, no file paths",
      "criteria": ["string: one testable acceptance criterion"],
      "phaseModels": { "phase": "model id, optional overrides" }
    }
  ],
  "deferred": ["string: spec items left out, with the reason"]
}
```

Plan checks (code, in order; any failure goes back to the PM with the failures as feedback, within the attempt limit)
1. The output matches the schema, and the spec file exists with every section of the spec template.
2. Every ticket has at least one acceptance criterion, a size, and a unique key.
3. Every `blockedBy` key exists in the plan or is an already-filed ticket; the graph has no cycles.
4. No ticket is size L with more than eight criteria (split it); no more than 15 tickets per plan.
5. Every user story number in the spec is mentioned by at least one ticket's criteria or listed in `deferred` (coverage).
6. No ticket duplicates an open issue (same marker, or a near-identical title).

Questions go to the decider first, as in every phase. If any remain, the plan escalates.

Filing (code; `FACTORY_DRY_RUN_PLAN=1` writes bodies to the artifacts instead)
- Labels: `factory`, `ready-for-agent`, `size:<S|M|L>`, and a label named after the spec.
- The spec becomes a parent issue whose body is the spec text plus a ticket checklist; tickets are filed in dependency order with "Parent" and "Blocked by" sections and the marker `<!-- factory-spec: <spec path>#<key> -->`.
- Re-running a plan diffs it with the filed issues by marker: new keys are created; changed keys are edited only while their task is still in backlog; removed keys are listed for a person to close. The factory never closes an issue.
- The intake issue gets a comment linking the spec issue, and the label `factory:planned`.
- The plan file (`specs/<slug>.tickets.json` with issue numbers) is committed through the normal factory PR flow, so it is reviewed like code.

Dependencies (new in the factory)
- A `task_deps` table (`task_id`, `blocked_by`, `until`: `merged` by default; `pr` and `stack` later, per BUILD-SPEC v2 §9).
- `POST /api/tasks` takes `blockedBy`; the task list returns `blockedBy` and `ready`; the orchestrator's queue takes only ready tasks.
- The CLI `add` takes `--after <task or #issue>`, repeatable.

The conductor (a new agent kind `conductor`, default model Fable, budget 1.5 USD per run)
- Runs on a schedule (default every 10 minutes) or on demand; one run at a time.
- Tools: `Bash(factory:*)`, Read, Grep, Glob. Everything else denied. `FACTORY_ACTOR=agent:conductor`.
- One tick, and the rules it follows, are in `docs/AUTONOMOUS-OPERATION.md` §7. Its output (`summary`, `actions` with reasons, `handedToPerson`) is stored as a run.
- The API enforces its limits by actor (§4 there): one retry per escalation reason, at most two change requests per task, no merge, no resume, no policy or budget changes.

API and CLI additions
- `POST /api/plans` (`{ source: "specs/x.md" | "#12" }`), `GET /api/plans`, `GET /api/plans/:id` (plan, checks, filing result).
- `factory plan <spec|#issue>`, `factory plan show <id>`, `factory add --after`, `factory notify`, `factory halt`, `factory resume` (person only).

## Testing Decisions

- The plan checks are pure functions, tested with the content-platform plan as the valid fixture and broken copies of it (a cycle, a missing blocker, an uncovered user story, a ticket with no criteria) as invalid fixtures.
- Filing is tested through a fake GitHub effect that records issue bodies, labels and order; one test checks that a re-run updates instead of duplicating.
- The PM and the conductor are tested like other phases: scripted fake agent output through the orchestrator, checking the moves, the stored runs and the API's refusals for the conductor's actor.
- Dependencies are tested in the orchestrator: a blocked task is never picked, and it becomes ready when its blocker reaches done.

## Out of Scope

- Planning across several repositories.
- Estimating cost or time per ticket.
- `pr` and `stack` dependency modes (they follow BUILD-SPEC v2 §9 later).
- A dashboard page for editing plans by hand (the JSON file and the issues are the editing surface).

## Further Notes

- The content-platform plan was filed by a one-off script; the filing code here replaces it and must produce the same issue bodies for the same plan.
- The PM's spec and tickets live in `specs/`, which the risk policy should mark as always needing a person when changed by any task other than a planning run.
