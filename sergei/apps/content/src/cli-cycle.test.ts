// @vitest-environment node
// The content CLI's cycle commands (C40 to C44): cycle, calendar, publish and move, driven through
// runCli with its network routed to the in-process app (fake publisher, Europe/London, May 2030).
import { afterEach, describe, expect, it } from "vitest";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp, type AppDeps } from "./app";
import { runCli, type ContentIo } from "./cli";
import { createFakePublisher, type FakeCall, type FakePublisher } from "./fake-publisher";
import { DEFAULT_SLOT_CONFIG } from "./slot-calendar";
import { ContentStore } from "./store";

const START = "2030-05-02T09:00:00.000Z"; // 10:00 BST
const EVENT_ID = "news-example-lantern-evening-2030";
const NEWS_ID = "news-example-ferry-timetable-2030";

const stores: ContentStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function mixed() {
  const found = validBatches().find((candidate) => candidate.name === "mixed");
  if (!found) throw new Error("no mixed fixture");
  return found.batch;
}

interface Harness {
  publisher: FakePublisher;
  setClock: (iso: string) => void;
  calls: { url: string; method: string; headers: Headers }[];
  out: string[];
  err: string[];
  run: (...argv: string[]) => Promise<number>;
  lines: () => string[];
  reset: () => void;
}

async function harness(options: { publisher?: FakePublisher | null } = {}): Promise<Harness> {
  const store = await ContentStore.open(":memory:");
  stores.push(store);
  let base = Date.parse(START);
  let ticks = 0;
  let ids = 0;
  const publisher = options.publisher === undefined ? createFakePublisher() : options.publisher;
  const deps: AppDeps = {
    now: () => new Date(base + ticks++),
    newId: () => `item-${++ids}`,
    checkUrl: async () => ({ status: 200 }),
    slots: DEFAULT_SLOT_CONFIG,
    timeZone: "Europe/London",
  };
  if (publisher) deps.publisher = publisher;
  const app = createApp(store, deps);
  const calls: Harness["calls"] = [];
  const out: string[] = [];
  const err: string[] = [];
  const files: Record<string, string> = {
    "brief.json": JSON.stringify(demoBrief()),
    "batch.json": JSON.stringify(mixed()),
  };
  const io: ContentIo = {
    fetch: async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers) });
      const parsed = new URL(url);
      return app.request(parsed.pathname + parsed.search, init);
    },
    readFile: async (path: string) => {
      const content = files[path];
      if (content === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
      return content;
    },
    env: {},
    out: (text: string) => {
      out.push(text);
    },
    err: (text: string) => {
      err.push(text);
    },
  };
  return {
    publisher: publisher ?? createFakePublisher(),
    setClock: (iso: string) => {
      base = Date.parse(iso);
      ticks = 0;
    },
    calls,
    out,
    err,
    run: (...argv) => runCli(argv, io),
    lines: () =>
      out
        .join("\n")
        .split("\n")
        .filter((line) => line.trim() !== ""),
    reset: () => {
      out.length = 0;
      err.length = 0;
      calls.length = 0;
    },
  };
}

/** Brief, the mixed batch, a check run and a draft run through the CLI: event item-1 and news item-2 staged. */
async function staged(options: { publisher?: FakePublisher | null } = {}): Promise<Harness> {
  const h = await harness(options);
  expect(await h.run("brief", "brief.json")).toBe(0);
  expect(await h.run("ingest", "batch.json")).toBe(0);
  expect(await h.run("check")).toBe(0);
  const draftExit = options.publisher === null ? 0 : await h.run("draft");
  expect(draftExit).toBe(0);
  h.reset();
  return h;
}

function lineWith(h: Harness, text: string): string {
  const line = h.lines().find((candidate) => candidate.includes(text));
  if (!line) throw new Error(`no line with ${text} in:\n${h.out.join("\n")}`);
  return line;
}

describe("content cycle (C40)", () => {
  it("posts a cycle run with the actor and prints a line per result and a count line", async () => {
    const h = await staged();
    expect(await h.run("cycle", "--actor", "operator-7")).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.method).toBe("POST");
    expect(new URL(h.calls[0]?.url as string).pathname).toBe("/api/cycle");
    expect(h.calls[0]?.headers.get("x-content-actor")).toBe("operator-7");

    const news = lineWith(h, NEWS_ID);
    expect(news).toContain("assigned");
    expect(news).toContain("2030-05-02T11:00");
    expect(h.lines().some((line) => line.includes(EVENT_ID) && line.includes("published"))).toBe(true);
    expect(
      h.lines().some((line) => /\d+ actions: \d+ assigned, [1-9]\d* published, 0 archived, 0 withdrawn, 0 failed/.test(line)),
    ).toBe(true);
  });

  it("exits 1 when a result failed, printing its error", async () => {
    const publisher = createFakePublisher();
    publisher.beforeCall = (call: FakeCall) => {
      if ((call.op as string) === "publish") throw new Error("EmDash answered 500 to publish");
    };
    const h = await staged({ publisher });
    expect(await h.run("cycle")).toBe(1);
    const event = lineWith(h, EVENT_ID);
    expect(event).toContain("failed");
    expect(event).toContain("EmDash answered 500 to publish");
    expect(h.lines().some((line) => /1 failed/.test(line))).toBe(true);
  });

  it("exits 1 without a publisher", async () => {
    const h = await staged({ publisher: null });
    expect(await h.run("cycle")).toBe(1);
  });

  it("refuses an option the command does not take with exit 2", async () => {
    const h = await staged();
    expect(await h.run("cycle", "--from", "2030-05-02T00:00:00Z")).toBe(2);
    expect(h.calls).toEqual([]);
  });
});

