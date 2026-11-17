// The end-to-end test: fixture batches from ingest to published pages, on a platform this file
// starts itself with the start command. Run with `pnpm platform:e2e`; not part of `pnpm test`.
//
// The start command gives the real site (and an idle content server, asked only for its status).
// The content server that drives the pipeline runs in this process, with a settable clock and a URL
// checker that answers for the fixtures' invented hosts without the network. The EmDash token comes
// from the site's dev-bypass route; it is held in memory and never printed.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { demoBrief, invalidBatches, validBatches } from "../../../packages/research-contract/fixtures/index";
import { loadSlotConfig, loadTimeZone } from "../../content/src/config";
import { startServer } from "../../content/src/server";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const SITE_START_LIMIT_MS = 240_000;
const STOP_LIMIT_MS = 30_000;

const START_CLOCK = "2030-05-04T09:00:00Z";
const AFTER_NEWS_SLOTS = "2030-05-04T16:30:00Z";

const EVENT_TITLES = ["Lantern evening on the quay", "Story hour at the reading room", "Organ recital", "Craft fair"];
const NEWS_TITLES = ["Summer ferry timetable adds evening crossings", "Library opening hours change"];
const VALID_TITLES = [...EVENT_TITLES, ...NEWS_TITLES];
const VALID_IDS = [
  "news-example-lantern-evening-2030",
  "news-example-reading-hour",
  "news-example-organ-recital",
  "news-example-craft-fair",
  "news-example-ferry-timetable-2030",
  "news-example-library-hours",
];
const EVENT_IDS = VALID_IDS.slice(0, 4);
const NEWS_IDS = VALID_IDS.slice(4);
const LONG_TITLE = "a".repeat(141);

// ---------------------------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------------------------

let tmp = "";
let sitePortNumber = 0;
let contentPortNumber = 0;
let command: ChildProcess | undefined;
let commandExit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
let output = "";
let token = "";
let clock = new Date(START_CLOCK);
let pipeline: Awaited<ReturnType<typeof startServer>> | undefined;
let content = "";
const site = () => `http://127.0.0.1:${sitePortNumber}`;

const untouched = [join(ROOT, "apps/site/data"), join(ROOT, "data/content.duckdb")];
const before = new Map<string, number | null>();
const mtime = (path: string): number | null => (existsSync(path) ? statSync(path).mtimeMs : null);

let entriesBeforeIngest = new Set<string>();
const itemIds = new Map<string, string>();

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      server.close(() => resolvePort(address.port));
    });
  });
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The text without the token, for any message this file builds. */
const redact = (text: string) => (token === "" ? text : text.split(token).join("***"));

function decodeEntities(html: string): string {
  return html
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

async function page(path: string): Promise<{ status: number; html: string; text: string }> {
  const res = await fetch(`${site()}${path}`);
  const html = await res.text();
  return { status: res.status, html, text: decodeEntities(html) };
}

/** The decoded contents of each `<li data-testid="...">` element on the page. */
function elements(html: string, testId: string): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`<li[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)</li>`, "g");
  for (const match of html.matchAll(pattern)) found.push(decodeEntities(match[1] ?? ""));
  return found;
}

const ACTOR = { "x-content-actor": "e2e" };

/** The parts of a content server answer this file reads; each is narrowed where it is used. */
interface ApiJson {
  results?: unknown;
  items?: unknown;
}

/** The part of an EmDash answer this file reads; narrowed where it is used. */
interface EmDashBody {
  data?: unknown;
}

