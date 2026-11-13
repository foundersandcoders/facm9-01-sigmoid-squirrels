# Plan: from product spec to an autonomous content pipeline

> Status: draft, 2026-11-13. Builds on `BUILD-SPEC.md` (factory v2) and keeps `BUILD-SPEC-v1.md` for the verification framework and tunnel notes.

## 1. What we are building

Two systems. The first one builds the second.

```mermaid
flowchart TB
    subgraph Build["Build side: software generation loop"]
        Spec[/"Product spec<br/>specs/*.md"/]
        PM["Product manager agent<br/>spec -> issue plan"]
        Issues[("GitHub Issues")]
        Factory["Software factory (v2)<br/>issue -> draft PR"]
        Person1(["Person: approves the plan,<br/>reviews and merges PRs"])
        Spec --> PM --> Person1 --> Issues --> Factory --> Person1
    end

    subgraph Run["Run side: agentic publication system (what the factory builds)"]
        Research["Research system<br/>task-based agent runs"]
        CDB[("Content store<br/>DuckDB")]
        Editorial["Editorial orchestrator<br/>stage machine + checks"]
        CMS["EmDash CMS<br/>(own SQLite)"]
        Site["Frontend<br/>Astro pages from EmDash"]
        Person2(["Person: editorial review<br/>(per autonomy mode)"])
        Research --> CDB --> Editorial
        Editorial -- "REST API: drafts, schedule, publish" --> CMS --> Site
        Editorial <--> Person2
    end

    Factory -. "merged PRs change" .-> Run
```

The diagram you sketched maps onto it like this:

| Your box | In this plan |
| --- | --- |
| Software factory | `BUILD-SPEC.md` v2, with GitHub Issues as the tracker and a PM agent in front |
| Orchestration layer | Two deterministic orchestrators with the same shape: the factory (code) and the editorial orchestrator (content) |
| Agentic research system, task-based subagents | Research runs that the editorial orchestrator fans out, one headless run per subtask |
| Database | DuckDB for factory state and for the content store |
| CMS | EmDash, which keeps its own database (see 4.1) |
| Publication | Editorial stages ending in EmDash schedule and publish calls |
| Frontend | The EmDash Astro site |

## 2. Principles we keep from the factory

The content side reuses the factory principles. Its "PR" is an article and its "merge" is a publish.

1. **Plain code decides what happens next.** Agents research and write. Code checks the results and moves items between stages.
2. **Typed hand-offs.** Each agent run returns JSON that matches a schema. Content items carry structured fields, not only prose.
3. **Checks, not opinions.** An item moves on only after a check that code can run, for example that every claim has a source and every link resolves.
4. **Agents never write to outside services.** The orchestrator files the GitHub issues and makes the EmDash API calls. The PM agent and the research and writing agents only return JSON.
5. **Fully autonomous, with hard limits.** An orchestrator agent drives the factory through its CLI, and the factory merges normal-risk PRs itself. People are needed only for high-risk changes, tripped circuit breakers and hand-offs. See `AUTONOMOUS-OPERATION.md`.
6. **One writer per database.**

## 3. The build side

### 3.1 Product spec

A product spec is a markdown file in `specs/`, written by a person. It has fixed headings, so the PM agent can parse it and a check can confirm the headings are there:

- Goal and users
- Scope, and what is out of scope
- Features, each with acceptance criteria that can be tested
- Constraints (stack, data, privacy, cost)
- Open questions

### 3.2 The product manager agent

This is a new phase that runs before the factory's lifecycle. It works like scoping, at the level of a whole spec.

| | |
| --- | --- |
| Purpose | Turn a spec into an ordered set of issues the factory can build one at a time |
| Inputs | The spec, the codebase, existing open and closed issues, feedback from plan review |
| Tools | Read only, `gh issue list/view` (read). No writes |
| Output | An issue plan (below) |
| Check (code) | Schema valid; every feature in the spec maps to at least one issue; every issue has at least one acceptance criterion; the dependency graph has no cycles and every `dependsOn` exists; no issue duplicates an open one (a spec marker in the issue body) |
| Gate | A person reviews the plan on the dashboard in every mode at first. Approve files it; request changes re-runs the PM with the comment |