describe("content calendar (C41)", () => {
  it("prints the slots under a local-day heading with their items, then the unscheduled items", async () => {
    const h = await staged();
    expect(await h.run("calendar", "--from", "2030-05-02T00:00:00Z", "--to", "2030-05-03T00:00:00Z")).toBe(0);
    const url = new URL(h.calls[0]?.url as string);
    expect(url.pathname).toBe("/api/calendar");
    expect(url.searchParams.get("from")).toBe("2030-05-02T00:00:00Z");
    expect(url.searchParams.get("to")).toBe("2030-05-03T00:00:00Z");

    const printed = h.lines();
    const heading = printed.findIndex((line) => line.includes("2030-05-02"));
    const eight = printed.findIndex((line) => /08:00\s+news\s+0\/1/.test(line));
    const noon = printed.findIndex((line) => /12:00\s+news\s+0\/1/.test(line));
    const five = printed.findIndex((line) => /17:00\s+news\s+0\/1/.test(line));
    const unscheduled = printed.findIndex((line) => line.trim() === "Unscheduled");
    expect(heading).toBeGreaterThanOrEqual(0);
    expect(heading).toBeLessThan(eight);
    expect(eight).toBeLessThan(noon);
    expect(noon).toBeLessThan(five);
    expect(five).toBeLessThan(unscheduled);
    const after = printed.slice(unscheduled + 1).join("\n");
    expect(after).toContain(NEWS_ID);
    expect(after).toContain(EVENT_ID);
  });

  it("lists a slot's items indented under it", async () => {
    const h = await staged();
    expect(await h.run("cycle")).toBe(0);
    h.reset();
    expect(await h.run("calendar", "--from", "2030-05-02T00:00:00Z", "--to", "2030-05-03T00:00:00Z")).toBe(0);
    const printed = h.lines();
    const noon = printed.findIndex((line) => /12:00\s+news\s+1\/1/.test(line));
    expect(noon).toBeGreaterThanOrEqual(0);
    const item = printed[noon + 1] ?? "";
    expect(item).toContain(NEWS_ID);
    expect(item).toMatch(/^\s+/);
  });

  it("exits 2 for a range the server refuses", async () => {
    const h = await staged();
    expect(await h.run("calendar", "--from", "2030-05-03T00:00:00Z", "--to", "2030-05-02T00:00:00Z")).toBe(2);
  });
});

describe("content publish (C42)", () => {
  it("publishes an item now and prints its entry", async () => {
    const h = await staged();
    expect(await h.run("publish", "item-2")).toBe(0);
    expect(h.calls[0]?.method).toBe("POST");
    expect(new URL(h.calls[0]?.url as string).pathname).toBe("/api/items/item-2/publish");
    const entryId = h.publisher.entries("news")[0]?.entryId as string;
    expect(lineWith(h, NEWS_ID)).toMatch(new RegExp(`${NEWS_ID}\\s+published\\s+news\\s+${entryId}`));
    expect(h.publisher.entry(entryId)?.status).toBe("published");
  });

  it("exits 3 for an unknown item", async () => {
    const h = await staged();
    expect(await h.run("publish", "item-99")).toBe(3);
  });

  it("exits 4 for an item at a stage that cannot be published", async () => {
    const h = await staged();
    expect(await h.run("publish", "item-2")).toBe(0);
    h.reset();
    expect(await h.run("publish", "item-2")).toBe(4);
  });

  it("exits 1 when EmDash fails (502)", async () => {
    const publisher = createFakePublisher();
    const h = await staged({ publisher });
    publisher.beforeCall = (call: FakeCall) => {
      if ((call.op as string) === "publish") throw new Error("EmDash answered 500 to publish");
    };
    expect(await h.run("publish", "item-2")).toBe(1);
  });

  it("exits 1 without a publisher (503)", async () => {
    const h = await staged({ publisher: null });
    expect(await h.run("publish", "item-2")).toBe(1);
  });
});

describe("content move (C43)", () => {
  it("moves an item to a slot and prints the local time", async () => {
    const h = await staged();
    expect(await h.run("move", "item-2", "2030-05-03T07:00:00Z")).toBe(0);
    expect(h.calls[0]?.method).toBe("POST");
    expect(new URL(h.calls[0]?.url as string).pathname).toBe("/api/items/item-2/slot");
    expect(lineWith(h, NEWS_ID)).toMatch(new RegExp(`${NEWS_ID}\\s+scheduled\\s+2030-05-03T08:00\\+01:00`));
  });

  it("exits 2 for a time that is not a slot", async () => {
    const h = await staged();
    expect(await h.run("move", "item-2", "2030-05-03T07:30:00Z")).toBe(2);
  });

  it("exits 3 for an unknown item", async () => {
    const h = await staged();
    expect(await h.run("move", "item-99", "2030-05-03T07:00:00Z")).toBe(3);
  });

  it("exits 4 for an item that is already published", async () => {
    const h = await staged();
    expect(await h.run("cycle")).toBe(0); // the event is published at once
    h.reset();
    expect(await h.run("move", "item-1", "2030-05-05T10:00:00Z")).toBe(4);
  });

  it("exits 1 without a publisher (503)", async () => {
    const h = await staged({ publisher: null });
    expect(await h.run("move", "item-2", "2030-05-03T07:00:00Z")).toBe(1);
  });
});

describe("usage lists the cycle commands (C44)", () => {
  it("names cycle, calendar, publish and move in --help", async () => {
    const h = await harness();
    expect(await h.run("--help")).toBe(0);
    const text = [...h.out, ...h.err].join("\n");
    for (const command of ["content cycle", "content calendar", "content publish", "content move"]) {
      expect(text).toContain(command);
    }
  });
});
