# Content platform

The content platform publishes events and news for one region.

- The **site** (`apps/site`) is an EmDash and Astro site. EmDash holds the entries; readers see the home page, the events page and the news page.
- The **content server** (`apps/content`) accepts research batches from research agents, keeps the items in DuckDB, runs the editorial checks, sends checked items to EmDash as drafts and publishes them through the publication cycle.
- The **research contract** (`packages/research-contract`) is the set of schemas research agents and the content server share: the research brief, the research batch and the ingest response.

The site and the content server run together are the **platform**. The same repository also holds the software factory; see [`SPEC.md`](SPEC.md) and the agent guide [`claude.md`](claude.md) for that.

## Install

You need Node 22 and pnpm. Then, at the repository root:

```sh
pnpm install
```

## Run the platform locally

```sh
pnpm platform:dev
```

This one start command starts both parts:

- the site on `http://127.0.0.1:4321` (the EmDash admin is at `/_emdash/admin`);
- the content server on `http://127.0.0.1:8788`.

On its first run the site creates and seeds its database. Stop both parts with Ctrl+C (or SIGTERM to the command). If one part ends by itself, the other is stopped too and the command exits with a failure.

Each part can still be started alone with `pnpm site:dev` or `pnpm content:server`.

### Configuration

Every setting is an environment variable. Relative paths are taken from the folder the command runs in (the site's from `apps/site`).

| Variable | Default | What it sets |
| --- | --- | --- |
| `SITE_PORT` | `4321` | The site's port. |
| `CONTENT_PORT` | `8788` | The content server's port. |
| `EMDASH_URL` | `http://127.0.0.1:<SITE_PORT>` | The EmDash the content server writes to. The start command points it at the site it started. |
| `EMDASH_TOKEN` | none | The EmDash API token the content server uses. Without it draft runs and the publication cycle are off. |
| `CONTENT_DB` | `data/content.duckdb` | The content server's database file. |
| `CONTENT_SLOTS` | `apps/content/config/slots.json` | The slot configuration; a missing file gives the default slots. |
| `REGION_CONFIG` | `apps/site/config/region.json` | The region configuration, read by the site and, for its time zone, by the content server. |
| `CONTENT_CYCLE_INTERVAL_MS` | `60000` | A cycle run every so many milliseconds; `0` turns the timer off. |
| `CONTENT_URL_TIMEOUT_MS` | `10000` | How long the source check waits for each source URL. |
| `SITE_DATA_DIR` | `apps/site/data` | The site's data folder: its database, uploads and secrets. |

Ports must be whole numbers from 1 to 65535, and the two must differ. A wrong value or a port already in use stops the start command before either part starts, with a message that names the variable.

The content server's default port, 8788, is also the port the software factory's browser tests use for their own throwaway API. If both run on one machine, set `CONTENT_PORT` to another port.

### The EmDash token

The content server writes to EmDash with an API token that a person makes:

1. Open the EmDash admin at `http://127.0.0.1:4321/_emdash/admin` and register.
2. Make an API token with the Editor role.
3. Start the platform with it: `EMDASH_TOKEN=<token> pnpm platform:dev`.

Without `EMDASH_TOKEN` the content server still accepts batches and runs checks, but draft runs and the publication cycle answer 503. The start command never makes or fetches a token, and never prints it.

## Send a research batch

The `content` command talks to the content server (at `CONTENT_URL`, default `http://127.0.0.1:8788`). Add `--json` for machine output. Run the steps in this order:

| Step | Command | HTTP route |
| --- | --- | --- |
| Register the research brief | `pnpm content brief brief.json` | `POST /api/briefs` |
| Send the research batch | `pnpm content ingest batch.json` | `POST /api/batches` |
| Run the check run | `pnpm content check` | `POST /api/checks` |
| Run the draft run | `pnpm content draft` | `POST /api/drafts` |
| Run a cycle run | `pnpm content cycle` | `POST /api/cycle` |
| Or publish one item now | `pnpm content publish <id>` | `POST /api/items/:id/publish` |
| See where every item is | `pnpm content status` | `GET /api/status` |

- The ingest response has one result per item: `accepted` (stored), `duplicate` (already stored, unchanged) or `invalid` (the item breaks the research contract; nothing is stored for it). An invalid item does not stop the rest of its batch.
- The check run moves each received item to `checked` or `rejected`, with its failures. The draft run makes an EmDash draft for each checked item. A cycle run publishes events at once and gives news items a slot, then publishes them when their slot comes; `pnpm content calendar` shows the slots.
- See the result on the site: `/`, `/events` and `/news`, and the drafts in the EmDash admin.

About sources: the editorial checks ask each source URL, so an item whose sources cannot be reached is rejected. The fixture batches in `packages/research-contract/fixtures` use invented hosts, so the check run of a locally started platform rejects them. To see them go all the way to published pages, run the end-to-end test, `pnpm platform:e2e`.

## Tests

```sh
pnpm platform:e2e   # the end-to-end test: starts its own site and content server, fixture batches to published pages
pnpm lint           # oxlint
pnpm typecheck      # tsc --noEmit
pnpm test           # unit tests (does not start the site)
pnpm verify         # the gate: lint, typecheck, unit tests and browser tests
```

The end-to-end test needs no person and no network: it uses its own free ports, a throwaway data folder and a token from the site's development-only setup route. It is not part of `pnpm test` or `pnpm verify`.

## More

- [`specs/content-platform.md`](specs/content-platform.md): the content platform's spec.
- [`GLOSSARY.md`](GLOSSARY.md): the words used here and in the code.
- [`SPEC.md`](SPEC.md) and [`claude.md`](claude.md): the software factory and the agent guide.
