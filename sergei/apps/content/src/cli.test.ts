// @vitest-environment node
// The content CLI, driven through runCli with its network routed to the in-process app.
import { afterEach, describe, expect, it } from "vitest";
import { parseIngestResponse, parseResearchItem } from "../../../packages/research-contract/src/index";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp } from "./app";
import type { UrlAnswer } from "./checks";
import { runCli, type ContentIo } from "./cli";
import { createFakePublisher, type FakeCall, type FakePublisher } from "./fake-publisher";
import type { Publisher } from "./publisher";
import { ContentStore } from "./store";
import type { UrlChecker } from "./url-checker";

type Obj = Record<string, unknown>;
type App = ReturnType<typeof createApp>;

const SEVEN_STAGES = ["received", "checked", "staged", "scheduled", "published", "rejected", "withdrawn"];

function fixture(name: "mixed" | "optional-fields") {
  const found = validBatches().find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no ${name} fixture`);
  return found.batch;
}

const BRIEF_ID = fixture("mixed").briefId;

function mixedItem(kind: "event" | "news", changes: Obj = {}): Obj {
  const item = fixture("mixed").items.find((candidate) => candidate.kind === kind);
  if (!item) throw new Error(`no ${kind} item`);
  return { ...structuredClone(item), ...changes } as Obj;
}

function batchOf(...items: unknown[]) {
  return { schemaVersion: 1, briefId: BRIEF_ID, items };
}

const stores: ContentStore[] = [];

async function openTestApp(
  deps: { now?: () => Date; checkUrl?: UrlChecker; publisher?: Publisher } = {},
): Promise<App> {
  const store = await ContentStore.open(":memory:");
  stores.push(store);
  let ticks = 0;
  let ids = 0;
  return createApp(store, {
    now: () => new Date(Date.parse("2030-06-01T00:00:00.000Z") + 1000 * ticks++),
    newId: () => `item-${++ids}`,
    ...deps,
  });
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

interface Harness {
  io: ContentIo;
  app: App;
  calls: { url: string; headers: Headers; method: string }[];
  out: string[];
  err: string[];
  run: (...argv: string[]) => Promise<number>;
  text: () => string;
}

async function harness(
  options: {
    files?: Record<string, string>;
    env?: Record<string, string | undefined>;
    fetch?: ContentIo["fetch"];
    now?: () => Date;
    checkUrl?: UrlChecker;
    publisher?: Publisher;
  } = {},
): Promise<Harness> {
  const app = await openTestApp({
    ...(options.now ? { now: options.now } : {}),
    ...(options.checkUrl ? { checkUrl: options.checkUrl } : {}),
    ...(options.publisher ? { publisher: options.publisher } : {}),
  });
  const calls: Harness["calls"] = [];
  const out: string[] = [];
  const err: string[] = [];
  const files = options.files ?? {};
  const io: ContentIo = {
    fetch: async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: new Headers(init?.headers), method: init?.method ?? "GET" });
      if (options.fetch) return options.fetch(url, init);
      const parsed = new URL(url);
      return app.request(parsed.pathname + parsed.search, init);
    },
    readFile: async (path: string) => {
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
      return content;
    },
    env: options.env ?? {},
    out: (text: string) => {
      out.push(text);
    },
    err: (text: string) => {
      err.push(text);
    },
  };
  return {
    io,
    app,
    calls,
    out,
    err,
    run: (...argv) => runCli(argv, io),
    text: () => out.join("\n"),
  };
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line.trim() !== "");
}

describe("content ingest (C23)", () => {
  it("prints one line per accepted item and a count line", async () => {
    const h = await harness({ files: { "batch.json": JSON.stringify(fixture("mixed")) } });
    expect(await h.run("ingest", "batch.json")).toBe(0);
    const printed = lines(h.text());
    for (const externalId of ["news-example-lantern-evening-2030", "news-example-ferry-timetable-2030"]) {
      const line = printed.find((candidate) => candidate.includes(externalId));
      expect(line).toBeDefined();
      expect(line).toContain("accepted");
    }
    expect(printed.some((line) => /2 items/.test(line))).toBe(true);
    expect(h.err).toEqual([]);
  });

  it("names the matching item for a duplicate and the issue for an invalid item", async () => {
    const bad = mixedItem("news", { sources: [] });
    const parsed = parseResearchItem(bad);
    if (parsed.ok) throw new Error("expected the item to be invalid");
    const issue = parsed.issues[0];
    if (!issue) throw new Error("expected an issue");
    const batch = batchOf(mixedItem("event"), mixedItem("event", { externalId: "other" }), bad);
    const h = await harness({ files: { "batch.json": JSON.stringify(batch) } });
    expect(await h.run("ingest", "batch.json")).toBe(2);
    const printed = lines(h.text());
    const duplicate = printed.find((line) => line.includes("duplicate"));
    expect(duplicate).toContain("other");
    expect(duplicate).toContain("item-1");
    const invalid = printed.find((line) => line.includes("invalid") && line.includes(issue.message));
    expect(invalid).toBeDefined();
    expect(invalid).toContain(issue.path);
  });

  it("prints the ingest response once with --json", async () => {
    const batch = fixture("mixed");
    const h = await harness({ files: { "batch.json": JSON.stringify(batch) } });
    expect(await h.run("ingest", "batch.json", "--json")).toBe(0);
    expect(h.out).toHaveLength(1);
    const printed = JSON.parse(h.out[0] as string);
    expect(parseIngestResponse(printed).ok).toBe(true);

    const fresh = await openTestApp();
    const direct = await fresh.request("/api/batches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(batch),
    });
    expect(printed).toEqual(await direct.json());
  });
});

describe("content ingest exit codes (C24)", () => {
  it("exits 0 when items are accepted or duplicates", async () => {
    const batch = batchOf(mixedItem("event"), mixedItem("event", { externalId: "other" }));
    const h = await harness({ files: { "batch.json": JSON.stringify(batch) } });
    expect(await h.run("ingest", "batch.json")).toBe(0);
  });

  it("exits 2 when any item is invalid and still prints the result", async () => {
    const batch = batchOf(mixedItem("event"), mixedItem("news", { sources: [] }));
    const h = await harness({ files: { "batch.json": JSON.stringify(batch) } });
    expect(await h.run("ingest", "batch.json", "--json")).toBe(2);
    expect(h.out).toHaveLength(1);
    const printed = JSON.parse(h.out[0] as string);
    expect(printed.results.map((r: { status: string }) => r.status)).toEqual(["accepted", "invalid"]);
  });

  it("exits 2 without a request when no file is named", async () => {
    const h = await harness();
    expect(await h.run("ingest")).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it("exits 2 without a request when the file cannot be read", async () => {
    const h = await harness();
    expect(await h.run("ingest", "missing.json")).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it("exits 2 without a request when the file is not JSON", async () => {
    const h = await harness({ files: { "batch.json": "not json" } });
    expect(await h.run("ingest", "batch.json")).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it("exits 2 and names the fault for a batch the server refuses", async () => {
    const h = await harness({ files: { "batch.json": JSON.stringify({ ...fixture("mixed"), schemaVersion: 2 }) } });
    expect(await h.run("ingest", "batch.json")).toBe(2);
    expect(h.err.join("\n")).toContain("schemaVersion");
    expect(h.out).toEqual([]);
  });
});

describe("content status (C25)", () => {
  it("prints a line per stage and the total", async () => {
    const h = await harness({ files: { "batch.json": JSON.stringify(fixture("mixed")) } });
    await h.run("ingest", "batch.json");
    h.out.length = 0;
    expect(await h.run("status")).toBe(0);
    const text = h.text();
    expect(text).toMatch(/^received\s+2\s*$/m);
    for (const stage of SEVEN_STAGES.slice(1)) expect(text).toMatch(new RegExp(`^${stage}\\s+0\\s*$`, "m"));
    expect(text).toMatch(/^total\s+2\s*$/m);
  });

  it("prints the status document with --json", async () => {
    const h = await harness({ files: { "batch.json": JSON.stringify(fixture("mixed")) } });
    await h.run("ingest", "batch.json");
    h.out.length = 0;
    expect(await h.run("status", "--json")).toBe(0);
    expect(h.out).toHaveLength(1);
    const direct = await (await h.app.request("/api/status")).json();
    expect(JSON.parse(h.out[0] as string)).toEqual(direct);
  });
});

describe("errors and usage (C26)", () => {
  const unreachable: ContentIo["fetch"] = async () => {
    throw new TypeError("fetch failed");
  };

  it("prints one JSON error and nothing on err when the server cannot be reached with --json", async () => {
    const h = await harness({ fetch: unreachable });
    expect(await h.run("status", "--json")).toBe(1);
    expect(h.out).toHaveLength(1);
    const printed = JSON.parse(h.out[0] as string);
    expect(Object.keys(printed)).toEqual(["error"]);
    expect(typeof printed.error).toBe("string");
    expect(h.err).toEqual([]);
  });

  it("prints one message on err and nothing on out when the server cannot be reached", async () => {
    const h = await harness({ fetch: unreachable });
    expect(await h.run("status")).toBe(1);
    expect(h.err).toHaveLength(1);
    expect(h.out).toEqual([]);
  });

  it("exits 2 for an unknown command", async () => {
    const h = await harness();
    expect(await h.run("nope")).toBe(2);
  });

  it("exits 2 for an unknown flag", async () => {
    const h = await harness();
    expect(await h.run("status", "--bogus")).toBe(2);
  });

  it("prints usage and exits 0 for --help", async () => {
    const h = await harness();
    expect(await h.run("--help")).toBe(0);
    expect([...h.out, ...h.err].join("\n")).toContain("ingest");
  });

  it("exits 2 with no command", async () => {
    const h = await harness();
    expect(await h.run()).toBe(2);
  });

  it.each([
    [404, 3],
    [409, 4],
    [403, 5],
  ])("maps a %i answer to exit %i", async (status, code) => {
    const h = await harness({
      fetch: async () =>
        new Response(JSON.stringify({ error: "Refused for the test" }), {
          status,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(await h.run("status")).toBe(code);
    expect(h.err.join("\n")).toContain("Refused for the test");
  });
});

describe("address and actor (C27)", () => {
  it("uses --url over CONTENT_URL", async () => {
    const h = await harness({ env: { CONTENT_URL: "http://env.test" } });
    await h.run("status", "--url", "http://a.test");
    expect(h.calls[0]?.url.startsWith("http://a.test")).toBe(true);
  });

  it("uses CONTENT_URL when there is no --url", async () => {
    const h = await harness({ env: { CONTENT_URL: "http://env.test" } });
    await h.run("status");
    expect(h.calls[0]?.url.startsWith("http://env.test")).toBe(true);
  });

  it("uses the local default address otherwise", async () => {
    const h = await harness();
    await h.run("status");
    expect(h.calls[0]?.url.startsWith("http://127.0.0.1:8788")).toBe(true);
  });

  it("sends --actor over CONTENT_ACTOR", async () => {
    const h = await harness({ env: { CONTENT_ACTOR: "env-actor" } });
    await h.run("status", "--actor", "scout");
    expect(h.calls[0]?.headers.get("x-content-actor")).toBe("scout");
  });

  it("sends CONTENT_ACTOR when there is no --actor", async () => {
    const h = await harness({ env: { CONTENT_ACTOR: "env-actor" } });
    await h.run("status");
    expect(h.calls[0]?.headers.get("x-content-actor")).toBe("env-actor");
  });

  it("sends human by default and the history records it", async () => {
    const h = await harness({ files: { "batch.json": JSON.stringify(fixture("mixed")) } });
    expect(await h.run("ingest", "batch.json")).toBe(0);
    expect(h.calls[0]?.headers.get("x-content-actor")).toBe("human");
    const detail = await (await h.app.request("/api/items/item-1")).json();
    expect(detail.history[0].actor).toBe("human");
  });
});

// ---- CP-04: check, brief and rejections in status ---------------------------------------------

const DEAD_URL = "https://dead.example/ferry";
const LIVE_NEWS_ID = "news-example-ferry-timetable-2030";
const DEAD_NEWS_ID = "news-dead-source";

function deadNews(): Obj {
  const live = mixedItem("news");
  const sources = structuredClone(live.sources) as Obj[];
  sources[0] = { ...sources[0], url: DEAD_URL };
  return mixedItem("news", { externalId: DEAD_NEWS_ID, title: "Ferry story with a dead link", sources });
}

function deadChecker(): UrlChecker {
  const answers: Record<string, UrlAnswer> = { [DEAD_URL]: { status: 404 } };
  return async (url: string) => answers[url] ?? { status: 200 };
}

async function checkHarness(): Promise<Harness> {
  return harness({
    files: { "batch.json": JSON.stringify(batchOf(mixedItem("news"), deadNews())) },
    checkUrl: deadChecker(),
  });
}

describe("content check (C26)", () => {
  it("prints one line per item, its failures and a count line, and exits 0", async () => {
    const h = await checkHarness();
    expect(await h.run("ingest", "batch.json")).toBe(0);
    h.out.length = 0;
    h.calls.length = 0;
    expect(await h.run("check", "--actor", "editor-1")).toBe(0);

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.method).toBe("POST");
    expect(new URL(h.calls[0]?.url as string).pathname).toBe("/api/checks");
    expect(h.calls[0]?.headers.get("x-content-actor")).toBe("editor-1");

    const printed = lines(h.text());
    const live = printed.findIndex((line) => line.includes(LIVE_NEWS_ID));
    expect(live).toBeGreaterThanOrEqual(0);
    expect(printed[live]).toContain("checked");
    const dead = printed.findIndex((line) => line.includes(DEAD_NEWS_ID));
    expect(dead).toBeGreaterThanOrEqual(0);
    expect(printed[dead]).toContain("rejected");
    expect(printed[dead + 1]).toContain("sources_reachable");
    expect(printed[dead + 1]).toContain(DEAD_URL);
    expect(printed.some((line) => /2 items: 1 checked, 1 rejected/.test(line))).toBe(true);
  });

  it("prints the run's document with --json", async () => {
    const h = await checkHarness();
    await h.run("ingest", "batch.json");
    h.out.length = 0;
    expect(await h.run("check", "--json")).toBe(0);
    expect(h.out).toHaveLength(1);
    const doc = JSON.parse(h.out[0] as string);
    expect(Object.keys(doc).sort()).toEqual(["checked", "rejected", "results"]);
    expect(doc).toMatchObject({ checked: 1, rejected: 1 });
    expect(doc.results).toHaveLength(2);
  });

  it("prints 0 items on an empty store", async () => {
    const h = await harness();
    expect(await h.run("check")).toBe(0);
    expect(h.text()).toMatch(/0 items/);
  });
});

describe("content status with rejections (C25)", () => {
  it("prints only the stage lines and the total when nothing is rejected", async () => {
    const h = await harness({ files: { "batch.json": JSON.stringify(fixture("mixed")) } });
    await h.run("ingest", "batch.json");
    h.out.length = 0;
    expect(await h.run("status")).toBe(0);
    const printed = lines(h.text());
    expect(printed).toHaveLength(8);
    SEVEN_STAGES.forEach((stage, i) => expect(printed[i]).toMatch(new RegExp(`^${stage}\\s+\\d+\\s*$`)));
    expect(printed[7]).toMatch(/^total\s+2\s*$/);
    expect(h.text()).not.toContain("Latest rejections");
  });

  it("lists the latest rejections with their failures under the counts", async () => {
    const h = await checkHarness();
    await h.run("ingest", "batch.json");
    await h.run("check");
    h.out.length = 0;
    expect(await h.run("status")).toBe(0);
    const printed = lines(h.text());
    expect(printed.slice(0, 8).every((line) => /^\w+\s+\d+\s*$/.test(line))).toBe(true);
    expect(h.text()).toMatch(/^rejected\s+1\s*$/m);
    const heading = printed.indexOf("Latest rejections");
    expect(heading).toBe(8);
    const itemLine = printed.findIndex((line, i) => i > heading && line.includes(DEAD_NEWS_ID));
    expect(itemLine).toBeGreaterThan(heading);
    expect(printed[itemLine]).toContain("Ferry story with a dead link");
    expect(printed[itemLine + 1]).toContain("sources_reachable");
  });

  it("prints the status document with rejections under --json", async () => {
    const h = await checkHarness();
    await h.run("ingest", "batch.json");
    await h.run("check");
    h.out.length = 0;
    expect(await h.run("status", "--json")).toBe(0);
    expect(h.out).toHaveLength(1);
    const printed = JSON.parse(h.out[0] as string);
    expect(printed).toEqual(await (await h.app.request("/api/status")).json());
    expect(printed.rejections).toHaveLength(1);
    expect(printed.rejections[0].externalId).toBe(DEAD_NEWS_ID);
  });
});

describe("content brief (C32)", () => {
  const briefId = demoBrief().briefId;

  it("registers a brief file", async () => {
    const h = await harness({ files: { "brief.json": JSON.stringify(demoBrief()) } });
    expect(await h.run("brief", "brief.json")).toBe(0);
    expect(h.text()).toContain(briefId);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.method).toBe("POST");
    expect(new URL(h.calls[0]?.url as string).pathname).toBe("/api/briefs");
  });

  it("prints the brief document with --json", async () => {
    const h = await harness({ files: { "brief.json": JSON.stringify(demoBrief()) } });
    expect(await h.run("brief", "brief.json", "--json")).toBe(0);
    expect(h.out).toHaveLength(1);
    expect(JSON.parse(h.out[0] as string)).toEqual({ briefId });
  });

  it("exits 2 without a request when no file is named", async () => {
    const h = await harness();
    expect(await h.run("brief")).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it("exits 2 without a request when the file cannot be read", async () => {
    const h = await harness();
    expect(await h.run("brief", "missing.json")).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it("exits 2 without a request when the file is not JSON", async () => {
    const h = await harness({ files: { "brief.json": "not json" } });
    expect(await h.run("brief", "brief.json")).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it("exits 2 and names the fault for a brief the server refuses", async () => {
    const h = await harness({ files: { "brief.json": JSON.stringify({ ...demoBrief(), maxItems: 0 }) } });
    expect(await h.run("brief", "brief.json")).toBe(2);
    expect(h.err.join("\n")).toContain("maxItems");
  });
});

describe("usage lists the new commands", () => {
  it("names check and brief <file> in --help", async () => {
    const h = await harness();
    expect(await h.run("--help")).toBe(0);
    const text = [...h.out, ...h.err].join("\n");
    expect(text).toMatch(/\bcheck\b/);
    expect(text).toContain("brief <file>");
  });
});

// ---- CP-05: draft ------------------------------------------------------------------------------

const EVENT_ID = "news-example-lantern-evening-2030";

function mayClock(): () => Date {
  let ticks = 0;
  return () => new Date(Date.parse("2030-05-02T09:00:00.000Z") + 1000 * ticks++);
}

/** A harness with the fake publisher whose two mixed items are at checked; null means no publisher. */
async function draftHarness(publisher: FakePublisher | null = createFakePublisher()): Promise<Harness> {
  const h = await harness({
    files: {
      "brief.json": JSON.stringify(demoBrief()),
      "batch.json": JSON.stringify(fixture("mixed")),
      "resend.json": JSON.stringify(batchOf(mixedItem("event", { summary: "Changed by the scout." }))),
    },
    now: mayClock(),
    checkUrl: async () => ({ status: 200 }),
    ...(publisher ? { publisher } : {}),
  });
  expect(await h.run("brief", "brief.json")).toBe(0);
  expect(await h.run("ingest", "batch.json")).toBe(0);
  expect(await h.run("check")).toBe(0);
  expect(h.text()).toMatch(/2 items: 2 checked, 0 rejected/);
  h.out.length = 0;
  h.err.length = 0;
  h.calls.length = 0;
  return h;
}

describe("content draft (C28)", () => {
  it("posts a draft run with the actor and prints a line per item and a count line", async () => {
    const publisher = createFakePublisher();
    const h = await draftHarness(publisher);
    expect(await h.run("draft", "--actor", "editor-1")).toBe(0);

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.method).toBe("POST");
    expect(new URL(h.calls[0]?.url as string).pathname).toBe("/api/drafts");
    expect(h.calls[0]?.headers.get("x-content-actor")).toBe("editor-1");

    const printed = lines(h.text());
    for (const [externalId, collection] of [
      [EVENT_ID, "events"],
      [LIVE_NEWS_ID, "news"],
    ] as const) {
      const entryId = publisher.entries(collection)[0]?.entryId as string;
      expect(entryId).toBeDefined();
      const line = printed.find((candidate) => candidate.includes(externalId));
      expect(line).toBeDefined();
      expect(line).toContain("created");
      expect(line).toContain(collection);
      expect(line).toContain(entryId);
    }
    expect(printed.some((line) => /2 items: 2 created, 0 updated, 0 conflict, 0 failed/.test(line))).toBe(true);
  });

  it("prints the run's document with --json", async () => {
    const h = await draftHarness();
    expect(await h.run("draft", "--json")).toBe(0);
    expect(h.out).toHaveLength(1);
    const doc = JSON.parse(h.out[0] as string);
    expect(Object.keys(doc).sort()).toEqual(["conflicts", "created", "failed", "results", "skipped", "updated"]);
    expect(doc).toMatchObject({ created: 2, updated: 0, conflicts: 0, failed: 0 });
    expect(doc.results).toHaveLength(2);
  });
});

describe("content draft exit codes (C29)", () => {
  it("exits 0 for a run whose only result is a conflict", async () => {
    const publisher = createFakePublisher();
    const h = await draftHarness(publisher);
    expect(await h.run("draft")).toBe(0);
    const entry = publisher.entries("events")[0];
    if (!entry) throw new Error("no entry");
    publisher.editAsEditor(entry.entryId, { ...entry.data, title: "Editor's title" });
    expect(await h.run("ingest", "resend.json")).toBe(0);
    expect(await h.run("check")).toBe(0);
    h.out.length = 0;

    expect(await h.run("draft")).toBe(0);
    const printed = lines(h.text());
    const line = printed.find((candidate) => candidate.includes(EVENT_ID));
    expect(line).toContain("conflict");
    expect(line).toContain(entry.entryId);
    expect(printed.some((candidate) => /1 items?: 0 created, 0 updated, 1 conflict, 0 failed/.test(candidate))).toBe(
      true,
    );
  });

  it("exits 1 when an item fails and still prints the lines", async () => {
    const publisher = createFakePublisher();
    publisher.beforeCall = (call: FakeCall) => {
      if (call.op === "createDraft" && call.input.collection === "events") {
        throw new Error("EmDash answered 401 to POST /_emdash/api/content/events");
      }
    };
    const h = await draftHarness(publisher);
    expect(await h.run("draft")).toBe(1);
    const printed = lines(h.text());
    const failed = printed.find((candidate) => candidate.includes(EVENT_ID));
    expect(failed).toContain("failed");
    expect(failed).toContain("EmDash answered 401 to POST /_emdash/api/content/events");
    expect(printed.find((candidate) => candidate.includes(LIVE_NEWS_ID))).toContain("created");
    expect(printed.some((candidate) => /2 items: 1 created, 0 updated, 0 conflict, 1 failed/.test(candidate))).toBe(
      true,
    );
  });

  it("exits 1 and still prints the document with --json when an item fails", async () => {
    const publisher = createFakePublisher();
    publisher.beforeCall = () => {
      throw new Error("fetch failed");
    };
    const h = await draftHarness(publisher);
    expect(await h.run("draft", "--json")).toBe(1);
    expect(h.out).toHaveLength(1);
    expect(JSON.parse(h.out[0] as string)).toMatchObject({ created: 0, failed: 2 });
  });

  it("exits 1 with the error text when the app has no publisher", async () => {
    const h = await draftHarness(null);
    expect(await h.run("draft")).toBe(1);
    expect(h.err.join("\n")).toContain("EMDASH_TOKEN");
  });
});

describe("usage lists draft (C30)", () => {
  it("names content draft in --help", async () => {
    const h = await harness();
    expect(await h.run("--help")).toBe(0);
    expect([...h.out, ...h.err].join("\n")).toContain("content draft");
  });
});
