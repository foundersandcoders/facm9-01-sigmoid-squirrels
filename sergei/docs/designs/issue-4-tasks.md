# Tasks: CP-01 Workspace and EmDash site skeleton (issue #4)

> Solution: `docs/designs/issue-4-solution.md`. Criteria numbers (1 to 11) below are that document's.
> Vocabulary: module, interface, seam, adapter, depth (`codebase-design`); region configuration, site, collection, entry, seed (`specs/content-platform.md`).

## 0. Decisions already made (do not reopen)

| Topic | Decision |
|---|---|
| Criterion 10 (admin edit shows after reload) | **Person** verifies at merge time. The browser check covers public pages only. No signed-in browser profile is built or assumed. |
| Verify framework (`src/verify`) | **Not applied** to the site's `.astro` pages in this ticket. All logic lives in plain TypeScript modules under the gate. The PR description says so. |
| EmDash secret | The start command may generate it: environment value wins; otherwise a random value from `node:crypto`, written once to a git-ignored file in the site's data folder with mode `0600`, reused later, never printed, never committed. |
| GLOSSARY / ADR | No `GLOSSARY.md` change (no new term: all come from the spec). No ADR (nothing here is both hard to reverse and surprising). |
| `factory.policy.json` | Not changed. |

## 1. Shape of the change

```
pnpm-workspace.yaml              new   members apps/*, packages/*; allowed install scripts
package.json                     edit  one script: site:dev
tsconfig.json                    edit  include the site's TypeScript
vite.config.ts                   edit  test.include gets the site's test files
pnpm-lock.yaml                   edit  by pnpm install
claude.md                        edit  site command, port variable, layout line
apps/site/
  package.json                   name "site", private; scripts dev / seed
  astro.config.mjs               server output, Node adapter, EmDash integration (SQLite + local uploads in data/)
  tsconfig.json                  for the editor and Astro only (extends astro/tsconfigs/strict); the gate uses the root one
  .gitignore                     data/, .astro/, dist/, node_modules/
  config/region.json             the demo region (data)
  seed/seed.json                 collections, taxonomies, sample entries
  scripts/start.ts               entry of the one start command (thin)
  src/env.d.ts                   Astro client types, committed
  src/live.config.ts             EmDash loader, as in the starter (only if the starter has it)
  src/lib/region.ts              MODULE region
  src/lib/home-listing.ts        MODULE home listing
  src/lib/site-env.ts            MODULE site environment (port, secrets, port-free check)
  src/lib/*.test.ts              tests (test-writing phase)
  src/layouts/Base.astro         header with region name, <html lang>
  src/pages/index.astro          home page: query EmDash, call home listing, place values
```

Three deep modules carry all the logic. The `.astro` files and `scripts/start.ts` only wire them together. EmDash and Astro are used directly, with no wrapper: there is one adapter for each (the real one), so a seam of our own in front of them would be hypothetical.

### Seams the tests go at

| Seam | Interface crossed | Test kind |
|---|---|---|
| S1 running site over HTTP | `GET /` on `http://localhost:$SITE_PORT` | browser check (plan in §6) |
| S2 home listing | `buildHomeListing(entries, region)` | vitest, pure |
| S3 region | `parseRegion(input)`, `loadRegion(env, cwd)` | vitest; `loadRegion` reads real files in a temp folder |
| S4 site environment | `sitePort(env)`, `ensureSecrets(opts)`, `assertPortFree(port)` | vitest; temp folder and a real socket on port 0 |
| S5 seed file | the committed `apps/site/seed/seed.json` | vitest reads the file |

Dependency categories (DEEPENING.md): S2 is in-process. S3 and S4 use the file system and a local socket, which are local-substitutable with the real thing in a temp folder, so no port and no fake. EmDash is exercised only at S1.

## 2. Alternatives compared

