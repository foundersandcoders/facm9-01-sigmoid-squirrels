# Scoping: the nightly research loop

> Status: **draft for decisions**, 2026-11-15. Not ready for agents. Once the open decisions at the end are settled, this becomes a spec and tickets for the software factory, like `content-platform.md`.
> Builds on `content-platform.md`, which fixed the research contract (brief, item, batch) and the content lifecycle, and left the research agents out of scope.

## Goal

Every night, with no person involved, the platform finds what is happening in its region and gets it onto the site:

1. decide what to look for;
2. research it on the web;
3. check what came back;
4. store it, run the editorial checks and make EmDash drafts;
5. publish in the day's slots;
6. report what happened.

Editors can step in at any point, but nothing waits for them.

Steps 4 and 5 are covered by tickets #6, #7, #8 and #12. This document scopes the rest: the scheduler, the briefs, the research agents, checking their output, and the nightly report.

## The nightly run

```mermaid
sequenceDiagram
    autonumber
    participant T as Scheduler (02:00 region time)
    participant N as Nightly runner
    participant A as Research agents (Claude + web)
    participant C as Content server
    participant E as EmDash
    T->>N: start run for date D (lock, halt flag, budget)
    N->>C: known canonical URLs, recent items
    N->>N: plan briefs: kinds x topic groups, windows, excludeUrls
    par one agent per brief
        N->>A: ResearchBrief
        A->>A: web search, web fetch, write items with sources and quotes
        A-->>N: ResearchBatch (JSON)
    end
    N->>N: validate against the contract (one repair turn on errors)
    N->>N: verify sources: fetch each URL, the quoted excerpt must be on the page
    N->>C: POST /api/batches (idempotent: briefId = D + brief key)
    C->>C: dedupe, editorial checks (#7)
    C->>E: drafts (#8)
    Note over C,E: publication cycle (#12) publishes at the day's slots and archives past events
    N->>N: report: items per stage, rejections, cost, failures
```

### 1. Scheduler

- **Recommendation:** a systemd timer, or cron, on the host that runs the content server, calling one idempotent command, `pnpm nightly`. Both the content server and EmDash listen on `127.0.0.1`, so the job has to run next to them.
- **Alternative:** Claude Managed Agents scheduled deployments run the agent on Anthropic's side on a cron schedule. That fits once the platform is deployed and its ingest API can be reached safely from outside. On the team box it can't.
- **The runner owns the run:**
  - a lock, so two runs never overlap;
  - a halt flag in config, the kill switch;
  - a nightly spend cap;
  - a run record in the content server: start, end, briefs, outcome.
- **Safe to re-run:** a re-run for the same date resends the same `briefId`s. The content server's dedupe and `externalId` updates make that safe.

### 2. Brief planner (plain code, no model)

- **Inputs:** the region config, a topic list in config (for example music, theatre, family, sport, food, markets, transport, council, business), and per-kind windows. Events: the next 14 days. News: the last 24 hours.
- **Output:** one `ResearchBrief` per kind and topic group. Each one carries:
  - `maxItems`;
  - `excludeUrls`: canonical URLs already stored, so agents don't repeat known items;
  - the language;
  - `briefId = <date>-<kind>-<group>`.
- **Coverage:** a topic group that has produced nothing for several nights gets a wider window, or is flagged in the report.

### 3. Research agents

- **One agent run per brief**, in parallel with a limit. Each run gets the brief and returns a `ResearchBatch`.
- **Tools:** web search and web fetch only, through the Claude API's server tools (`web_search_20260209`, `web_fetch_20260209`, with `max_uses` and domain allow and block lists). No file, shell or write tools, so a page that tries to instruct the agent has nothing to act through.
- **How to build it:**
  - **Recommendation:** a TypeScript app `apps/research`, using the Anthropic SDK (`@anthropic-ai/sdk`), the Messages API with those server tools, and our own short loop. It is the least code, it's testable with a fake client, and it matches how the content server is built.
  - **Alternative:** the Claude Agent SDK, or headless `claude -p` as the software factory uses. That's more machinery than a search-and-write task needs.
