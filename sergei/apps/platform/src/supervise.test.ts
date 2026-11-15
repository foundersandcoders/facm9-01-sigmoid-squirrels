// @vitest-environment node
// The start command's supervisor: two children through an injected start function, signals through
// an injected handler and the stop grace through an injected timer. No real process, no real timer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChildSpec } from "./platform-env";
import { supervise, type Child } from "./supervise";

interface FakeChild {
  spec: ChildSpec;
  kills: NodeJS.Signals[];
  end: (code: number) => void;
  child: Child;
}

function fakeChild(spec: ChildSpec): FakeChild {
  let resolveExit: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  const kills: NodeJS.Signals[] = [];
  return {
    spec,
    kills,
    end: (code) => resolveExit(code),
    child: {
      kill: (signal: NodeJS.Signals) => {
        kills.push(signal);
      },
      exited,
    },
  };
}

interface Harness {
  started: FakeChild[];
  byName: (name: "site" | "content") => FakeChild;
  signal: (signal: "SIGINT" | "SIGTERM") => void;
  /** Runs every grace callback that is due and not cancelled. */
  fireTimers: () => void;
  delays: number[];
  logged: string[];
  run: Promise<number>;
}

const SITE: ChildSpec = { name: "site", command: "pnpm", args: ["run", "site:dev"], env: { SITE_PORT: "5001" } };
const CONTENT: ChildSpec = {
  name: "content",
  command: "pnpm",
  args: ["run", "content:server"],
  env: { CONTENT_PORT: "5002", EMDASH_URL: "http://127.0.0.1:5001" },
};

function harness(specs: readonly ChildSpec[] = [SITE, CONTENT]): Harness {
  const started: FakeChild[] = [];
  let handler: ((signal: "SIGINT" | "SIGTERM") => void) | undefined;
  const timers: { fn: () => void; cancelled: boolean; fired: boolean }[] = [];
  const delays: number[] = [];
  const logged: string[] = [];
  const run = supervise(specs, {
    start: (spec: ChildSpec): Child => {
      const fake = fakeChild(spec);
      started.push(fake);
      return fake.child;
    },
    onSignal: (h: (signal: "SIGINT" | "SIGTERM") => void) => {
      handler = h;
    },
    after: (ms: number, fn: () => void) => {
      const timer = { fn, cancelled: false, fired: false };
      timers.push(timer);
      delays.push(ms);
      return () => {
        timer.cancelled = true;
      };
    },
    log: (text: string) => logged.push(text),
  });
  return {
    started,
    byName: (name) => {
      const found = started.find((fake) => fake.spec.name === name);
      if (!found) throw new Error(`${name} was not started`);
      return found;
    },
    signal: (signal) => {
      if (!handler) throw new Error("no signal handler was registered");
      handler(signal);
    },
    fireTimers: () => {
      for (const timer of timers) {
        if (timer.cancelled || timer.fired) continue;
        timer.fired = true;
        timer.fn();
      }
    },
    delays,
    logged,
    run,
  };
}

