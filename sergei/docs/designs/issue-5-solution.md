# Issue 5 solution: CP-02 research contract (brief, item and batch schemas)

Source: GitHub issue #5, spec `specs/content-platform.md` ("Research contract" decisions), parent #3.

## Problem Statement

Research agents will find events and news for a region, and a content server will store them. Today the two sides have no agreed format. An agent author cannot tell what a brief looks like or what a valid item is, and the content server (CP-03) has nothing to validate a batch against or to shape its reply with. Agents written in other languages have no machine-readable description to check their output before sending it.

## Solution

A **research contract** package, shared by research agents and the content server, at `schemaVersion: 1`. It holds:

- zod schemas and the TypeScript types inferred from them for the research brief, the research item (event and news), source, image, the batch and the ingest response;
- parse functions that return either the typed value or a flat list of `{ path, message }` issues;
- one JSON Schema file generated from the zod schemas and committed, with a test that fails when it drifts;
- fixtures for a demo region: a brief, valid batches, and invalid batches paired with the issues they must produce.

The package contains schemas and data only. It has no server, no database and no network access.

## User Stories

1. As a research agent, I want a brief schema that names the region, kinds, topics, time window and limits, so that I know exactly what to look for.
2. As a research agent written in any language, I want a committed JSON Schema for the batch I send, so that I can validate it before sending.
3. As a research agent, I want the ingest response to say per item whether it was accepted, a duplicate or invalid, with field paths and messages, so that I can correct my output.
4. As a research agent, I want `externalId` to be part of every item, so that I can resend a corrected version later.
5. As the content server developer (CP-03), I want to validate a whole batch, and also a single item on its own, so that one bad item does not reject its neighbours.
6. As the content server developer, I want validation issues as `{ path, message }` pairs, so that I can put them into the `invalid` result unchanged.
7. As the content server developer, I want TypeScript types inferred from the schemas, so that types and validation cannot disagree.
8. As an operator, I want items without a source, with an event ending before it starts, or with a time that lacks an offset to be refused, so that bad research never enters the store.
9. As a developer, I want sample briefs and batches for a demo region, so that I can run the pipeline locally without any research agent.
10. As a developer, I want invalid fixtures that state the issues they must produce, so that the error format is pinned by tests.
11. As a developer, I want a test to fail when the committed JSON Schema no longer matches the zod schemas, so that the export is never stale.
12. As an operator of any region, I want the contract code to name no place, so that the same package serves any region.

## Acceptance criteria

Each is checked by a unit test in the package unless stated otherwise.

