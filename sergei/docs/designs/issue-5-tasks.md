# Issue 5 tasks: CP-02 research contract

Solution: `docs/designs/issue-5-solution.md`. Spec: `specs/content-platform.md`, "Research contract". Terms: `GLOSSARY.md` (written in this phase; keep it in the change).

Criterion numbers (C1 to C18) refer to the solution doc's acceptance criteria.

## Design

### The module

One deep **module**: the research contract package at `packages/research-contract/`. Its dependencies are in-process only (zod, pure computation), so it needs no adapter and no port.

It has one external **seam**, the package's two entry points:

- `.` (the contract): schemas, types, parse functions, the JSON Schema builder.
- `./fixtures` (the demo region data): kept on its own entry so no contract code can reach it.

Everything else (how the schemas are split into files, the zod error map, the union flattening) is implementation. Tests cross only the external seam. No test imports a file under `src/` other than `src/index.ts`, and no test reads a zod schema's structure.

The **interface** a caller must know:

```ts
export const SCHEMA_VERSION = 1;

// zod schemas, each with a type of the same name inferred by z.infer
export const Region, ResearchBrief, Source, Image, ResearchItem,
             ResearchBatch, BatchEnvelope, Issue, IngestResult, IngestResponse;

export type Issue = { path: string; message: string };
export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

export function parseResearchBrief(input: unknown): ParseResult<ResearchBrief>;
export function parseResearchItem(input: unknown): ParseResult<ResearchItem>;
export function parseResearchBatch(input: unknown): ParseResult<ResearchBatch>;
export function parseBatchEnvelope(input: unknown): ParseResult<BatchEnvelope>;
export function parseIngestResponse(input: unknown): ParseResult<IngestResponse>;

export function buildJsonSchema(): string; // the exact text of the committed file
```

Facts beyond the types that are part of the interface:

- Parse functions never throw. A failure lists every issue found.
- `path` is zod's path joined with dots (`items.0.event.endsAt`). An issue about the whole input has path `""`.
- Messages are the fixed strings in the catalogue below. No zod default message reaches a caller.
- Objects are strict. Each unknown key is one issue at `<parent>.<key>` with message `Unknown field`.
- Times need an offset: `Z` or `±hh:mm`. Cross-field comparisons are by instant.
- `BatchEnvelope` is `{ schemaVersion: 1, briefId, items: unknown[] }`. Items are not looked at.
- The order of issues is zod's order. Callers must not depend on it; fixtures pin it only to keep the tests exact.

### Choices compared

| Choice | Taken | Rejected | Why |
| --- | --- | --- | --- |
| Where messages come from | One error map passed to every `safeParse`, keyed by zod issue code, plus schema-level strings for format rules and refinements | A message string on every check of every field | Locality: the wording lives in one file, a new field gets correct messages for free, and a zod upgrade cannot change a message |
| Shape of the parse interface | Five named parse functions returning `ParseResult` | Export the schemas only and let callers call `safeParse` | Depth: path joining, unknown-key expansion and union flattening would otherwise be repeated in CP-03, the CLI and every agent. The schemas stay exported for type inference and composition |
| Per-item validation for CP-03 | `parseBatchEnvelope` plus `parseResearchItem` | `parseResearchBatch` returning partial results per item | Two small functions that compose. A partial-result batch parse would give the function two meanings |
| Fixture format | TypeScript modules exporting functions that return a fresh copy | JSON files read with `node:fs` | Valid fixtures are type-checked with `satisfies`; no file access, so the site and server can import them under any bundler |
| Test placement | `packages/research-contract/test/` | Next to the source in `src/` | Tests must import fixtures; C17 forbids that for everything outside `fixtures/`. With tests in their own folder the place-name scan covers `src/`, `scripts/` and `schema/` with no exceptions |
| JSON Schema layout | One file, `$defs` keyed by contract noun, refs as `#/$defs/<Name>` | One file per noun | One file to commit, fetch and compare |
| Generate command | Root script `contract:schema` | A script only in the package manifest | Without a workspace, `tsx` is not on the package's own path, so only a root script runs today |

No ADR: strictness, paths and placement are each cheap to reverse, and the solution doc records the reasons.

### Message catalogue

Fixed strings. Put them in one place in `src/parse.ts` (or a `src/messages.ts` beside it).