```json
{
  "summary": "string",
  "questions": ["string"],
  "issues": [
    {
      "key": "string: stable id within the spec, e.g. SITE-03",
      "title": "string",
      "body": "string: context and approach hints",
      "acceptanceCriteria": ["string"],
      "dependsOn": [{ "key": "string", "until": "merged | pr | stack" }],
      "modelLevel": "fast | balanced | deep",
      "labels": ["string"],
      "size": "S | M | L"
    }
  ],
  "deferred": ["string: spec items left out, with the reason"]
}
```

**Filing (orchestrator, not agent):**

1. Create the issues in dependency order with `gh issue create`. Add a hidden marker `<!-- factory-spec: <spec path>#<key> -->` so a re-run updates issues instead of duplicating them.
2. Write `Blocked by #N` lines and labels (`factory`, `level:<fast|balanced|deep>`, `size:<S|M|L>`).
3. Create one factory task per issue with `ticketKey = #N`, **passing `blockedBy` in the create request** (lesson 24) so the order holds from the first tick.

**Re-running on a changed spec.** The PM sees its earlier issues through the marker. It returns the full plan. Code diffs it against the issues already filed: new keys are created, changed keys are edited only while their task is still in `backlog`, and removed keys are listed for a person to close. The factory never closes an issue itself.

**Sequencing.** The default dependency mode is `merged`, so issues are built one at a time in order. `pr` and `stack` are allowed when the PM marks two issues as independent enough.

### 3.3 Factory changes for this repo

| Spec item | Our choice |
| --- | --- |
| Issue tracker | GitHub Issues through `gh`. Scoping reads the issue with `gh issue view --json` (read-only allow list), so no tracker MCP server is needed |
| Store | DuckDB (already used in v1 code). Factory DB under `FACTORY_HOME`, outside the repo |
| Tests | Keep vitest. The spec names Jest only as a reference choice |
| UI verification | Keep the v1 framework (`src/verify`). The site is new and small, which is the case v2 §10.5 recommends it for |
| Local environment | `apps/site` dev server (Astro on :4321) plus the content server. Ports come from config |
| Browser check sign-in | EmDash admin uses passkeys. Public pages need no sign-in. The admin needs a fixed signed-in browser profile (v2 §10.2), set up by a person once |

### 3.4 What exists vs what v2 needs

| Exists (v1 code, 125 tests) | Needs building |
| --- | --- |
| Task store, API, dashboard, verify framework, risk policy, test runs | v2 lifecycle module (replaces `shared/lifecycle.ts` stages) |
| Basic-auth tunnel access | Orchestrator loop, side-effect interface, fakes |
| | Headless run contract (`claude -p` flags, schemas, budgets, prompts) |
| | Gate against the merge base, red check, locked-file hook |
| | PR stage, PR poll, review rounds |
| | Environment lease, browser check, before and after evidence |
| | Decider, retro, learnings |
| | PM phase, plan review page, issue filing |

## 4. The run side: the content pipeline

### 4.1 Databases

| Store | Engine | Owner (only writer) | Holds |
| --- | --- | --- | --- |
| Factory store | DuckDB | factory server | tasks, runs, events, issue plans |
| Content store | DuckDB | content server | briefs, research runs, sources, claims, drafts, editorial events, publish log |
| CMS | SQLite (EmDash default for Node) | EmDash | published site content, media, users |

EmDash does not support DuckDB. It supports SQLite, D1, PostgreSQL and libSQL. So DuckDB is our working and analytics store, and EmDash is the publishing system of record. **The editorial orchestrator writes to EmDash only through its REST API** (`/_emdash/api/content/{collection}`), never through its database. Each content item stores its EmDash id and `_rev`.

### 4.2 Content lifecycle

The same pattern as the factory lifecycle: a pure module of stages and moves, agent stages ending in code checks, and human gates set by the autonomy mode.

```mermaid
stateDiagram-v2
    [*] --> brief
    brief --> researching: brief accepted
    researching --> drafting: sources pass checks
    researching --> researching: too few sources (retry)
    drafting --> fact_check
    fact_check --> drafting: unsupported claims
    fact_check --> editorial_review: supervised or signoff
    fact_check --> staged: autonomous
    editorial_review --> staged: approve
    editorial_review --> drafting: request changes
    staged --> scheduled: slot assigned
    scheduled --> published: time reached
    published --> [*]
```