/** Lets pending promise callbacks run. */
async function settle(rounds = 10): Promise<void> {
  for (let n = 0; n < rounds; n++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Whether the promise has settled yet. */
async function isDone(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  await settle();
  return done;
}

const consoleText: string[] = [];

beforeEach(() => {
  consoleText.length = 0;
  for (const method of ["log", "error", "warn", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleText.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("supervise", () => {
  it("starts both children, site first", async () => {
    const h = harness();
    await settle();
    expect(h.started.map((fake) => fake.spec)).toEqual([SITE, CONTENT]);
    expect(await isDone(h.run)).toBe(false);
  });

  it.each(["SIGTERM", "SIGINT"] as const)("on %s, stops each child and answers 0 once both have ended", async (signal) => {
    const h = harness();
    await settle();
    h.signal(signal);
    await settle();
    expect(h.byName("site").kills).toContain("SIGTERM");
    expect(h.byName("content").kills).toContain("SIGTERM");

    h.byName("site").end(1);
    expect(await isDone(h.run)).toBe(false);
    h.byName("content").end(1);
    expect(await h.run).toBe(0);
  });

  it("stops the content server and answers the site's code when the site ends by itself", async () => {
    const h = harness();
    await settle();
    h.byName("site").end(3);
    await settle();
    expect(h.byName("content").kills).toContain("SIGTERM");
    expect(h.byName("site").kills).not.toContain("SIGKILL");
    h.byName("content").end(1);
    expect(await h.run).toBe(3);
  });

  it("stops the site and answers the content server's code when the content server ends by itself", async () => {
    const h = harness();
    await settle();
    h.byName("content").end(7);
    await settle();
    expect(h.byName("site").kills).toContain("SIGTERM");
    h.byName("site").end(1);
    expect(await h.run).toBe(7);
  });

  it("answers 1 when a child ends by itself with 0", async () => {
    const h = harness();
    await settle();
    h.byName("site").end(0);
    await settle();
    h.byName("content").end(0);
    expect(await h.run).toBe(1);
  });

  it("does not answer before the other child has ended", async () => {
    const h = harness();
    await settle();
    h.byName("site").end(3);
    expect(await isDone(h.run)).toBe(false);
    h.byName("content").end(1);
    expect(await h.run).toBe(3);
  });

  it("kills a child that is still running when the grace period ends, and not one that ended in time", async () => {
    const h = harness();
    await settle();
    h.signal("SIGTERM");
    await settle();
    expect(h.delays.length).toBeGreaterThan(0);
    for (const ms of h.delays) expect(ms).toBe(5000);

    h.byName("site").end(1);
    await settle();
    h.fireTimers();
    await settle();
    expect(h.byName("content").kills).toContain("SIGKILL");
    expect(h.byName("site").kills).not.toContain("SIGKILL");

    h.byName("content").end(1);
    expect(await h.run).toBe(0);
  });

  it("sends no SIGKILL when both children end in time", async () => {
    const h = harness();
    await settle();
    h.signal("SIGINT");
    await settle();
    h.byName("site").end(1);
    h.byName("content").end(1);
    await settle();
    h.fireTimers();
    expect(await h.run).toBe(0);
    expect(h.byName("site").kills).not.toContain("SIGKILL");
    expect(h.byName("content").kills).not.toContain("SIGKILL");
  });

  it("kills the other child after the grace period when one child ends by itself", async () => {
    const h = harness();
    await settle();
    h.byName("site").end(3);
    await settle();
    h.fireTimers();
    await settle();
    expect(h.byName("content").kills).toContain("SIGKILL");
    h.byName("content").end(1);
    expect(await h.run).toBe(3);
  });

  it("starts nothing more and does not throw on a second signal while stopping", async () => {
    const h = harness();
    await settle();
    h.signal("SIGTERM");
    await settle();
    expect(() => h.signal("SIGINT")).not.toThrow();
    expect(() => h.signal("SIGTERM")).not.toThrow();
    await settle();
    expect(h.started).toHaveLength(2);
    h.byName("site").end(1);
    h.byName("content").end(1);
    expect(await h.run).toBe(0);
    expect(h.started).toHaveLength(2);
  });

  it("logs one line per child end and never a value of the environment", async () => {
    const secretSite: ChildSpec = { ...SITE, env: { ...SITE.env, EMDASH_AUTH_SECRET: "auth-secret-value" } };
    const secretContent: ChildSpec = { ...CONTENT, env: { ...CONTENT.env, EMDASH_TOKEN: "secret-value" } };
    const h = harness([secretSite, secretContent]);
    await settle();
    h.byName("content").end(4);
    await settle();
    h.byName("site").end(1);
    expect(await h.run).toBe(4);

    expect(h.logged).toHaveLength(2);
    expect(h.logged.some((line) => line.includes("content") && line.includes("4"))).toBe(true);
    expect(h.logged.some((line) => line.includes("site"))).toBe(true);
    const everything = [...h.logged, ...consoleText].join("\n");
    expect(everything).not.toContain("secret-value");
    expect(everything).not.toContain("auth-secret-value");
  });
});