| Case | Message |
| --- | --- |
| Required field missing | `Required` |
| Wrong type | `Expected <type>` (`string`, `number`, `boolean`, `array`, `object`) |
| Empty string | `Must not be empty` |
| String too long | `Must be at most <n> characters` |
| Empty array | `Must have at least one entry` |
| Number below or above a bound | `Must be at least <n>` / `Must be at most <n>` |
| Not an integer | `Must be a whole number` |
| Time | `Must be an ISO 8601 date-time with an offset (Z or ±hh:mm)` |
| URL | `Must be an absolute http or https URL` |
| Slug | `Must be lower-case letters, digits and hyphens` |
| Country | `Must be two upper-case letters` |
| Currency | `Must be three upper-case letters` |
| `schemaVersion` | `Must be 1` |
| Item `kind` (missing or unknown) | `Must be "event" or "news"` |
| `kinds` entry | `Must be "event" or "news"` |
| `kinds` with a repeat (path `kinds`) | `Must not repeat a kind` |
| Ingest result `status` | `Must be "accepted", "duplicate" or "invalid"` |
| `outcome` | `Must be "created" or "updated"` |
| `price` that is neither form | `Must be "free" or { min, max, currency }` |
| Unknown key | `Unknown field` |
| `event.endsAt` not after `startsAt` | `Must be after startsAt` |
| `window.to` not after `window.from` | `Must be after window.from` |
| `price.max` below `price.min` | `Must not be less than min` |
| One of `venue.lat`, `venue.lng` without the other (path of the missing one) | `lat and lng must be given together` |
| Any zod code not listed | `Invalid value` |

## Files

New, all under `packages/research-contract/`:

| File | Holds |
| --- | --- |
| `package.json` | `name: "@content-platform/research-contract"`, `private`, `type: "module"`, `exports`: `.` to `./src/index.ts`, `./fixtures` to `./fixtures/index.ts`, `./schema.json` to `./schema/research-contract.schema.json`; `dependencies: { "zod": "^4.6.7" }` (same range as the root, so the lockfile does not change) |
| `src/primitives.ts` | Shared field schemas: time, URL, slug, non-empty text, `SCHEMA_VERSION`, the `schemaVersion` literal |
| `src/brief.ts` | `Region`, `ResearchBrief` |
| `src/item.ts` | `Source`, `Image`, the event and news branches, `ResearchItem` |
| `src/batch.ts` | `ResearchBatch`, `BatchEnvelope`, `Issue`, `IngestResult`, `IngestResponse` |
| `src/parse.ts` | `ParseResult`, the error map, zod issues to `Issue[]`, the five parse functions |
| `src/json-schema.ts` | `buildJsonSchema()` |
| `src/index.ts` | The interface: re-exports only |
| `scripts/generate-json-schema.ts` | Writes `buildJsonSchema()` to the schema file |
| `schema/research-contract.schema.json` | Generated and committed |
| `fixtures/demo.ts` | `demoRegion()`, `demoBrief()` |
| `fixtures/valid-batches.ts` | `validBatches()` |
| `fixtures/invalid-batches.ts` | `invalidBatches()` |
| `fixtures/index.ts` | Re-exports the fixture functions |
| `test/contract.test.ts` | Field, limit, time and cross-field rules |
| `test/ingest-response.test.ts` | Ingest response and batch envelope |
| `test/fixtures.test.ts` | Valid and invalid fixtures |
| `test/json-schema.test.ts` | Drift and structure |
| `test/place-names.test.ts` | No place in contract code |

Changed at the root:

| File | Change |
| --- | --- |
| `tsconfig.json` | Add `"packages"` to `include` |
| `vite.config.ts` | Add `"packages/**/*.test.ts"` to `test.include` |
| `package.json` | Add script `"contract:schema": "tsx packages/research-contract/scripts/generate-json-schema.ts"`. No dependency change |

Not created: `pnpm-workspace.yaml` (decided; CP-01 owns it). If it exists when implementation starts, add `packages/research-contract` to it (or confirm its glob already covers the folder) and change nothing else here.

Lint needs no change: `oxlint` already walks the whole repository.

Expected risk: high. The change touches `tsconfig.json`, `vite.config.ts`, `package.json` and test files, has more than 20 files and more than 400 lines. A person merges it.

## Tasks

Work test-first, one task at a time. Run `pnpm lint`, `pnpm typecheck` and `pnpm test` after each.

### 1. Package skeleton and gate wiring (C18)