| Stage | Actor | Ends when (the check) |
| --- | --- | --- |
| `brief` | person or planner agent | A brief exists with topic, angle, audience and target length |
| `researching` | fan-out of research runs, one per subquestion | At least N distinct sources stored, each with URL, fetch time and quoted excerpt; every URL resolved |
| `drafting` | writer agent | Draft matches the EmDash collection schema; length in range |
| `fact_check` | read-only checker agent, then code | Every claim maps to a stored source excerpt; no unsupported claims |
| `editorial_review` | person (supervised, signoff) | Approve or request changes, with a diff view against the previous draft |
| `staged` | orchestrator | Draft created in EmDash as a **draft** (CLI and API calls must pass draft mode; `content create` publishes by default) |
| `scheduled` | orchestrator | A slot from the publication calendar is assigned |
| `published` | orchestrator | Publish call succeeded and the public URL returns 200 with the title on the page |

**Task-based subagents** are separate headless runs that the orchestrator starts, not in-session subagents. Each run has its own budget and schema, and the orchestrator merges their results. The factory's lesson 40 (subagents breaking budgets) applies here too.

**Publication cycle.** A calendar setting, for example "2 per weekday at 09:00 UTC", lists the slots. The orchestrator publishes at the slot time itself. That way publishing does not depend on how EmDash runs scheduled jobs on Node, which its docs do not say. The schedule is also mirrored in EmDash, so editors can see it in the admin.

### 4.3 Frontend

An Astro site on the EmDash Node starter. Pages are server-rendered from EmDash collections with `getEmDashCollection`. People edit content in the EmDash admin, and the pipeline creates drafts there too.

## 5. Repository layout (proposal)

Everything stays under `sergei/` for now.

```text
specs/                 product specs (input to the PM agent)
factory/               the current server + dashboard, evolved to v2
apps/site/             EmDash + Astro site
apps/content/          content server: editorial orchestrator, research runs, content.duckdb
packages/pipeline/     shared stage-machine runtime (store queue, runs, events, headless runner)
                       extracted when the content orchestrator is built, not before
```

## 6. Milestones

Each milestone ends with something that runs.

| # | Milestone | Done when |
| --- | --- | --- |
| M0 | Spec docs and plan | This file and v2 spec merged |
| M1 | EmDash site, local | `apps/site` scaffolded with the Node starter. One collection for the content type, one designed page. A person registers the passkey, edits and publishes in the admin, and sees the change on the page |
| M2 | Factory v2 core with fakes | Lifecycle module, orchestrator loop, side-effect interface, fake agent runtime. Every stage, loop and decision tested |
| M3 | PM agent + issue filing | A spec becomes a reviewed plan, filed as issues with dependencies, and tasks appear in the factory in order |
| M4 | Factory real phases, dry run | Scoping to implement on one small issue for `apps/site`, then review and PR, then a real draft PR |
| M5 | Content product spec | `specs/content-pipeline.md` written and run through the PM. **From here on, the factory builds the content system** |
| M6 | Browser check on the site | Environment lease, before/after evidence against `apps/site` |
| M7 | Full autonomy | CLI, orchestrator agent, merge policy, breakers (`AUTONOMOUS-OPERATION.md` §8). Dry run until its decisions match a person's on 10 or more tasks |

M1 and M2 are independent and can run in parallel.

## 7. Risk policy additions

Add to `factory.policy.json` (`alwaysHuman`):

- `specs/**`: changes what gets built
- `apps/content/**/publish*`, the publication calendar config: changes what goes live
- `apps/site/astro.config.*`, `apps/site/seed/**`, EmDash schema changes: changes stored content structure
- `**/.env*`: the EmDash encryption key and API tokens

## 8. Open decisions

1. **What the site publishes.** The topic, the audience, and which content types people edit in EmDash. This sets the first collection schema and the research briefs.
2. **Repository (decided).** Stay in `sergei/` on the `sergei/software-factory` worktree for now. Before the factory merges anything for real, decide where its PRs target, so it does not auto-merge into the shared team repo's `main`.
3. **EmDash API token.** The pipeline needs a personal access token with an Editor role. A person creates it. Agents never create credentials.
4. **Deployment target** (Node host or Cloudflare). Not needed until after the local review.
5. **Content autonomy.** At first everything stops at `editorial_review`. What measured rate (for example, approved without edits) unlocks signoff?