**A. How the gate covers the site.**
1. *Root configuration includes the site* (chosen). Root `tsconfig.json` `include` gets `apps/*/src`, `apps/*/scripts`, `packages/*/src`; root `vite.config.ts` `test.include` gets `apps/*/{src,scripts}/**/*.test.ts` and `packages/*/src/**/*.test.ts`. The factory's commands stay as they are (`server/config.ts`). One compiler (TypeScript 7), one rule set, no new gate command. Cost: site `.ts` files must type-check without Astro's generated `.astro/types.d.ts`.
2. *Per-package scripts with `pnpm -r`*. Rejected: the factory runs `pnpm exec tsc --noEmit` at the root, so the gate would not see the site without changing factory configuration, and `astro check` needs an older compiler.
3. *TypeScript project references*. Rejected: `tsc --noEmit` without `--build` ignores references.

**B. The start command.**
1. *A TypeScript start script* (chosen): `pnpm site:dev` → `pnpm --filter site run dev` → `tsx scripts/start.ts`. It validates the region, reads the port, ensures the secret, initialises and seeds EmDash when needed, then runs `astro dev`. The decisions inside it (port parsing, secret handling, port-free check) sit in the site-environment module and are tested at S4.
2. *A shell chain in `package.json`* (`emdash init && emdash seed && astro dev --port $SITE_PORT`). Rejected: the default port, the strict port, the secret and "seed only once" cannot be expressed or tested there.

**C. Where "published only" is enforced.** Both: the page asks EmDash for `status: "published"`, and `buildHomeListing` drops any entry that carries a `status` other than `"published"`. The second is one line, is tested at S2, and keeps drafts off the page if the query option is ever dropped.

**D. Seed-format knowledge in the seed test.** The test reads the JSON directly (chosen) instead of through a `readSeed` module. A module used only by a test fails the deletion test. The format assumptions are listed in §4 T5 so the test writer and the implementer use the same ones.

## 3. Check against the installed EmDash first (implementer, before T6)

I could not query the package registry in the design phase. The following come from EmDash's documentation as I know it and must be confirmed in `apps/site/node_modules/emdash` (its README, `package.json` `exports`/`bin`, and the starter template) right after the scaffold. Where reality differs, follow the installed version and say so in the PR description.

| Assumed | Used in |
|---|---|
| Package `emdash`; integration `import emdash, { local } from "emdash/astro"`; `import { sqlite } from "emdash/db"`; needs `@astrojs/node`, `@astrojs/react`, `react`, `react-dom` | `astro.config.mjs` |
| CLI `emdash init` (creates the database, runs migrations) and `emdash seed [file]` (applies the seed; safe to repeat, skips what exists) | `scripts/start.ts` |
| Seed path declared in the site's `package.json` as `"emdash": { "seed": "seed/seed.json" }` | `apps/site/package.json` |
| Query: `import { getEmDashCollection } from "emdash"`; `const { entries } = await getEmDashCollection("events", { status: "published" })`; each entry is `{ id, data: { …fields } }`, possibly with `slug` and `status` | `index.astro`, input type of S2 |
| Secret variables `EMDASH_AUTH_SECRET` and `EMDASH_PREVIEW_SECRET` | `scripts/start.ts` |
| Seed format: see T5 | `seed.json`, S5 |
| Public pages answer before any admin user exists (only `/_emdash/admin` redirects to setup) | criterion 8 |

If the seed format in T5 is wrong in a way that makes the locked seed test impossible to satisfy, or public pages redirect to setup before a passkey exists, **stop and report**; do not edit the test and do not create a credential.

## 4. Tasks

Order: T1 → T2 → (tests T3t, T4t, T5t, T7t by the test-writing phase) → T3 → T4 → T5 → T6 → T7 → T8 → T9.

### T1. Workspace (criteria 1, 11)