- **Output:** the contract's JSON Schema as the requested output format, then validated again with the contract's zod parsers. An invalid batch gets one repair turn with the field errors. After that the invalid items are dropped and reported.
- **Model:** Claude Opus 5.5 (`claude-opus-5-5`) by default, at adaptive thinking and a moderate effort, with the server-side refusal fallback turned on. Claude Sonnet 5.5 or Claude Haiku 5.5 are cheaper options to measure for the bulk news groups (decision 6).
- **Cost control:**
  - a per-run budget: tokens and `max_uses` on the web tools;
  - the nightly cap in the runner;
  - every run's usage recorded.
  - The Message Batches API halves the cost of non-urgent requests. It's worth measuring for the repair and extraction turns, not for the web research itself.

### 4. Checking what came back (plain code)

The contract and the editorial checks (#7) already cover required fields, dates inside the window, events not in the past, sources answering 2xx or 3xx, duplicates and length limits. The loop adds:

- **Quote verification.** Every source carries an `excerpt`, the text that supports the item. The runner fetches the page and checks that the excerpt appears in it, after normalising whitespace and markup. An item with no verified source is rejected with the reason "unverified source". This is the main guard against made-up events.
- **Confidence floor.** Items below a configured `confidence` are kept as drafts for editors but never scheduled.
- **Region check.** The venue or location must be inside the region (bounding box or place names in config), or the item is rejected.

### 5. Publishing

This is unchanged from `content-platform.md`. Passing items become EmDash drafts (#8), and the publication cycle publishes them at the configured slots in region time (#12). Past events are archived. Editors can edit, move or unpublish anything, and their changes win.

### 6. Report

The morning report covers:
- items found, accepted, rejected (with reasons), drafted, scheduled and published;
- per-topic coverage;
- failed briefs;
- spend against the cap.

It's written to the content server, available from `content status`, and optionally posted to a channel (decision 8). The run fails loudly, with a non-zero exit and a report entry, if nothing was ingested, the spend cap was hit, or the content server or EmDash was down.

## Safety and quality

| Risk | Guard |
| --- | --- |
| A web page tries to instruct the agent | Web tools only; the output is a schema, checked by code; nothing the agent says is executed; ingest validates every field |
| Made-up or wrong events | Quote verification against the fetched page; sources must answer; editorial checks; confidence floor; editors can unpublish |
| Copying articles | Summaries and bodies written in the agent's own words; excerpts are short quotes (500 characters at most) with attribution; images stored only as URL, credit and licence |
| Runaway cost | Per-run budgets, a nightly cap, a halt flag, usage recorded per run |
| Bad night (site down, API errors) | Re-run is safe; the report says what failed; nothing half-written is published, because publishing only happens from checked items at slot time |

## Proposed tickets (after the decisions)

| Key | What | Depends on |
| --- | --- | --- |
| RL-01 | `apps/research` skeleton: config (topics, windows, budgets, model), brief planner, run record, `pnpm nightly` with lock and halt flag | #6 |
| RL-02 | Research agent run: Messages API with web search and fetch, contract output, repair turn, usage recorded; tested with a fake client | RL-01, #5 |
| RL-03 | Source quote verification and region check, before ingest | RL-02 |
| RL-04 | Nightly orchestration: parallel briefs within limits, ingest, failure handling, the morning report | RL-03, #7 |
| RL-05 | Scheduling on the host: systemd timer or cron in region time, log rotation, the runbook | RL-04 |
| RL-06 | Pilot and measurement: a week of real runs for the pilot region, a small graded sample (correct, in region, verified, not duplicate), then tune topics, model and budget | RL-05, #8, #12 |

## Decisions needed

1. **Cadence.** Once a night for both kinds, or news again at midday?
2. **Publishing.** Should checked items publish automatically at their slot (the current spec), or wait for an editor's approval in a pilot period?
3. **Region and topics.** Which real region for the pilot, and which topic list?
4. **Sources.** An allowlist of trusted local sites (council, venues, local papers), a blocklist only, or the open web?
5. **Budget.** A nightly spend cap in dollars, and what happens when it is hit (stop, or finish the news groups only)?
6. **Model.** Opus 5.5 for everything, or measure Sonnet 5.5 or Haiku 5.5 for the bulk groups in the pilot?
7. **Host.** Run on the team box for the pilot (it must stay on overnight), or decide deployment now?
8. **Report.** Where should the morning report go (a file and `content status`, Slack, email)?
