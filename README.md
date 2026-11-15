# Sigmoid Squirrels: regional content platform

`factory/main` is the integration branch for the content platform. A software factory builds it: every change on this branch came from a GitHub issue that the factory took to a tested pull request. The factory itself lives on `main` in `software-factory/`.

The platform publishes events and news for one region. Research agents (not built yet) gather items for the region and send them to a content server. The content server stores and checks them, and an EmDash site publishes them. The region is configuration, so the same code serves any city or area. The demo region is the fictional "Riverbend".

## Architecture

Two loops. The **content loop** runs the platform: every night research agents find events and news, the content server stores and checks them, and the site publishes them through the day. The **build loop** changes the platform's code: the software factory turns GitHub issues into tested pull requests.

```mermaid
flowchart TB
    subgraph CONTENT["Content loop: runs every night, no person needed"]
        direction LR
        SCHED["Nightly scheduler<br/>(planned)"] --> PLAN["Brief planner<br/>region, topics, window<br/>(planned)"]
        PLAN --> RA["Research agents<br/>Claude + web search/fetch<br/>(planned)"]
        RA -- "verified items" --> DA["Designer agent<br/>builds each page from<br/>the UI component catalogue<br/>(planned)"]
        DA -- "ResearchBatch + PageDesign<br/>(research contract)" --> CS
        subgraph CS["Content server: apps/content"]
            direction TB
            ING["Ingest + dedupe<br/>(built)"] --> DB[("DuckDB<br/>items, sources, audit log")]
            DB --> CHK["Editorial checks<br/>(#7, next)"]
            CHK --> PUB["Publisher: drafts to EmDash<br/>(#8)"]
            PUB --> CYC["Publication cycle: slots<br/>(#12)"]
        end
        PUB -- "REST API, drafts only" --> CMS
        CYC -- "publish at slot time" --> CMS
        subgraph SITE["Site: apps/site"]
            direction TB
            CMS["EmDash CMS + admin<br/>SQLite (built)"] --> WEB["Astro pages: home, events, news<br/>(built); rendered from each<br/>item's design (planned)"]
        end
        WEB --> READERS(["Readers"])
        EDITORS(["Editors (optional)"]) -. "edit, unpublish, reschedule" .-> CMS
    end

    subgraph BUILD["Build loop: changes the code"]
        direction LR
        ISSUES[("GitHub issues")] --> SF["Software factory<br/>software-factory/ on main"]
        SF -- "draft PR" --> CI["CI: lint, typecheck, test"]
        CI -- "green: ready" --> MERGE["Merge into factory/main"]
    end
    MERGE -. "ships the code for" .-> CONTENT
```

| Piece | Where it runs | Stores | Talks to |
| --- | --- | --- | --- |
| Research contract (`packages/research-contract`) | A library, used by both sides | Nothing | Defines the brief, items and batches; the JSON Schema is for agents in any language |
| Research agents (planned) | A nightly job on the platform's host | Nothing; they return batches | The web (search and fetch), then the content server's API |
| Designer agent (planned) | The same nightly job | Nothing; it returns a `PageDesign` per item | Only the runner: verified items in, designs out, no web access |
| Content server (`apps/content`) | One process, `127.0.0.1` only | DuckDB: items, sources, the audit log, publications | Receives batches; writes drafts to EmDash's REST API |
| EmDash (`apps/site`) | Inside the Astro server | SQLite: the entries editors see | Serves the admin and the content the pages read |
| Site (`apps/site`) | The Astro server | Nothing of its own | Reads EmDash; readers |
| Software factory (`software-factory/` on `main`) | The team box | Its own DuckDB, outside the repo | GitHub (issues, PRs, CI) and Claude |

The content server is the only writer of its database, and it writes to EmDash only as drafts through the API. Editors keep the final say: an edit or unpublish in the admin is never overwritten. Pages are designed per item from a catalogue of UI components (a structured schema the site renders, never raw HTML). How the nightly research loop and the page designs should work is scoped, as a draft with open decisions, in [`sergei/specs/research-loop.md`](sergei/specs/research-loop.md).

## What's built

All of it is in `sergei/`, a pnpm workspace. The spec is [`sergei/specs/content-platform.md`](sergei/specs/content-platform.md), split into issues #4 to #13 (parent #3).

| Ticket | What | PR |
| --- | --- | --- |
| #4 CP-01 | pnpm workspace and EmDash site skeleton: `events` and `news` collections, region config, server-rendered home page | #15 |
| #5 CP-02 | Research contract: zod schemas and types for the brief, items (event, news), batches and the ingest response, with a generated JSON Schema and demo fixtures | #14 |
| #6 CP-03 | Content server: ingest research batches into DuckDB, with de-duplication, an HTTP API and a CLI | #19 |
| #9 CP-06 | Event pages: upcoming list and event detail | #17 |
| #10 CP-07 | News pages: list and article | #16 |
| #11 CP-08 | Home page: what's on and what's new | #18 |
| #7 CP-04 | Editorial checks and the content lifecycle: required fields, dates, reachable sources, duplicates, with an audit log | #20 |
| #8 CP-05 | Publisher: checked items become EmDash drafts through its REST API; editors' changes are never overwritten | #21 |
| #12 CP-09 | Publication cycle: slots per kind in region time, scheduling, publishing, archiving past events | #22 |
| #13 CP-10 | One start command for the platform, and an end-to-end test from research batch to published page | #23 |

All ten tickets of the spec are merged. Next: the nightly research loop and per-item page designs, scoped as a draft in [`sergei/specs/research-loop.md`](sergei/specs/research-loop.md).