- `pnpm-workspace.yaml`: `packages: ["apps/*", "packages/*"]`. Add `onlyBuiltDependencies` with exactly the packages the site needs to start (expected: `better-sqlite3`, `esbuild`, `sharp`; confirm from the install output). Name each in the PR description.
- Root `package.json`: add `"site:dev": "pnpm --filter site run dev"`. No other change; no new root dependency.
- `apps/site/package.json`: `"name": "site"`, `"private": true`, `"type": "module"`. Scripts: `"dev": "tsx scripts/start.ts"`, `"seed": "emdash seed"`. Dependencies: `astro`, `emdash`, `@astrojs/node`, `@astrojs/react`, `react`, `react-dom`, `zod` (same range as the root, `^4.6.7`), and the SQLite driver if EmDash asks for it as a peer. Dev dependency: `tsx`. Do not add `typescript` or `@astrojs/check` (TypeScript 7 at the root is the gate's compiler; solution doc, Further Notes).
- `apps/site/.gitignore`: `data/`, `.astro/`, `dist/`, `node_modules/`.
- Run `pnpm install` once to write the lockfile; then `pnpm install --frozen-lockfile` must pass.
- Check `pnpm dev`, `pnpm factory:server`, `bin/factory help` still start (criterion 1).

### T2. Gate coverage (criterion 2)

- Root `tsconfig.json` `include`: add `"apps/*/src"`, `"apps/*/scripts"`, `"packages/*/src"`. No option is loosened.
- Root `vite.config.ts` `test.include`: add `"apps/*/{src,scripts}/**/*.test.ts"` and `"packages/*/src/**/*.test.ts"`. Nothing else changes; the environment stays `jsdom` (site tests use only `Intl`, `node:fs`, `node:net`, `node:os`, `node:path`, which work there; a test that needs it may add `// @vitest-environment node`).
- `.oxlintrc.json`: no change expected. Generated folders are git-ignored, which oxlint honours. If oxlint reports warnings in the starter's `.astro` files, fix the files, do not add ignores or switch rules off.
- `apps/site/src/env.d.ts` (committed): `/// <reference types="astro/client" />`. The root type-check must pass straight after install, with no `astro sync`.
- `apps/site/src/live.config.ts` imports the virtual module `astro:content`. If the root `tsc` cannot resolve it from committed references (try a second reference to Astro's content types in `env.d.ts` first), add that one file to the root `tsconfig.json` `exclude` and give the reason in the PR description: it is declarative, holds no logic, and is exercised by the browser check. This is the only exclusion allowed.
- Site modules import with relative paths and no path aliases, so the root compiler resolves them.
- Prove coverage once by hand and record it in the PR description: a type error, an unused import and a failing assertion placed in `apps/site/src/lib/` each make the matching root command fail. Remove them afterwards.

### T3. Module: region (`apps/site/src/lib/region.ts`) (criteria 6, 7)

Interface:

```ts
export const regionSchema: z.ZodType<Region>;
export interface Region {
  slug: string;        // /^[a-z0-9]+(-[a-z0-9]+)*$/
  name: string;        // non-empty after trim
  timeZone: string;    // IANA; accepted by new Intl.DateTimeFormat("en", { timeZone })
  locale: string;      // BCP 47; accepted by Intl.getCanonicalLocales
  country: string;     // /^[A-Z]{2}$/
  boundingBox?: { west: number; south: number; east: number; north: number };
}
export class RegionConfigError extends Error { readonly fields: string[] }
export function parseRegion(input: unknown): Region;                       // throws RegionConfigError
export function loadRegion(env?: Record<string, string | undefined>, cwd?: string): Region;
```

- `loadRegion` reads the file named by `REGION_CONFIG` (relative paths resolve against `cwd`), default `config/region.json` under `cwd`; defaults `process.env` and `process.cwd()` (prior art: `loadConfig(env, cwd)` in `server/config.ts`). The start script and Astro both run with the site folder as `cwd`.
- Error messages name every wrong field by its key (`timeZone`, `country`, …) and, for file problems, the path. A missing file and invalid JSON are also `RegionConfigError`.
- The module hides: the path rule, JSON reading, zod, the `Intl` checks, error wording. Callers learn one function and one type (depth).
- `apps/site/config/region.json` (demo region, data only): `{ "slug": "riverbend", "name": "Riverbend", "timeZone": "Europe/London", "locale": "en-GB", "country": "GB" }`. The name is invented; no code names it.
- CP-02 will move `regionSchema` to the research contract package; keep it free of site imports.

**Tests (T3t), `apps/site/src/lib/region.test.ts`, seam S3:**
1. A complete configuration parses and returns the same values; `boundingBox` is optional and kept when given.
2. Each of `slug`, `name`, `timeZone`, `locale`, `country` missing → throws `RegionConfigError` whose `fields` and message name that key (table test).
3. `timeZone: "Mars/Olympus"` → error names `timeZone`. `timeZone: "Europe/London"` and `"Pacific/Auckland"` pass.
4. `country: "gb"`, `"GBR"`, `"G"` → error names `country`.
5. `slug: "River Bend"` → error names `slug`. `locale: "not a locale"` → error names `locale`.
6. Two wrong fields → both named.
7. `loadRegion({}, siteDir)` reads the committed `config/region.json` and returns a valid region (`siteDir` from `import.meta.url`). The test does not assert the demo name's text.
8. `loadRegion({ REGION_CONFIG: <temp file> }, cwd)` reads that file; a relative `REGION_CONFIG` resolves against `cwd`.
9. Missing file → `RegionConfigError` whose message contains the path. Invalid JSON → `RegionConfigError`.

### T4. Module: home listing (`apps/site/src/lib/home-listing.ts`) (criteria 8, 9)

Interface:

```ts
export interface CmsEntry { id: string; status?: string; data: Record<string, unknown> }
export interface EventItem {
  id: string; title: string; summary: string | null; venueName: string | null;
  allDay: boolean;
  startsAt: string;      // ISO 8601 UTC instant, for <time datetime>
  startsAtText: string;  // formatted in the region's time zone and locale
}
export interface NewsItem {
  id: string; title: string; summary: string | null;
  happenedAt: string | null; happenedAtText: string | null;
}
export interface HomeListing { events: EventItem[]; news: NewsItem[] }
export function buildHomeListing(
  entries: { events: readonly CmsEntry[]; news: readonly CmsEntry[] },
  region: Pick<Region, "timeZone" | "locale">,
): HomeListing;
```

Behaviour (all hidden behind the one function):
- Reads `title`, `summary`, `venue_name`, `starts_at`, `all_day` (events) and `title`, `summary`, `happened_at` (news) from `entry.data`. Date values may arrive as `Date` or as an ISO string; both are accepted.
- Drops an entry whose `status` is present and not `"published"`. Drops an entry with no usable `title`; drops an event with no valid `starts_at` (they are required fields; a broken entry must not break the page). Never throws on entry content.
- Empty or whitespace-only `summary` / `venue_name` → `null`.
- Events ordered by start, earliest first; news by "happened at", latest first, entries without a date last. Ties keep input order.
- Text: `Intl.DateTimeFormat(region.locale, { timeZone: region.timeZone, dateStyle: "full", timeStyle: "short" })`; for an all-day event, and nowhere else, `dateStyle: "full"` only.
- No clock: nothing depends on "now"; past events are not filtered (CP-07).

**Tests (T4t), `apps/site/src/lib/home-listing.test.ts`, seam S2.** Fixtures are entries in the shape above. Assert on substrings of the formatted text (day number, month name, `HH:MM`), never on the whole string, because separators differ between ICU versions.
1. An event at `2027-06-25T23:30:00Z` with `Europe/London`, `en-GB` → `startsAtText` contains `26`, `June` and `00:30`, and does not contain `25` or `23:30`; `startsAt` is `2027-06-25T23:30:00.000Z`.
2. The same instant with `America/New_York`, `en-US` → text contains `25` and `7:30` (zone and locale both come from the region).
3. All-day event → text contains the local date and no time (no `:`).
4. `starts_at` as a `Date` object and as a string give the same item.
5. Events come out earliest first whatever the input order; news latest first; news without `happened_at` last with `happenedAt: null` and `happenedAtText: null`.
6. Entry with `status: "draft"` is absent; entry with `status: "published"` and entry without `status` are present.
7. Missing `summary` and `venue_name` → `null`; whitespace-only → `null`.
8. Event without `starts_at`, or with `"not a date"`, is dropped and the others remain; entry without a title is dropped; the function does not throw.
9. Empty input → `{ events: [], news: [] }`.
10. News `happened_at` is formatted in the region's zone (same instant as test 1 → contains `26`).

### T5. Seed (`apps/site/seed/seed.json`) (criteria 4, 5, 8, 9)

Assumed format (EmDash seed, version "1"):

```jsonc
{
  "version": "1",
  "collections": [
    { "slug": "events", "label": "Events", "labelSingular": "Event", "supports": ["drafts", "revisions"],
      "fields": [ { "slug": "title", "label": "Title", "type": "string", "required": true }, … ] }
  ],
  "taxonomies": [
    { "name": "category", "label": "Categories", "hierarchical": true, "collections": ["events", "news"],
      "terms": [ { "slug": "music", "label": "Music" } ] }
  ],
  "content": {
    "events": [ { "id": "sample-event-1", "slug": "…", "status": "published",
                  "data": { … }, "taxonomies": { "category": ["music"], "tag": ["free"] } } ]
  }
}
```

Fields (slug, type, required):
- `events`: `title` string required; `summary` text; `body` portableText; `starts_at` datetime required; `ends_at` datetime; `all_day` boolean; `venue_name` string; `venue_address` text; `price` string; `booking_url` string (or EmDash's URL type if it has one); `sources` repeater with sub-fields `url`, `title`, `publisher`, `retrieved_at`, `excerpt`. If the installed version has no repeating type, `sources` is type `json` holding an array of objects with those five keys.
- `news`: `title` string required; `summary` text; `body` portableText; `happened_at` datetime; `sources` as above.
- Taxonomies: categories (name `category`) and tags (name `tag`), EmDash's built-in names, both attached to `events` and `news`, each with at least two terms.
- Sample entries (titles start with "Sample:" and the text is invented; all dates are fixed):
  - 3 published events, including one with `starts_at: "2027-06-25T23:30:00Z"` (26 June, 00:30 in the demo region) and one with `all_day: true`. Each has `summary`, `venue_name`, at least one source, one category, one tag.
  - 2 published news entries with `summary`, `happened_at`, one source each.
  - 1 event with `status: "draft"`, title "Sample: unpublished event (must not appear)".

**Tests (T5t), `apps/site/src/lib/seed.test.ts`, seam S5.** Read the JSON with `node:fs` from a path built from `import.meta.url`.
1. Collection `events` exists with every field slug listed above; `title` and `starts_at` are `required: true`; `starts_at` and `ends_at` have type `datetime`, `all_day` type `boolean`.
2. Collection `news` exists with `title` (required), `summary`, `body`, `happened_at` (type `datetime`), `sources`.
3. `sources` on both has type `repeater` or `json` (accept either). Every source of every sample entry has non-empty `url`, `title`, `publisher`, `retrieved_at`, `excerpt`; `url` parses as a URL.
4. Two taxonomies exist, matched by name `/^categor(y|ies)$/` and `/^tags?$/`; each lists both `events` and `news` in `collections` and has at least one term.
5. `content.events` has at least 2 entries with `status: "published"`, each with `title`, `summary`, `venue_name` and a `starts_at` that parses as a date; `content.news` has at least 2 published entries with `title` and `summary`.
6. At least one entry in the seed has a `status` other than `"published"`.
7. At least one published event has a `starts_at` whose UTC calendar date differs from its calendar date in the time zone of the committed `config/region.json` (computed with `Intl.DateTimeFormat("en-CA", { timeZone })`).
8. Every taxonomy term an entry uses is defined in that taxonomy's `terms`.

### T6. Site scaffold (criteria 3, 8, 10, 11)

- Start from the EmDash Node.js starter at the current stable version. Delete its demo collections, pages, components, content and images. Keep only what the files in §1 need.
- `astro.config.mjs`: `output: "server"`; `adapter: node({ mode: "standalone" })`; `integrations: [react(), emdash({ database: sqlite({ url: "file:./data/site.db" }), storage: local({ directory: "./data/uploads", … }) })]`; `devToolbar: { enabled: false }`; `server: { host: "127.0.0.1" }` (IPv4 explicitly: `localhost` can bind only `::1`, which Node clients cannot reach); `vite: { server: { strictPort: true } }`. No port here: the start script passes it.
- `apps/site/tsconfig.json`: `extends: "astro/tsconfigs/strict"`, plus `noUncheckedIndexedAccess: true`.
- No `.env` file is committed (the policy's `**/.env*` pattern, and criterion 11).

### T7. Module: site environment (`apps/site/src/lib/site-env.ts`) and the start script (criterion 3)

Interface:

```ts
export function sitePort(env: Record<string, string | undefined>): number;
// SITE_PORT unset or empty → 4321. Otherwise an integer 1..65535, else throws an Error naming SITE_PORT.

export function ensureSecrets(opts: {
  names: readonly string[];
  env: Record<string, string | undefined>;
  dir: string;                       // the site's data folder
}): Record<string, string>;
// For each name: the environment value when set and non-empty. Otherwise the value stored in
// <dir>/secrets.json, generated with crypto.randomBytes(32) (hex) on first use. The file is created with
// mode 0o600 (and <dir> is created if missing). Returns name → value. Never logs.

export function assertPortFree(port: number, host?: string): Promise<void>;
// Rejects with an Error naming the port when something already listens there. host defaults to "localhost".
```

`apps/site/scripts/start.ts` (no logic of its own; runs with the site folder as `cwd`):
1. `loadRegion()`; on `RegionConfigError` print the message and exit 1 (criterion 6: stops the site at start).
2. `const port = sitePort(process.env)`; `await assertPortFree(port)`; on failure print and exit 1. It never moves to another port.
3. `const secrets = ensureSecrets({ names: ["EMDASH_AUTH_SECRET", "EMDASH_PREVIEW_SECRET"], env: process.env, dir: "data" })` (names as confirmed in §3). The values go only into the child's environment.
4. If `data/site.db` or the marker `data/.seeded` is missing: run `emdash init`, then `emdash seed`, then write the marker. An existing, seeded database is never touched, so editors' changes survive restarts.
5. Spawn `astro dev --port <port> --host 127.0.0.1` (after `assertPortFree(port, "127.0.0.1")`) with inherited output, forward `SIGINT`/`SIGTERM`, and exit with the child's code.

**Tests (T7t), `apps/site/src/lib/site-env.test.ts`, seam S4:**
1. `sitePort({})` and `sitePort({ SITE_PORT: "" })` → 4321; `"4400"` → 4400.
2. `"abc"`, `"0"`, `"70000"`, `"43.5"`, `"-1"` → throws; message contains `SITE_PORT`.
3. `ensureSecrets` in an empty temp folder → returns a value of at least 64 hex characters for each name; `secrets.json` exists with mode `0o600` (`stat.mode & 0o777`).
4. A second call returns the same values and does not rewrite them; two names get different values.
5. With the name set in `env`, the environment value is returned, and the file does not contain it.
6. A name added later (file exists with one name) is generated and the first one is kept.
7. The folder is created when missing.
8. `assertPortFree` rejects, naming the port, while a `node:net` server listens on it (listen on port 0 on `localhost`, read the port); resolves after the server closes.

### T8. Pages (criteria 7, 8, 9, 10)

- `src/layouts/Base.astro`: props `{ title?: string }`. Calls `loadRegion()` in the frontmatter. Renders `<html lang={region.locale}>`, `<title>`, a viewport meta tag, and `<header><a href="/" data-testid="region-name">{region.name}</a></header>`. A few lines of plain CSS (readable at 360 px wide). No client script.
- `src/pages/index.astro`: `export const prerender = false`. Frontmatter: query `events` and `news` from EmDash with `status: "published"` through `getEmDashCollection`, call `buildHomeListing({ events, news }, region)`, set `Astro.response.headers.set("Cache-Control", "no-store")`. Markup:
  - `<section data-testid="events-list">` with `<h2>Events</h2>` and one `<li data-testid="event-item">` per event: title, summary, venue name, `<time datetime={startsAt}>{startsAtText}</time>`.
  - `<section data-testid="news-list">` with `<h2>News</h2>` and one `<li data-testid="news-item">` per news entry: title, summary, `<time>` when there is a date.
  - An empty list shows one line of text ("No events yet." / "No news yet.").
- The `.astro` files hold no conditions beyond "show when not null" and no formatting.

### T9. Documentation and PR notes

- `claude.md`: in Commands add `pnpm site:dev   # the site (EmDash + Astro) on http://localhost:$SITE_PORT, default 4321; creates and seeds its database on first run`. In Layout add `apps/site/`: "the regional site. Logic lives in `src/lib/*.ts` (under the gate); `.astro` files only place values."
- The PR description (written by the factory from the summary; the implementer's summary must carry these points):
  - Criterion 10 is marked **person**, with steps: run `pnpm site:dev`; open `http://localhost:4321/_emdash/admin` on the same host and port you will keep using (passkeys are bound to the origin); register the passkey; open a sample event, change its title, save and publish; reload `http://localhost:4321/`; the new title shows without a restart.
  - The verify framework (`src/verify`) is not yet applied to the site; it can be asked for in CP-07 to CP-09.
  - Secret: variables `EMDASH_AUTH_SECRET` and `EMDASH_PREVIEW_SECRET` (as confirmed), file `apps/site/data/secrets.json` (git-ignored, mode 0600), generated only when the environment gives no value. A deployed site must get its secret from the environment; deployment is out of scope.
  - The install scripts allowed in `pnpm-workspace.yaml`, by name.
  - Operator settings for the browser check: `FACTORY_ENV_START="pnpm site:dev"`, `FACTORY_ENV_HEALTH="http://localhost:4321/"`.
  - Any difference found in §3, and the `live.config.ts` exclusion if it was needed.

## 5. Criteria → where each is checked

| # | Criterion | Check |
|---|---|---|
| 1 | Workspace | gate (frozen install), person (factory commands still start) |
| 2 | Gate covers the site | gate: T3t, T4t, T5t, T7t run from the root; hand proof in T2 |
| 3 | One command, configured port | S4 tests; browser (site answers on the configured URL) |
| 4, 5 | Collections | S5 tests; person sees the fields in the admin |
| 6 | Region configuration | S3 tests |
| 7 | Header shows the region | S3 tests; browser |
| 8 | Home page lists seed content | S2 tests; browser |
| 9 | Region time zone | S2 tests, S5 test 7; browser |
| 10 | Admin edit shows after reload | **person** (steps in T9) |
| 11 | No secrets or data files | review of the diff; `apps/site/.gitignore` |

## 6. Browser plan (public pages only)

The site runs at the factory's browser URL (default `http://localhost:4321`), started with `pnpm site:dev` on a fresh checkout, with the demo region and the seed.

| Criterion | Path | Steps |
|---|---|---|
| 3. The site starts with one command on the configured port | `/` | Open `/`. The response is HTTP 200 and the page has a header and two lists. |
| 7. The header shows the region name; page language is the region's locale | `/` | Read `[data-testid="region-name"]`: it equals the `name` in `apps/site/config/region.json` ("Riverbend"). Read `document.documentElement.lang`: it is `en-GB`. |
| 8. The home page is server-rendered from EmDash and lists the sample events and news | `/` | Fetch the raw HTML of `/` (no script execution) and check it contains `[data-testid="event-item"]` and `[data-testid="news-item"]` markup with titles starting "Sample:". In the page: at least 2 event items and 2 news items; each shows a title and a summary; each event shows a venue name and a `<time>`. No item contains "must not appear" (the draft). |
| 9. Times are in the region's time zone | `/` | Find the event whose `<time datetime>` is `2027-06-25T23:30:00.000Z`. Its visible text contains "26 June" and "00:30", not "25 June" or "23:30". |
| 4, 5. Collections exist (public side only) | `/_emdash/admin` | Open the path. It answers without a server error (a setup or sign-in screen). Do not register a passkey and do not go further. |
| 10. Admin edit shows after reload | n/a | Not checked in the browser: needs a person's passkey. Steps are in T9. |
