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

## Page designs over the wire

Each item should get its own page design, chosen for its content, so the site doesn't look the same everywhere. A festival gets a bold full-width hero and a timeline, a council decision gets a sober fact box, and a market gets a photo grid. The design travels over the wire **as data, never as HTML, CSS or code**. The site renders it with its own components. That keeps three things true:
- no agent, and no web page that steers one, can put markup or scripts on the site;
- every design is accessible and fits the site;
- an editor can change or reset any design.

### Who designs

- **A designer agent, separate from the research agent**, runs after quote verification. It gets the verified item and its images, plus the designs of the last few days, so it can avoid repeating itself, and returns a `PageDesign`.
- Keeping it separate means research stays focused, the designer never needs web access (no web tools, so nothing on the web can steer it), and any item can be redesigned without researching it again.

### The format: `PageDesign`, versioned

A page is built from a **catalogue of UI components**, each with a typed props schema: a hero, a facts strip, a timeline, a gallery and so on. The agent picks a layout, a theme from the site's tokens, and an ordered list of components with their props. The same schema defines what agents may send and what the site can render.

The design is an optional field on a `ResearchItem`, `design`, with its own `designVersion: 1`. It's additive, so existing batches stay valid. A redesign uses its own endpoint, `PUT /api/items/:id/design`, with the same validation.

```json
{
  "designVersion": 1,
  "layout": "feature",
  "theme": { "palette": "dusk", "accent": "#E4572E", "type": "editorial", "density": "airy" },
  "components": [
    { "type": "hero", "image": 0, "title": "field:title", "kicker": "Live music", "align": "left" },
    { "type": "facts", "items": ["when", "where", "price", "booking"] },
    { "type": "body", "dropCap": true },
    { "type": "quote", "source": 0 },
    { "type": "gallery", "images": [1, 2], "style": "strip" },
    { "type": "callout", "tone": "info", "text": "Free for under-12s" },
    { "type": "sources" }
  ]
}
```

| Part | What it can be | Checked by code |
| --- | --- | --- |
| `layout` | One of a fixed set: `standard`, `feature`, `photo`, `brief`, `listing` | Known value |
| `theme.palette`, `theme.type`, `theme.density` | Named sets the site defines (palettes, type pairings, spacing scales) | Known values |
| `theme.accent` | A hex colour | WCAG AA contrast against the palette's text and background colours, otherwise replaced by the palette's own accent |
| `components` | A list from a fixed component catalogue: `hero`, `facts`, `body`, `quote`, `gallery`, `timeline`, `map`, `callout`, `cta`, `sources`, `related` | Each component's own props schema; at most 12 components; `body` and `sources` required |
| Component props | References to the item's own fields (`field:title`, `when`, `where`), its images by index, its sources by index, or short text (≤ 140 characters) | References must resolve; text is plain (no markup, no URLs); images and sources must belong to the item |

**What it can't contain:** HTML, CSS, scripts, class names, external URLs or font files. Everything visual maps to tokens and components the site owns.

### On the site

- **Storage:** EmDash stores the design in a `json` field, `design`, on the `events` and `news` collections. The publisher (#8) writes it with the draft, and "human edits win" covers it too: once an editor changes a design, the pipeline leaves it alone.
- **Rendering:** the Astro pages render `layout` and `components` through a registry: one Astro component per entry in the catalogue, with the same props schema. The theme tokens become CSS custom properties chosen from the site's own sets.
- **A design that fails to parse, or names an unknown component, falls back to the default page for its kind.** The site never breaks because of a design.
- **Checks:** a rendering check in the nightly run opens each new page in headless Chromium, takes a screenshot for the morning report, and runs an accessibility check (axe). A page that fails falls back to the default design and is reported.
- **Editors:** in the admin, editors can edit the design's JSON or clear it to get the default. A visual editor is a later step.

### Keeping it varied but on-brand

- The site's sets (palettes, type pairings, layouts, components) are the brand. The designer chooses within them.
- **Variety comes from the input:** the designer sees the last few days' designs and is asked to vary layout and palette between neighbouring items. The report shows how varied each night was.
- **Adding to the catalogue** (a new component or palette) is a normal code change, built by the software factory and checked by CI. Agents can't invent new kinds of components at run time.

### Added tickets

| Key | What | Depends on |
| --- | --- | --- |
| PD-01 | `PageDesign` v1 in the research contract: zod schema, JSON Schema, fixtures, contrast check, reference resolution | #5 |
| PD-02 | Site: theme tokens (palettes, type pairings, density), component registry, default designs, fallback on invalid designs | #9, #10, #11 |
| PD-03 | Content server and publisher: store and validate `design`, `PUT /api/items/:id/design`, write it to EmDash's `design` json field, keep editor changes | #8, PD-01 |
| PD-04 | Designer agent run: verified item in, `PageDesign` out, with recent designs as input and no web tools | RL-03, PD-01 |
| PD-05 | Rendering check in the nightly run: screenshot, axe, fall back and report | PD-02, PD-04 |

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
9. **Design freedom.** Named palettes only, or free accent colours that pass a contrast check (the draft's choice)? And should a design be per item, or per category with small per-item changes?
10. **Brand and catalogue.** Who defines the first palettes, type pairings and component catalogue: the team, or should the factory propose them from a short brief?
