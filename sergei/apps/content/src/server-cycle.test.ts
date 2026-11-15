// @vitest-environment node
// The content server's cycle timer (C46), with the timer, publisher, clock and log injected. No
// real timer runs: the test holds the tick function and calls it. Items are staged beforehand in a
// database file through the app, with a fake URL checker, and the server then opens that file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { demoBrief, validBatches } from "../../../packages/research-contract/fixtures/index";
import { createApp } from "./app";
import { createFakePublisher, type FakeCall, type FakePublisher } from "./fake-publisher";
import { startServer } from "./server";
import { ContentStore } from "./store";

const START = "2030-05-02T09:00:00.000Z";
const ACTOR_HEADER = "x-content-actor";

type Running = Awaited<ReturnType<typeof startServer>>;

let running: Running | undefined;
const dirs: string[] = [];

afterEach(async () => {
  await running?.close();
  running = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function clockFrom(iso: string): () => Date {
  let ticks = 0;
  return () => new Date(Date.parse(iso) + ticks++);
}

/** A database file holding the mixed batch at staged, drafted into the given fake publisher. */
async function stagedFile(publisher: FakePublisher): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "content-server-"));
  dirs.push(dir);
  const dbPath = join(dir, "content.duckdb");
  const store = await ContentStore.open(dbPath);
  let ids = 0;
  const app = createApp(store, {
    now: clockFrom(START),
    newId: () => `item-${++ids}`,
    checkUrl: async () => ({ status: 200 }),
    publisher,
  });
  const json = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json", [ACTOR_HEADER]: "editor-1" },
    body: JSON.stringify(body),
  });
  const mixed = validBatches().find((candidate) => candidate.name === "mixed")?.batch;
  expect((await app.request("/api/briefs", json(demoBrief()))).status).toBe(200);
  expect((await app.request("/api/batches", json(mixed))).status).toBe(200);
  const post = { method: "POST", headers: { [ACTOR_HEADER]: "editor-1" } };
  expect((await app.request("/api/checks", post)).status).toBe(200);
  expect((await app.request("/api/drafts", post)).status).toBe(200);
  store.close();
  return dbPath;
}

interface Timer {
  every: (fn: () => Promise<void>, ms: number) => () => void;
  tick: () => Promise<void>;
  started: number[];
  stopped: () => number;
}

function fakeTimer(): Timer {
  let held: (() => Promise<void>) | undefined;
  const started: number[] = [];
  let stops = 0;
  return {
    every: (fn, ms) => {
      held = fn;
      started.push(ms);
      return () => {
        stops++;
      };
    },
    tick: () => {
      if (!held) throw new Error("no timer was started");
      return held();
    },
    started,
    stopped: () => stops,
  };
}

async function detail(server: Running, id: string) {
  const res = await fetch(`http://127.0.0.1:${server.port}/api/items/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as {
    item: { stage: string };
    history: { actor: string; stage: string }[];
  };
}

/** Lets pending promise callbacks and I/O run, without a timer. */
async function settle(rounds = 20): Promise<void> {
  for (let n = 0; n < rounds; n++) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("the cycle timer", () => {
  it("starts a cycle run on each tick, recorded under the actor scheduler", async () => {
    const publisher = createFakePublisher();
    const dbPath = await stagedFile(publisher);
    const timer = fakeTimer();
    const logged: string[] = [];
    running = await startServer({
      port: 0,
      dbPath,
      publisher,
      now: clockFrom(START),
      timeZone: "Europe/London",
      cycle: { intervalMs: 60_000, every: timer.every, log: (text: string) => logged.push(text) },
    });
    expect(timer.started).toEqual([60_000]);

    await timer.tick();
    const event = await detail(running, "item-1");
    expect(event.item.stage).toBe("published");
    const last = event.history[event.history.length - 1];
    expect(last?.stage).toBe("published");
    expect(last?.actor).toBe("scheduler");
    expect((await detail(running, "item-2")).item.stage).toBe("scheduled");
    expect(logged).toEqual([]);
  });

  it("skips a tick while the last run is still going", async () => {
    const publisher = createFakePublisher();
    const dbPath = await stagedFile(publisher);
    const timer = fakeTimer();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let blocked = false;
    publisher.beforeCall = async (call: FakeCall) => {
      if ((call.op as string) === "publish") {
        blocked = true;
        await gate;
      }
    };
    const isBlocked = (): boolean => blocked;
    running = await startServer({
      port: 0,
      dbPath,
      publisher,
      now: clockFrom(START),
      cycle: { intervalMs: 60_000, every: timer.every, log: () => {} },
    });

    const first = timer.tick();
    // Wait on a time bound, not a round count: one store query can take thousands of rounds.
    const deadline = Date.now() + 5_000;
    while (!isBlocked() && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
    }
    expect(isBlocked()).toBe(true);

    let secondDone = false;
    const second = timer.tick().then(() => {
      secondDone = true;
    });
    await settle();
    // A second request would wait behind the first run; a skipped tick is already done.
    expect(secondDone).toBe(true);

    release();
    await first;
    await second;
    const publishes = (publisher.calls as unknown as { op: string }[]).filter((c) => c.op === "publish");
    expect(publishes).toHaveLength(1);
  });

  it("logs a failing run and runs again on the next tick", async () => {
    const publisher = createFakePublisher();
    const dbPath = await stagedFile(publisher);
    const timer = fakeTimer();
    const logged: string[] = [];
    let broken = true;
    const clock = clockFrom(START);
    running = await startServer({
      port: 0,
      dbPath,
      publisher,
      now: () => {
        if (broken) throw new Error("the clock is broken");
        return clock();
      },
      cycle: { intervalMs: 60_000, every: timer.every, log: (text: string) => logged.push(text) },
    });

    await timer.tick();
    expect(logged.length).toBeGreaterThan(0);
    expect((await detail(running, "item-1")).item.stage).toBe("staged");

    broken = false;
    await timer.tick();
    expect((await detail(running, "item-1")).item.stage).toBe("published");
  });

  it("starts no timer without a publisher", async () => {
    const timer = fakeTimer();
    running = await startServer({
      port: 0,
      dbPath: ":memory:",
      cycle: { intervalMs: 60_000, every: timer.every, log: () => {} },
    });
    expect(timer.started).toEqual([]);
  });

  it("starts no timer with an interval of 0", async () => {
    const timer = fakeTimer();
    running = await startServer({
      port: 0,
      dbPath: ":memory:",
      publisher: createFakePublisher(),
      cycle: { intervalMs: 0, every: timer.every, log: () => {} },
    });
    expect(timer.started).toEqual([]);
  });

  it("stops the timer on close", async () => {
    const timer = fakeTimer();
    const server = await startServer({
      port: 0,
      dbPath: ":memory:",
      publisher: createFakePublisher(),
      cycle: { intervalMs: 60_000, every: timer.every, log: () => {} },
    });
    expect(timer.stopped()).toBe(0);
    await server.close();
    expect(timer.stopped()).toBe(1);
  });
});