async function post(path: string, body?: unknown): Promise<{ status: number; json: ApiJson }> {
  const res = await fetch(`${content}${path}`, {
    method: "POST",
    headers: { ...ACTOR, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as ApiJson };
}

async function get(path: string): Promise<{ status: number; json: ApiJson }> {
  const res = await fetch(`${content}${path}`, { headers: ACTOR });
  return { status: res.status, json: (await res.json()) as ApiJson };
}

interface ItemDoc {
  item: { id: string; externalId: string; stage: string; failures: { check: string }[] };
  history: { stage: string; reason: string; at: string }[];
  publication: { collection: "events" | "news"; entryId: string; slot: string | null } | null;
}

async function itemDoc(externalId: string): Promise<ItemDoc> {
  const id = itemIds.get(externalId);
  if (!id) throw new Error(`no item id for ${externalId}`);
  const answer = await get(`/api/items/${id}`);
  expect(answer.status).toBe(200);
  return answer.json as ItemDoc;
}

async function emdash(path: string): Promise<{ status: number; body: EmDashBody | null }> {
  const res = await fetch(`${site()}${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: res.status, body: (await res.json().catch(() => null)) as EmDashBody | null };
}

/** The ids of every entry in EmDash's events and news collections, following cursors. */
async function entryIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const collection of ["events", "news"]) {
    let cursor: string | undefined;
    do {
      const query = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const answer = await emdash(`/_emdash/api/content/${collection}?${query}`);
      if (answer.status !== 200) throw new Error(`EmDash list of ${collection} answered ${answer.status}`);
      const data = answer.body?.data as { items: { id: string }[]; nextCursor?: string };
      for (const entry of data.items) ids.add(entry.id);
      cursor = data.nextCursor || undefined;
    } while (cursor);
  }
  return ids;
}

async function slugOf(externalId: string): Promise<string> {
  const doc = await itemDoc(externalId);
  if (!doc.publication) throw new Error(`${externalId} has no publication`);
  const answer = await emdash(`/_emdash/api/content/${doc.publication.collection}/${doc.publication.entryId}`);
  expect(answer.status).toBe(200);
  const data = answer.body?.data as { item?: { slug?: unknown } } | undefined;
  const slug = data?.item?.slug;
  if (typeof slug !== "string" || slug === "") throw new Error(`no slug for ${externalId}`);
  return slug;
}

/** Whether a TCP connection to the port is refused. */
function refused(port: number): Promise<boolean> {
  return fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5_000) }).then(
    () => false,
    () => true,
  );
}

function stopGroup(signal: NodeJS.Signals): void {
  if (command?.pid === undefined) return;
  try {
    process.kill(-command.pid, signal);
  } catch {
    // The group has already gone.
  }
}

async function ended(limitMs: number): Promise<boolean> {
  if (!commandExit) return true;
  return Promise.race([commandExit.then(() => true), pause(limitMs).then(() => false)]);
}

// ---------------------------------------------------------------------------------------------
// Setup and teardown
// ---------------------------------------------------------------------------------------------

beforeAll(async () => {
  for (const path of untouched) before.set(path, mtime(path));

  tmp = mkdtempSync(join(tmpdir(), "platform-e2e-"));
  const region = JSON.parse(readFileSync(join(ROOT, "apps/site/config/region.json"), "utf8")) as Record<string, unknown>;
  const regionFile = join(tmp, "region.json");
  writeFileSync(regionFile, JSON.stringify({ ...region, home: { eventCount: 50, newsCount: 50 } }, null, 2));

  sitePortNumber = await freePort();
  do contentPortNumber = await freePort();
  while (contentPortNumber === sitePortNumber);

  const env: Record<string, string | undefined> = {
    ...process.env,
    SITE_PORT: String(sitePortNumber),
    CONTENT_PORT: String(contentPortNumber),
    SITE_DATA_DIR: join(tmp, "site"),
    CONTENT_DB: join(tmp, "idle.duckdb"),
    REGION_CONFIG: regionFile,
    CONTENT_CYCLE_INTERVAL_MS: "0",
  };
  delete env.EMDASH_TOKEN;
  delete env.EMDASH_URL;

  const child = spawn("pnpm", ["platform:dev"], { cwd: ROOT, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  command = child;
  commandExit = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal })));
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });

  let exitedEarly = false;
  void commandExit.then(() => {
    exitedEarly = true;
  });
  const hasExited = (): boolean => exitedEarly;
  const deadline = Date.now() + SITE_START_LIMIT_MS;
  let up = false;
  while (!up && !hasExited() && Date.now() < deadline) {
    try {
      const res = await fetch(`${site()}/`, { signal: AbortSignal.timeout(10_000) });
      await res.body?.cancel().catch(() => undefined);
      up = res.status === 200;
    } catch {
      // Not listening yet.
    }
    if (!up) await pause(1_000);
  }
  if (!up) {
    throw new Error(`The site did not answer on port ${sitePortNumber} within 240 s\n${output}`);
  }

  const bypass = await fetch(`${site()}/_emdash/api/setup/dev-bypass?token=1`, {
    method: "POST",
    headers: { "X-EmDash-Request": "1", Origin: site() },
  });
  const bypassBody = (await bypass.json().catch(() => null)) as { data?: { token?: unknown }; error?: { code?: unknown } } | null;
  const issued = bypassBody?.data?.token;
  if (bypass.status !== 200 || typeof issued !== "string" || issued === "") {
    throw new Error(`dev-bypass answered ${bypass.status} without a token (${String(bypassBody?.error?.code ?? "no code")})`);
  }
  token = issued;

  pipeline = await startServer({
    port: 0,
    dbPath: join(tmp, "content.duckdb"),
    emdash: { url: site(), token },
    checkUrl: async (url: string) => {
      const host = new URL(url).hostname;
      if (host === "unreachable.example") return { error: "not reachable" };
      if (host.endsWith(".example")) return { status: 200 };
      return { error: "unexpected host" };
    },
    now: () => clock,
    slots: await loadSlotConfig({}, ROOT),
    timeZone: await loadTimeZone({ REGION_CONFIG: regionFile }, ROOT),
    cycle: { intervalMs: 0 },
  });
  content = `http://127.0.0.1:${pipeline.port}`;
}, 300_000);

afterAll(async () => {
  await pipeline?.close().catch(() => undefined);
  if (command && command.exitCode === null && command.signalCode === null) {
    stopGroup("SIGTERM");
    if (!(await ended(15_000))) {
      stopGroup("SIGKILL");
      await ended(5_000);
    }
  }
  if (tmp !== "") rmSync(tmp, { recursive: true, force: true });
}, 60_000);

// ---------------------------------------------------------------------------------------------
// Tests, in order: they share the state above.
// ---------------------------------------------------------------------------------------------

describe("the platform, from research batch to published page", () => {
  it("serves the site and the content server on the configured ports", async () => {
    const home = await page("/");
    expect(home.status).toBe(200);
    const region = JSON.parse(readFileSync(join(ROOT, "apps/site/config/region.json"), "utf8")) as { name: string };
    expect(home.text).toContain(region.name);

    const status = await fetch(`http://127.0.0.1:${contentPortNumber}/api/status`);
    expect(status.status).toBe(200);
    expect(((await status.json()) as { total: number }).total).toBe(0);
  });

  it("ingests the fixture batches and refuses every invalid item", async () => {
    expect((await post("/api/briefs", demoBrief())).status).toBe(200);
    entriesBeforeIngest = await entryIds();

    const validOutcomes: string[] = [];
    for (const { name, batch } of validBatches()) {
      const answer = await post("/api/batches", batch);
      validOutcomes.push(`${name}: ${answer.status}`);
      for (const result of (answer.json.results ?? []) as { status: string; externalId: string; itemId: string }[]) {
        validOutcomes.push(`${name}: ${result.externalId} ${result.status}`);
        itemIds.set(result.externalId, result.itemId);
      }
    }
    expect(validOutcomes).toEqual([
      "mixed: 200",
      "mixed: news-example-lantern-evening-2030 accepted",
      "mixed: news-example-ferry-timetable-2030 accepted",
      "optional-fields: 200",
      "optional-fields: news-example-reading-hour accepted",
      "optional-fields: news-example-organ-recital accepted",
      "optional-fields: news-example-craft-fair accepted",
      "optional-fields: news-example-ferry-timetable-2030 accepted",
      "optional-fields: news-example-library-hours accepted",
    ]);
    expect([...itemIds.keys()].sort()).toEqual([...VALID_IDS].sort());

    const invalidOutcomes: string[] = [];
    const expectedInvalidOutcomes: string[] = [];
    for (const fixture of invalidBatches()) {
      const batch = structuredClone(fixture.batch) as { items: Record<string, unknown>[] };
      const indexes = new Set<number>();
      let batchFault = false;
      for (const issue of fixture.issues) {
        const match = /^items\.(\d+)/.exec(issue.path);
        if (match) indexes.add(Number(match[1]));
        else batchFault = true;
      }
      if (batchFault) {
        indexes.add(0);
        indexes.add(1);
      }
      const titleFault = fixture.issues.some((issue) => /^items\.\d+\.title$/.test(issue.path));
      for (const index of indexes) {
        const item = batch.items[index];
        if (!item) throw new Error(`${fixture.name} has no item ${index}`);
        item.externalId = `e2e-invalid-${fixture.name}`;
        if (!titleFault) item.title = `E2E invalid ${fixture.name}`;
      }

      const answer = await post("/api/batches", batch);
      invalidOutcomes.push(`${fixture.name}: ${answer.status}`);
      expectedInvalidOutcomes.push(`${fixture.name}: ${batchFault ? 400 : 200}`);
      if (batchFault) continue;
      for (const result of (answer.json.results ?? []) as { index: number; status: string }[]) {
        invalidOutcomes.push(`${fixture.name}: item ${result.index} ${result.status}`);
      }
      for (const index of [0, 1]) {
        expectedInvalidOutcomes.push(`${fixture.name}: item ${index} ${indexes.has(index) ? "invalid" : "accepted"}`);
      }
    }
    expect(invalidOutcomes).toEqual(expectedInvalidOutcomes);

    const bareNews = validBatches()
      .flatMap((fixture) => fixture.batch.items)
      .find((item) => item.externalId === "news-example-library-hours");
    if (!bareNews) throw new Error("no bareNews fixture");
    const unreachable = {
      ...structuredClone(bareNews),
      externalId: "e2e-unreachable",
      title: "E2E unreachable source",
      sources: bareNews.sources.map((source) => ({ ...source, url: "https://unreachable.example/e2e" })),
    };
    const answer = await post("/api/batches", { schemaVersion: 1, briefId: demoBrief().briefId, items: [unreachable] });
    expect(answer.status).toBe(200);
    const [result] = answer.json.results as { status: string; itemId: string }[];
    expect(result?.status).toBe("accepted");
    if (result) itemIds.set("e2e-unreachable", result.itemId);

    const list = await get("/api/items?limit=500");
    expect(list.status).toBe(200);
    const stored = (list.json.items as { externalId: string }[]).map((item) => item.externalId);
    expect(stored.filter((id) => id.startsWith("e2e-invalid-"))).toEqual([]);
  });

  it("checks the items and creates drafts that the site does not show", async () => {
    const checks = await post("/api/checks");
    expect(checks.status).toBe(200);
    const checked = (checks.json.results as { externalId: string; stage: string }[])
      .map((r) => `${r.externalId} ${r.stage}`)
      .sort();
    expect(checked).toEqual(
      [...VALID_IDS.map((id) => `${id} checked`), "e2e-unreachable rejected"].sort(),
    );
    const rejected = await itemDoc("e2e-unreachable");
    expect(rejected.item.failures.map((f) => f.check)).toContain("sources_reachable");

    const drafts = await post("/api/drafts");
    expect(drafts.status).toBe(200);
    const staged: string[] = [];
    for (const id of VALID_IDS) {
      const doc = await itemDoc(id);
      const entryId = doc.publication?.entryId;
      staged.push(`${id} ${doc.item.stage} ${typeof entryId === "string" && entryId !== "" ? "linked" : "unlinked"}`);
    }
    expect(staged).toEqual(VALID_IDS.map((id) => `${id} staged linked`));

    const shown: string[] = [];
    for (const path of ["/events", "/news", "/"]) {
      const { text } = await page(path);
      for (const title of VALID_TITLES) if (text.includes(title)) shown.push(`${path}: ${title}`);
    }
    expect(shown).toEqual([]);
  });

  it("publishes events at once and news through its slots", async () => {
    const first = await post("/api/cycle");
    expect(first.status).toBe(200);
    const afterFirst: string[] = [];
    const slots = new Map<string, string>();
    for (const id of VALID_IDS) {
      const doc = await itemDoc(id);
      afterFirst.push(`${id} ${doc.item.stage}`);
      if (doc.publication?.slot) slots.set(id, doc.publication.slot);
    }
    expect(afterFirst).toEqual([
      ...EVENT_IDS.map((id) => `${id} published`),
      ...NEWS_IDS.map((id) => `${id} scheduled`),
    ]);
    expect(NEWS_IDS.filter((id) => !slots.has(id))).toEqual([]);
    const news = await page("/news");
    expect(NEWS_TITLES.filter((title) => news.text.includes(title))).toEqual([]);

    clock = new Date(AFTER_NEWS_SLOTS);
    const second = await post("/api/cycle");
    expect(second.status).toBe(200);
    const afterSecond: string[] = [];
    for (const id of NEWS_IDS) {
      const doc = await itemDoc(id);
      const scheduledAt = doc.history.findIndex((entry) => entry.stage === "scheduled");
      const publishedAt = doc.history.findIndex((entry) => entry.stage === "published");
      const order = scheduledAt >= 0 && publishedAt > scheduledAt ? "scheduled-then-published" : "out-of-order";
      const slot = slots.get(id) ?? "no slot";
      const named = doc.history[scheduledAt]?.reason.includes(slot) ? "names-slot" : "slot-not-named";
      afterSecond.push(`${id} ${doc.item.stage} ${order} ${named}`);
    }
    expect(afterSecond).toEqual(NEWS_IDS.map((id) => `${id} published scheduled-then-published names-slot`));
  });

  it("shows the published event and article on their pages and in the lists", async () => {
    const lantern = validBatches()
      .flatMap((fixture) => fixture.batch.items)
      .find((item) => item.externalId === "news-example-lantern-evening-2030");
    if (lantern?.kind !== "event") throw new Error("no lantern evening fixture");

    const eventSlug = await slugOf("news-example-lantern-evening-2030");
    const event = await page(`/events/${eventSlug}`);
    expect(event.status).toBe(200);
    expect(event.text).toContain("Lantern evening on the quay");
    expect(event.text).toContain("The old quay");
    const times = [...event.html.matchAll(/<time[^>]*datetime="([^"]+)"/g)].map((m) => Date.parse(m[1] ?? ""));
    expect(times).toContain(Date.parse("2030-05-10T17:00:00Z"));

    const events = await page("/events");
    expect(events.text).toContain("Lantern evening on the quay");
    expect(events.html).toContain(`href="/events/${eventSlug}"`);

    const newsSlug = await slugOf("news-example-ferry-timetable-2030");
    const article = await page(`/news/${newsSlug}`);
    expect(article.status).toBe(200);
    expect(article.text).toContain("Summer ferry timetable adds evening crossings");
    expect(article.text).toContain("The Quay Trust adds two evening crossings to the summer ferry timetable from June.");
    const news = await page("/news");
    expect(news.text).toContain("Summer ferry timetable adds evening crossings");
    expect(news.html).toContain(`href="/news/${newsSlug}"`);

    const home = await page("/");
    expect(VALID_TITLES.filter((title) => !home.text.includes(title))).toEqual([]);
  });

  it("never lets an invalid item reach the site", async () => {
    const list = await get("/api/items?limit=500");
    const stored = (list.json.items as { externalId: string }[]).map((item) => item.externalId);
    expect(stored.filter((id) => id.startsWith("e2e-invalid-"))).toEqual([]);

    const unreachable = await itemDoc("e2e-unreachable");
    expect(unreachable.item.stage).toBe("rejected");
    expect(unreachable.publication).toBeNull();
    expect((await post(`/api/items/${unreachable.item.id}/publish`)).status).toBe(409);

    const created = new Set<string>();
    for (const id of await entryIds()) if (!entriesBeforeIngest.has(id)) created.add(id);
    const linked = new Set<string>();
    for (const id of VALID_IDS) {
      const entryId = (await itemDoc(id)).publication?.entryId;
      if (entryId) linked.add(entryId);
    }
    expect(linked.size).toBe(6);
    expect([...created].sort()).toEqual([...linked].sort());

    const leaks: string[] = [];
    for (const path of ["/", "/events", "/news"]) {
      const { text } = await page(path);
      for (const marker of ["E2E invalid", "E2E unreachable source", LONG_TITLE]) {
        if (text.includes(marker)) leaks.push(`${path}: ${marker.slice(0, 30)}`);
      }
    }
    expect(leaks).toEqual([]);

    const eventRows = elements((await page("/events")).html, "event-row");
    const newsRows = elements((await page("/news")).html, "news-item");
    const counts = [
      ...EVENT_TITLES.map((title) => `${title}: ${eventRows.filter((row) => row.includes(title)).length}`),
      ...NEWS_TITLES.map((title) => `${title}: ${newsRows.filter((row) => row.includes(title)).length}`),
    ];
    expect(counts).toEqual(VALID_TITLES.map((title) => `${title}: 1`));
  });

  it("leaves the default site data folder and content database alone", () => {
    expect(untouched.map((path) => mtime(path))).toEqual(untouched.map((path) => before.get(path) ?? null));
  });

  it("stops both parts when the start command is stopped", async () => {
    const child = command;
    if (!child || !commandExit) throw new Error("the start command is not running");
    child.kill("SIGTERM");
    const outcome = await Promise.race([commandExit, pause(STOP_LIMIT_MS).then(() => undefined)]);
    if (outcome?.code !== 0) {
      console.error(`The start command's output:\n${redact(output)}`);
    }
    expect(outcome ?? "still running").toEqual({ code: 0, signal: null });

    expect(await refused(sitePortNumber)).toBe(true);
    expect(await refused(contentPortNumber)).toBe(true);

    expect(token).not.toBe("");
    expect(output.includes(token)).toBe(false);
  });
});