1. The package exports zod schemas and inferred types for `Region`, `ResearchBrief`, `Source`, `Image`, `ResearchItem`, `ResearchBatch` and `IngestResponse`, and a `SCHEMA_VERSION` constant equal to `1`.
2. `ResearchBrief` requires `briefId`, `region`, `kinds`, `topics`, `window.from`, `window.to`, `maxItems`, `language`, `issuedAt`, and accepts optional `excludeUrls`. `kinds` is a non-empty subset of `event`, `news` without repeats; `maxItems` is a positive integer; `window.to` not after `window.from` is refused with path `window.to`.
3. `Region` requires `slug`, `name`, `timeZone`, `locale`, `country` (two upper-case letters) and accepts an optional bounding box.
4. `ResearchItem` requires the common fields `schemaVersion` (literal `1`), `externalId`, `kind`, `title`, `summary`, `body`, `regionSlug`, `categories`, `tags`, `sources`, `confidence`, `researchedAt`, `agent` (`name`, `model`, optional `runId`), and accepts optional `images`.
5. Limits: a `title` of 140 characters parses and 141 is refused; `summary` 300 parses and 301 is refused; `Source.excerpt` 500 parses and 501 is refused; `confidence` accepts 0 and 1 and refuses -0.01 and 1.01.
6. An item with `kind: "event"` requires `event` with `startsAt`, `allDay`, `venue.name`, and accepts optional `endsAt`, `venue.address`, `venue.lat`/`venue.lng`, `price` (`"free"` or `{ min, max, currency }`), `bookingUrl`, `organiser`. An item with `kind: "news"` requires `news` with `happenedAt`, and accepts optional `location`, `people`, `organisations`. A `kind` other than `event` or `news` is refused. An event item without `event`, or a news item without `news`, is refused.
7. `Source` requires `url`, `title`, `publisher`, `retrievedAt`, `excerpt`. `Image` requires `url`, `alt`, `credit`, `licence`.
8. An item with `sources: []` is refused with an issue at path `sources`.
9. An event whose `endsAt` equals or is before `startsAt` is refused with an issue at path `event.endsAt`. The comparison is by instant, so `10:00+01:00` is before `09:30Z`. An event without `endsAt` parses.
10. Every time field (`window.from`, `window.to`, `issuedAt`, `researchedAt`, `retrievedAt`, `startsAt`, `endsAt`, `happenedAt`) accepts an ISO 8601 date-time with `Z` or a numeric offset, and refuses a date-time with no offset and a bare date, with the issue at that field's path.
11. `ResearchBatch` requires `schemaVersion` (literal `1`), `briefId` and `items`. A batch with `schemaVersion: 2` is refused with an issue at path `schemaVersion`. Issues inside items carry the item's position, for example `items.1.sources`.
12. `IngestResponse` holds one result per item. Each result is exactly one of `accepted` (with whether the item was created or updated), `duplicate` (with the matching item id) or `invalid` (with a non-empty list of `{ path, message }`). A result with a status outside these three, a `duplicate` without the matching id, or an `invalid` without issues is refused.
13. The parse functions return a result value and do not throw on invalid input. A failure lists every issue found, not only the first, each as `{ path, message }` with `path` a dot-joined string.
14. A JSON Schema file (draft 2020-12) generated from the zod schemas is committed in the package. It has definitions for `ResearchBrief`, `ResearchItem`, `Source`, `Image`, `ResearchBatch` and `IngestResponse`. A test regenerates it in memory and fails, naming the command that regenerates it, when the committed file differs.
15. Every valid fixture batch for the demo region parses, and the fixtures include at least one event item and one news item. The demo brief fixture parses. Every valid fixture also validates against the committed JSON Schema's structure where that is checked (see Testing Decisions).
16. Every invalid fixture fails, and its issues equal the expected `{ path, message }` list stored with the fixture. The invalid fixtures cover at least: no sources, `endsAt` before `startsAt`, a time without an offset, an over-long `title`, an unknown `kind`, and a wrong `schemaVersion`.
17. No module of the package outside the fixtures folder contains the demo region's name, slug, time zone or country, and none imports from the fixtures folder. The demo region's name and slug are invented and do not name a real place.
18. `pnpm lint`, `pnpm typecheck` and `pnpm test` at the repository root cover the package and pass.

## Implementation Decisions

Package and placement

- A new package folder for the research contract, outside the factory's own `shared/`, `server/`, `src/` and `cli/` folders, with its own package manifest (private, ES module, one entry point). It uses `zod` only, which the repository already has at version 4. No new dependency is added and the lockfile does not change.
- CP-01 turns the project into a pnpm workspace and is not a blocker of this ticket. This ticket does not create the workspace file. The package folder is placed where a workspace package would live, so CP-01 can list it without moving it. If the workspace already exists when implementation starts, the package is added to it.
- The root type-check and test configuration currently list fixed folders. They are widened to include the package so the existing gate covers it (criterion 18). Those two configuration files, and new test files, are on the risk policy's always-human list, so this pull request is high risk and a person merges it. The fixtures and the generated JSON Schema will also take the change past the policy's 400-line limit. Both are expected.

Schemas

- One schema per contract noun, with types inferred from the schemas and never written by hand.
- `ResearchItem` is a discriminated union on `kind`. The event branch carries `event`, the news branch carries `news`.
- Objects are strict: unknown keys are refused. A typo in an optional field name is then an error and not silently dropped, and the JSON Schema says `additionalProperties: false`.
- Times use zod's ISO date-time check with an offset required. `Z` counts as an offset.
- Free text fields (`externalId`, `briefId`, `title`, `summary`, `body`, `publisher`, `alt`, names) must be non-empty. Length limits are the spec's three: title 140, summary 300, excerpt 500. No other limits are invented.
- URLs (`Source.url`, `Image.url`, `bookingUrl`, `excludeUrls`) must be absolute `http` or `https` URLs.
- `Region.slug` and `regionSlug` are lower-case letters, digits and hyphens. `country` is two upper-case letters. `timeZone` and `locale` are non-empty strings; the contract does not check them against a list, so no place name enters the code.
- The bounding box is `{ west, south, east, north }` in degrees. `venue.lat` and `venue.lng` are given together or not at all, within -90..90 and -180..180.
- `price` is the literal `"free"` or `{ min, max, currency }` with `min >= 0`, `max >= min` and a three-letter upper-case currency code.
- Cross-field rules live in refinements with the issue attached to the later field: `event.endsAt` after `event.startsAt`, `window.to` after `window.from`, `price.max >= price.min`.
- The contract does not check that `regionSlug` matches a brief's region or that `startsAt` falls inside the window. The batch carries only `briefId`; those are editorial checks (CP-04).