- Create `packages/research-contract/package.json` and an empty `src/index.ts` exporting `SCHEMA_VERSION`.
- Widen `tsconfig.json` and `vite.config.ts` as above. Add the root script.
- Start every test file in the package with `// @vitest-environment node` (prior art: `server/report.test.ts`); the root default is jsdom and these tests read files.
- Test (`test/contract.test.ts`): `SCHEMA_VERSION` is `1`. This proves the root test run picks the package up.

### 2. Parse interface and issue mapping (C13)

In `src/parse.ts`:

- A private `parseWith(schema, input)` that calls `schema.safeParse(input, { error: contractErrorMap })` and maps the zod issues to `Issue[]`.
- The error map returns the catalogue string for each zod issue code (`invalid_type` with an undefined input is `Required`; `too_big` and `too_small` choose by `origin`; `invalid_format` chooses by `format`). A schema-level message wins over the map; that is zod 4's precedence, and the format rules and refinements rely on it.
- The mapping after the parse:
  - join `path` with dots;
  - `unrecognized_keys`: one issue per key at `<path>.<key>`;
  - `invalid_union` with nested `errors`: if exactly one option has no issue at the union's own path, report that option's issues (prefix the union's path if zod gives them relative; pin with the `price.max` test), else keep the single issue with the union's own message.
- Tests arrive with the schemas in tasks 3 to 5; this task has no behaviour reachable through the interface on its own. Build it together with task 3.

### 3. Item, source and image schemas (C1, C4 to C10)

`src/primitives.ts`:

- `time`: `z.iso.datetime({ offset: true })` with the catalogue message. Check in the test table what the installed zod accepts; the required behaviour is listed under the tests.
- `url`: `z.httpUrl()` with the catalogue message.
- `slug`: `^[a-z0-9]+(-[a-z0-9]+)*$`.
- `text`: `z.string().min(1)`.

`src/item.ts`, all objects built with `z.strictObject`:

```ts
Source  { url, title: text, publisher: text, retrievedAt: time, excerpt: text max 500 }
Image   { url, alt: text, credit: text, licence: text }
Agent   { name: text, model: text, runId?: text }
Venue   { name: text, address?: text, lat?: number -90..90, lng?: number -180..180 }
          refine: lat and lng together, issue on the missing one
Price   "free" | { min: number >= 0, max: number, currency: /^[A-Z]{3}$/ }
          refine: max >= min, path ["max"]
EventDetails { startsAt: time, endsAt?: time, allDay: boolean, venue: Venue,
               price?: Price, bookingUrl?: url, organiser?: text }
          refine: endsAt after startsAt by Date.parse, path ["endsAt"]
NewsDetails  { happenedAt: time, location?: text, people?: text[], organisations?: text[] }
common  { schemaVersion: literal 1, externalId: text, title: text max 140, summary: text max 300,
          body: text, regionSlug: slug, categories: text[], tags: text[], sources: Source[] min 1,
          images?: Image[], confidence: number 0..1, researchedAt: time, agent: Agent }
ResearchItem = z.discriminatedUnion("kind", [
  strictObject({ ...common, kind: literal "event", event: EventDetails }),
  strictObject({ ...common, kind: literal "news",  news: NewsDetails }),
])
```

- Every refinement must return without an issue when a field it compares is missing or not a valid time or number, so a format fault is reported once, at its own field.
- Put the refinement on the object that owns both fields (`EventDetails`, `Venue`, the price object), not on the union option, so `discriminatedUnion` keeps working.
- Add `.meta({ description })` to `endsAt`, `price.max`, `lat`/`lng` and each time field stating the rule that JSON Schema cannot express (task 6 checks this).
- Export `parseResearchItem` and the types from `src/index.ts`.

Tests (`test/contract.test.ts`), through `parseResearchItem` only. Build each input with a small helper in the test file: take the first event or news item from `validBatches()` and change one field. Write a minimal `fixtures/valid-batches.ts` now (one event, one news item) and grow it in task 7.

- C4: removing each required common field in turn gives one issue at that field with `Required`; an item without `images` parses; `agent.runId` is optional.
- C5, table: `title` 140 ok, 141 refused at `title` with `Must be at most 140 characters`; `summary` 300/301; `sources.0.excerpt` 500/501; `confidence` 0 and 1 ok, -0.01 and 1.01 refused.
- C6: event without `event` gives `event`: `Required`; news without `news` likewise; `kind: "sport"` and a missing `kind` give `kind`: `Must be "event" or "news"`; an event item that also has `news` gives `news`: `Unknown field`; each optional event and news field can be absent or present; `price: "free"` and a price object both parse; `price: "cheap"` gives the price message at `event.price`; `max < min` gives `event.price.max`; `lat` without `lng` gives `event.venue.lng`.
- C7: removing each required field of `Source` and `Image` gives `Required` at `sources.0.<field>` or `images.0.<field>`; `ftp://` and relative URLs are refused.
- C8: `sources: []` gives exactly `[{ path: "sources", message: "Must have at least one entry" }]`.
- C9: `endsAt` equal to `startsAt` and before it are refused at `event.endsAt` with `Must be after startsAt`; `startsAt: 2030-05-01T09:30:00Z` with `endsAt: 2030-05-01T10:00:00+01:00` is refused (the end is the earlier instant); the same pair swapped parses; no `endsAt` parses.
- C10 (item fields), table over `researchedAt`, `sources.0.retrievedAt`, `event.startsAt`, `event.endsAt`, `news.happenedAt`: `…T10:00:00Z`, `…T10:00:00+01:00`, `…T10:00:00-05:30` and `…T10:00:00.123Z` parse; `…T10:00:00` (no offset), `2030-05-01` (bare date) and `not a time` are refused with one issue at that field's path and the time message.
- C13: an item with three independent faults (over-long `title`, `sources: []`, a time with no offset) returns three issues; `parseResearchItem` given `null`, `"text"`, `42` and `[]` returns `ok: false` and does not throw; a misspelt optional key (`imagez`) gives `imagez`: `Unknown field`.

### 4. Brief and region schemas (C2, C3, C10)

`src/brief.ts`:

```ts
Region { slug, name: text, timeZone: text, locale: text, country: /^[A-Z]{2}$/,
         boundingBox?: { west: -180..180, south: -90..90, east: -180..180, north: -90..90 } }
ResearchBrief { briefId: text, region: Region, kinds: ("event" | "news")[] min 1, no repeats,
                topics: text[], window: { from: time, to: time }, maxItems: int >= 1,
                language: text, excludeUrls?: url[], issuedAt: time }
   refine on window: to after from, path ["to"]
```

- `ResearchBrief` has no `schemaVersion` field: the spec's field list for the brief does not have one. The version is carried by the batch and each item.
- `topics` may be empty. No box-order rule (`west < east`): a box may cross the antimeridian.
- Export `parseResearchBrief`.

Tests (`test/contract.test.ts`), through `parseResearchBrief`, starting from `demoBrief()`:

- C2: each required field removed in turn gives `Required` at its path; without `excludeUrls` parses; `kinds: []`, `kinds: ["event", "event"]` (path `kinds`, `Must not repeat a kind`) and `kinds: ["sport"]` (path `kinds.0`) are refused; `maxItems` 0, -1 and 1.5 are refused, 1 parses; `window.to` equal to or before `window.from` gives `window.to`: `Must be after window.from`.
- C3: each required region field removed gives `Required` at `region.<field>`; `country` `gb`, `GBR` and `G1` are refused, any two upper-case letters parse; a region without `boundingBox` parses; a box with `north: 91` is refused at `region.boundingBox.north`.
- C10 (brief fields): the same time table over `window.from`, `window.to`, `issuedAt`.

### 5. Batch, envelope and ingest response (C11, C12)

`src/batch.ts`:

```ts
ResearchBatch { schemaVersion: literal 1, briefId: text, items: ResearchItem[] }
BatchEnvelope { schemaVersion: literal 1, briefId: text, items: unknown[] }
Issue         { path: string, message: text }            // path may be ""
IngestResult = z.discriminatedUnion("status", [
  { index: int >= 0, status: "accepted",  externalId: text, itemId: text, outcome: "created" | "updated" },
  { index: int >= 0, status: "duplicate", externalId: text, duplicateOf: text },
  { index: int >= 0, status: "invalid",   externalId?: text, issues: Issue[] min 1 },
])
IngestResponse { schemaVersion: literal 1, briefId: text, results: IngestResult[] }
```

- `items: []` is a valid batch: an agent that finds nothing can say so.
- The contract does not check that `externalId` is unique inside a batch or that `results` indexes are in order; that is the content server's work (CP-03).
- Export `parseResearchBatch`, `parseBatchEnvelope`, `parseIngestResponse`.

Tests:

- `test/contract.test.ts`, C11: `schemaVersion: 2` gives exactly `[{ path: "schemaVersion", message: "Must be 1" }]`; a missing `briefId` or `items` gives `Required`; a batch whose second item has `sources: []` gives path `items.1.sources`; an empty `items` parses.
- `test/ingest-response.test.ts`, C12: a response with one result of each status parses; `status: "rejected"` gives `results.0.status` with the status message; `duplicate` without `duplicateOf` gives `results.0.duplicateOf`: `Required`; `invalid` with `issues: []` and without `issues` are refused at `results.0.issues`; `invalid` without `externalId` parses; `accepted` without `externalId` is refused; `outcome: "new"` is refused; a negative or fractional `index` is refused.
- `test/ingest-response.test.ts`, user stories 5 and 6: `parseBatchEnvelope` on an invalid fixture batch with a good envelope returns `ok`; feeding each of its `items` to `parseResearchItem` and building an `IngestResponse` from the results (`index`, the readable `externalId`, the issues unchanged) gives a value that `parseIngestResponse` accepts. `parseBatchEnvelope` refuses `schemaVersion: 2`, a non-array `items` (`items`: `Expected array`) and an unknown key.

### 6. JSON Schema: builder, command, committed file (C14)

`src/json-schema.ts`:

- `buildJsonSchema(): string`. Convert with zod 4's `z.toJSONSchema`, target `draft-2020-12`. Suggested route: put the named schemas in a private `z.registry<{ id: string }>()` and call `z.toJSONSchema(registry, { target: "draft-2020-12", uri: (id) => "#/$defs/" + id })`, then assemble `{ "$schema": "https://json-schema.org/draft/2020-12/schema", "title": "Research contract", "schemaVersion": 1, "$defs": <result.schemas> }`. If descriptions set with `.meta()` do not appear by that route, pass `metadata` or move the ids into `.meta({ id })`; the tests below decide.
- Named definitions, at least: `Region`, `ResearchBrief`, `Source`, `Image`, `ResearchItem`, `ResearchBatch`, `IngestResponse`. Drop any per-definition `$schema` or `$id` that would break the `#/$defs/` refs.
- Sort object keys recursively, `JSON.stringify(value, null, 2)`, one trailing newline. Arrays keep their order.
- No `z.transform`, `z.date` or other type the converter cannot represent; leave `unrepresentable` at its default so a mistake throws.

`scripts/generate-json-schema.ts`: write `buildJsonSchema()` to `../schema/research-contract.schema.json`, resolved from `import.meta.url`. Run `pnpm contract:schema` and commit the file. Run it again as the last step of task 7 in case a description changed.

Tests (`test/json-schema.test.ts`):

- Drift: read the committed file as text and compare with `buildJsonSchema()`. On a difference fail with a message that contains `pnpm contract:schema`. (`expect(committed, "…run pnpm contract:schema…").toBe(built)`.)
- Structure, read from the parsed committed file: `$schema` is the 2020-12 URI; `$defs` has the six names in the ticket; every `$ref` in the file starts with `#/$defs/` and names an existing definition; `Source` has `additionalProperties: false`; in each `ResearchItem` branch `sources.minItems` is 1 and `title.maxLength` is 140 (follow one `$ref` if the converter extracted the branch); `summary.maxLength` is 300 and `Source.excerpt.maxLength` is 500.
- Cross-field rules are readable: the descriptions of `endsAt`, `window.to` (or `window`) and `price.max` are non-empty strings.
- `buildJsonSchema()` called twice returns the same text and ends with a newline.

### 7. Fixtures for the demo region (C15, C16)

`fixtures/demo.ts`:

- `demoRegion(): Region` and `demoBrief(): ResearchBrief`, each returning a fresh object.
- Invent the name and slug and check they are not a real place. Suggested: name `Marrowmere`, slug `marrowmere`. Time zone and country are real values by necessity (suggested `Europe/London`, `GB`, locale `en-GB`); they appear in this folder only.
- All URLs use reserved example domains (`https://news.example/...`, `https://venue.example/...`). Venue, street, people and organisation names are invented. Times are fixed literals inside the brief's window (use 2030 dates).

`fixtures/valid-batches.ts`:

```ts
export interface ValidBatchFixture { name: string; batch: ResearchBatch }
export function validBatches(): ValidBatchFixture[];
```

- Write the data as a `const` checked with `satisfies`, and return `structuredClone` of it so a test can break a copy.
- `mixed`: one event and one news item, each with two sources and an image.
- `optional-fields`: a free event with every optional field present (`endsAt`, address, `lat`/`lng`, `bookingUrl`, `organiser`); a priced event with the fewest fields; an all-day event; a news item with `location`, `people`, `organisations`; a news item with none. Use `Z` in some times and a numeric offset in others.
- Every item's `regionSlug` is the demo slug and the batch's `briefId` is the demo brief's.

`fixtures/invalid-batches.ts`:

```ts
export interface InvalidBatchFixture { name: string; batch: unknown; issues: Issue[] }
export function invalidBatches(): InvalidBatchFixture[];
```

- Build each from a valid batch with one change, so the fault is plain to read. `Issue` is imported as a type from `../src/index.ts` (fixtures may import the contract; the contract may not import fixtures).
- One fixture per fault, with the full expected list:

| `name` | Change | Expected issues |
| --- | --- | --- |
| `no-sources` | first item `sources: []` | `items.0.sources`: `Must have at least one entry` |
| `ends-before-start` | event `endsAt` one hour before `startsAt` | `items.0.event.endsAt`: `Must be after startsAt` |
| `time-without-offset` | news `happenedAt: "2030-05-02T08:00:00"` | `items.1.news.happenedAt`: the time message |
| `title-too-long` | 141-character title | `items.0.title`: `Must be at most 140 characters` |
| `unknown-kind` | `kind: "sport"` | `items.0.kind`: `Must be "event" or "news"` |
| `wrong-schema-version` | batch `schemaVersion: 2` | `schemaVersion`: `Must be 1` |
| `unknown-field` | item with `imagez` | `items.0.imagez`: `Unknown field` |
| `several-faults` | second item: no sources, summary of 301, `confidence: 1.2` | three issues under `items.1`, in the order the parse returns them |

Tests (`test/fixtures.test.ts`):

- `demoBrief()` parses with `parseResearchBrief`; its `region` equals `demoRegion()`.
- `it.each(validBatches())`: `parseResearchBatch(batch)` is `{ ok: true }` and `value` equals the input.
- Across the valid batches there is at least one `event` and one `news` item, one `price: "free"`, one price object, one `allDay: true`, one time ending in `Z` and one with a numeric offset.
- `it.each(invalidBatches())`: the result is `{ ok: false }` and `issues` equals the stored list exactly (`toEqual`).
- The invalid fixture names include the six the ticket requires.
- Fixture functions return fresh copies: changing one result does not change the next call's.

C15's "validates against the JSON Schema" is met by the structure test in task 6; no validator library is added (solution doc, Testing Decisions).

### 8. No place in contract code (C17)

Test (`test/place-names.test.ts`):

- Collect every file under the package's `src/`, `scripts/` and `schema/` folders plus its `package.json` (walk with `node:fs`, paths from `import.meta.url`).
- From `demoRegion()` take `name`, `slug`, `timeZone` and the city part of the time zone. For each file assert the text contains none of them, compared without regard to case. For `country`, assert no file contains it as a quoted string (`"GB"` or `'GB'`); a bare two-letter match would hit ordinary words.
- Assert no file's text matches `/fixtures/` in an import or export specifier (`/from\s+["'][^"']*fixtures/`).
- Assert the collected list is not empty and includes `src/index.ts`, so a wrong path cannot make the test pass on nothing.

### 9. Final gate

- `pnpm contract:schema`, then `git diff --exit-code packages/research-contract/schema` shows no change.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` pass at the root.
- `pnpm-lock.yaml` is unchanged.
- `GLOSSARY.md` terms match the names used in code and comments (research brief, research item, research batch, ingest response, issue, region, demo region).

## Criterion to test map

| Criterion | Test file |
| --- | --- |
| C1, C4 to C11, C13 | `test/contract.test.ts` |
| C2, C3 | `test/contract.test.ts` |
| C12 | `test/ingest-response.test.ts` |
| C14 | `test/json-schema.test.ts` |
| C15, C16 | `test/fixtures.test.ts` |
| C17 | `test/place-names.test.ts` |
| C18 | the root gate (task 9) |

## Browser plan

None. The change has no page; nothing is visible in the local app.

## Notes for the reviewer

- The decider's answers are all applied: no workspace file; strict objects; `index` on every ingest result with `externalId` optional on `invalid`; dot-joined paths; `Z` accepted; shape-only `timeZone`, `locale` and `country`.
- zod 4.6.7 behaviour was read from its type declarations, not run, in this phase. Three points are pinned by tests and may need a small change to the suggested route, not to the interface: the exact strings `z.iso.datetime({ offset: true })` accepts, whether nested union issue paths are relative, and how registry conversion carries descriptions.