### Layout

| Path | What |
| --- | --- |
| `sergei/packages/research-contract/` | The contract research agents and the content server share: `src/` schemas and parsers, `schema/research-contract.schema.json` (generated, `pnpm contract:schema`), `fixtures/` |
| `sergei/apps/content/` | Content server: `POST /api/batches`, `GET /api/items`, `GET /api/items/:id`, `GET /api/status`, stored in DuckDB; the `content` CLI (`ingest <file>`, `status`) |
| `sergei/apps/site/` | The EmDash site on Astro: `config/region.json`, `seed/`, pages `/`, `/events`, `/events/<slug>`, `/news`, `/news/<slug>` |
| `sergei/specs/` | The content platform spec and its ticket plan |
| `sergei/server`, `cli`, `src`, `shared`, `docs` | The first version of the software factory, kept for reference (see below). Its tests still run in CI |
| `alex/`, `artemis/`, `lois/` | Team members' folders |

## Running it

```sh
cd sergei
pnpm install
pnpm lint && pnpm typecheck && pnpm test   # what CI runs

pnpm platform:dev        # the site and the content server together (SITE_PORT, CONTENT_PORT; EMDASH_TOKEN only if set)
pnpm site:dev            # the site on http://localhost:4321 (SITE_PORT to change it); seeds sample events and news on first start
pnpm content:server      # the content server on http://127.0.0.1:8788 (CONTENT_PORT, CONTENT_DB to change them)
pnpm content ingest batch.json   # send a research batch (format: packages/research-contract/schema/); `pnpm content status` counts items
```

The EmDash admin is at `/_emdash/admin`. Its first admin account is registered with a passkey, in a browser.

CI (`.github/workflows/factory-ci.yml`) runs lint, typecheck and tests on every pull request into `factory/main` and on every push to it.

## How it was built: the software factory

The factory takes a GitHub issue to a pull request with no human input. Every phase is a headless Claude Code agent, plain code checks each result, and a **decider agent** answers the agents' questions. The factory never merges: it keeps its PRs green and marks them ready, and a merge agent merges them. Other agents drive it through one interface, the `factory` CLI and HTTP API (`software-factory/docs/INTERFACE.md` on `main`).

```mermaid
flowchart LR
    PM["PM / orchestrator agent"] -- "factory add --ticket #12 --after #11" --> F
    PM -- "factory events --since N" --> F
    subgraph F["Software factory (no human input)"]
        direction LR
        S["Scope"] --> D["Design"] --> T["Tests<br/>checked, then locked"] --> I["Implement<br/>gate vs merge base"] --> R["Review"] --> B["Browser check"] --> P["Draft PR"]
        Q{{"Decider agent<br/>answers questions"}}
    end
    P -- "CI green: ready for review" --> GH[("GitHub")]
    M["Merge agent"] -- "merges ready PRs" --> GH
    M -- "factory sync (conflicts)" --> F
```

- **Deterministic orchestrator.** Plain code takes one step of a task at a time, runs that stage's agent, checks the result itself and moves the task on. Up to three tasks run at once, and a task starts only when the tickets it depends on are merged.
- **One agent per phase.** Each phase is a fresh `claude -p` run with only its own tools, a JSON output schema, a budget and its own model. Fable runs scoping, design, review and the decider; Opus runs tests, implement, the browser check and the PR text.
- **The decider.** When a phase has questions, a read-only Fable agent answers them. A task stops only when a wrong answer would be costly to undo (money, legal text, security, stored data).
- **Checks run by code, never taken on the agent's word:**

  | Check | What it does |
  | --- | --- |
  | Test check | New tests must type-check, lint cleanly, add no escape hatches, and fail before the change. Then they are locked, so the implementer cannot weaken them |
  | Gate | Lint, plus new type errors, escape hatches and failing tests compared with a clean merge-base checkout, so faults already on the base don't count |
  | Review | A read-only reviewer reads the change against the ticket and its design |
  | Browser check | An agent checks each acceptance criterion in the running site and takes screenshots, before and after |
  | Risk check | Deterministic: a change that is large or touches dependencies, build config, tests, auth, payments, migrations, secrets or CI is marked high risk in the PR |

- **Failures loop back on their own.** A failed check, a failed CI run or a requested change goes back to implement with exactly what failed. A broken locked test goes back to the test phase. Three failed attempts escalate the task, and an orchestrator agent decides what happens next through the CLI.
- **After the PR.** The PR opens as a draft and is marked ready once CI is green. If it conflicts with `factory/main`, the factory re-applies the change onto the latest base: a clean apply is re-checked and force-pushed, and conflicts go to the implement agent, after which the whole pipeline runs again.
- **Skills.** Each phase follows engineering skills (`to-spec`, `codebase-design`, `domain-modeling`, `tdd`, `implement`, `code-review`, `pr`, from mattpocock/skills, MIT).

### The engine

`sergei/` holds the first version of the factory, written in this repo. It is superseded by [s-palmer/software-factory](https://github.com/s-palmer/software-factory), which grew from it and runs the same design, generalised for any TypeScript repository. That copy is on `main` in `software-factory/`, with its config in `factory.config.json` at the root of `main`. Our copy adds fixes found while building this branch: switches for machines that cannot run sandboxes, retrying passing GitHub outages, checking new tests before they are locked, and never staging `node_modules`. `main`'s README says how to run it.

### What it cost

The ten tickets cost $135 of agent time in total, between $7 and $19 each, including every retry and conflict resolution.