Ingest response

- Shape: `schemaVersion`, `briefId`, and `results`, one per submitted item in order. Each result has `index` (position in the batch) and a `status`:
  - `accepted`: `externalId`, `itemId`, `outcome` (`created` or `updated`);
  - `duplicate`: `externalId`, `duplicateOf` (the matching item id);
  - `invalid`: `issues` (non-empty list of `{ path, message }`), and `externalId` when the item had a usable one.
- `index` is added to the spec's list because an invalid item may have no readable `externalId`; without it the agent could not tell which item failed.

Parse interface

- The package exports parse functions for the brief, a single item, the batch and the ingest response. Each takes `unknown` and returns `{ ok: true, value }` or `{ ok: false, issues }`.
- It also exports a batch-envelope parse that checks `schemaVersion`, `briefId` and that `items` is an array, leaving each item unvalidated. CP-03 uses it with the single-item parse to give per-item results. The full batch parse stays for agents that want all-or-nothing validation before sending.
- Issue paths are zod's path segments joined with dots (`items.0.event.endsAt`). Messages for the contract's own rules are fixed strings written in the package, so fixtures can pin them and a zod upgrade does not change them.

JSON Schema

- Generated with zod 4's built-in JSON Schema conversion (draft 2020-12), as one file whose definitions are named after the contract nouns, written with stable key order and a trailing newline.
- A small generation command in the package writes the file. The same function builds it in memory for the drift test.
- JSON Schema cannot express the cross-field rules (end after start, window order, price order). Each is stated in the `description` of the field concerned, so agents in other languages can read the rule.

Fixtures

- Shipped inside the package under one fixtures folder and exported from a separate entry so schema modules never import them.
- Demo region: an invented name and slug. Its time zone and country code are real values by necessity and exist only in fixture data.
- Contents: one brief; at least two valid batches (one mixed event and news, one showing optional fields absent and present, including a free and a priced event, an all-day event, and a `Z` and a numeric offset); invalid batches, each stored with the list of issues it must produce.
- Fixture times are fixed literals. Nothing reads the clock.

## Testing Decisions

- A good test here drives the package through its exported parse functions and reads only the returned value or issue list. It does not inspect zod internals or schema object structure.
- Seam: one, the package's public entry point (parse functions, the JSON Schema builder, the fixtures). This is the seam the spec names ("the contract through its exported parse functions").
- Table-driven boundary tests for limits and time formats (criteria 5, 10): start from a valid fixture item, change one field, assert the result.
- Fixture tests (criteria 15, 16): loop over valid fixtures asserting `ok`, loop over invalid fixtures asserting the issue list equals the stored expectation exactly.
- Drift test (criterion 14): build the JSON Schema in memory, compare to the committed file's text, fail with the regenerate command in the message.
- JSON Schema structure test: assert the committed file has the named definitions and that `sources` has `minItems: 1` and `title` has `maxLength: 140`. No JSON Schema validator library is added; validating fixtures against the JSON Schema with a third-party validator is left out because it needs a new dependency.
- Place-name test (criterion 17): read the package's non-fixture source files and assert none contains the demo region's name, slug, time zone or country value taken from the fixture, and none imports the fixtures folder.
- Tests run in the root vitest run. They need no DOM, network, clock or database.
- Prior art: `shared/lifecycle.test.ts` and `shared/risk.test.ts` (pure-module tests), `server/planning/plan.test.ts` (fixture-driven checks with exact failure messages).

## Out of Scope

- The content server, ingest endpoint, dedupe and storage (CP-03).
- Editorial checks: start inside the brief window, not in the past, source URLs reachable, `regionSlug` matching the region (CP-04).
- Creating the pnpm workspace and the site (CP-01).
- Research agents and anything that produces a brief or a batch.
- Schema versions other than 1 and any migration between versions.
- Publishing the package to a registry.
- Validating `timeZone`, `locale` or `country` against real lists.

## Further Notes

- Suggested wording for ticket criterion 2, to remove doubt: "times carry an offset (`Z` or `±hh:mm`)".
- Suggested wording for the spec's ingest response line: "per item, its `index` in the batch, `externalId` (when readable) and one of `accepted` (created or updated, with the item id), `duplicate` (with the matching item id) or `invalid` (with field paths and messages)".
- The spec lists `happenedAt` "(or the publication time of the main source)". The contract treats `happenedAt` as required and leaves the choice of value to the agent.
- Decisions made here that the spec leaves open are listed as questions for the decider: package location and workspace timing, strict objects, the `index` field and optional `externalId` on invalid results, and dot-joined paths.
