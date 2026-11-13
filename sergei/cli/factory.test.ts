// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app";
import { FactoryDb } from "../server/db";
import type { Task, TaskDetail, TaskSummary } from "../shared/api";
import { EXIT, runCli } from "./factory";

let db: FactoryDb;
let calls: Array<{ url: string; actor: string | null }>;

beforeEach(async () => {
  db = await FactoryDb.open(":memory:");
  calls = [];
});
afterEach(() => db.close());

async function cli(argv: string[], env: Record<string, string> = {}) {
  const app = createApp(db, { policy: { alwaysHuman: [{ pattern: "factory.policy.json", reason: "policy" }], maxChangedFiles: 20, maxChangedLines: 400 } });
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(argv, {
    fetch: async (url, init) => {
      calls.push({ url, actor: new Headers(init?.headers).get("x-factory-actor") });
      return app.request(url, init);
    },
    env,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const json = async <T>(argv: string[], env?: Record<string, string>) => {
  const r = await cli([...argv, "--json"], env);
  return { ...r, data: JSON.parse(r.out) as T };
};

describe("factory CLI", () => {
  it("adds a task and lists it, as JSON", async () => {
    const add = await json<Task>(["add", "--title", "Build login", "--autonomy", "autonomous"]);
    expect(add.code).toBe(EXIT.ok);
    expect(add.data).toMatchObject({ title: "Build login", status: "backlog", autonomy: "autonomous" });

    const list = await json<TaskSummary[]>(["list"]);
    expect(list.data.map((t) => t.id)).toEqual([add.data.id]);
  });

  it("prints a readable table without --json", async () => {
    await db.createTask({ title: "Readable", description: "" });
    const r = await cli(["list"]);
    expect(r.out).toMatch(/^ID\s+STATUS\s+AUTONOMY\s+UPDATED\s+TITLE/);
    expect(r.out).toContain("Readable");
  });

  it("filters to tasks waiting for a decision", async () => {
    await db.createTask({ title: "busy", description: "" }, "implementing");
    const waiting = await db.createTask({ title: "stuck", description: "" }, "escalated");
    const r = await json<TaskSummary[]>(["list", "--waiting"]);
    expect(r.data.map((t) => t.id)).toEqual([waiting.id]);
  });

  it("reports status counts", async () => {
    await db.createTask({ title: "a", description: "" });
    await db.createTask({ title: "b", description: "" }, "escalated");
    const r = await json<{ ok: boolean; tasks: number; waiting: number }>(["status"]);
    expect(r.data).toMatchObject({ ok: true, tasks: 2, waiting: 1, byStatus: { backlog: 1, escalated: 1 } });
  });

  it("approves an escalated task and records the agent as the actor", async () => {
    const task = await db.createTask({ title: "x", description: "" }, "escalated");
    const r = await json<{ task: Task }>(["approve", task.id, "--comment", "env was down, retry"], { FACTORY_ACTOR: "agent:conductor" });
    expect(r.code).toBe(EXIT.ok);
    expect(r.data.task.status).toBe("backlog");
    expect(calls.every((c) => c.actor === "agent:conductor")).toBe(true);

    const detail = await json<TaskDetail>(["show", task.id]);
    expect(detail.data.events.at(-1)).toMatchObject({ type: "status_changed", payload: { to: "backlog", by: "agent:conductor" } });
  });

  it("--actor overrides FACTORY_ACTOR", async () => {
    await cli(["list", "--actor", "agent:pm"], { FACTORY_ACTOR: "agent:conductor" });
    expect(calls[0]?.actor).toBe("agent:pm");
  });

  describe("exit codes", () => {
    it("2 for invalid input, before calling the API", async () => {
      expect((await cli(["add"])).code).toBe(EXIT.invalid);
      expect((await cli(["add", "--title", "x", "--autonomy", "yolo"])).code).toBe(EXIT.invalid);
      expect((await cli(["show"])).code).toBe(EXIT.invalid);
      expect((await cli(["frobnicate"])).code).toBe(EXIT.invalid);
      expect((await cli(["list", "--bogus"])).code).toBe(EXIT.invalid);
      expect((await cli(["list", "--actor", "root"])).code).toBe(EXIT.invalid);
      expect(calls).toEqual([]);
    });

    it("2 when the API rejects the input", async () => {
      const r = await json<{ error: string }>(["add", "--title", "x".repeat(201)]);
      expect(r.code).toBe(EXIT.invalid);
      expect(calls).toHaveLength(1);
      expect(r.data.error).toMatch(/200/);
    });

    it("3 for an unknown task", async () => {
      expect((await cli(["show", "nope"])).code).toBe(EXIT.notFound);
    });

    it("4 for a decision the current stage does not allow, and nothing changes", async () => {
      const task = await db.createTask({ title: "x", description: "" }, "implementing");
      const r = await json<{ error: string }>(["approve", task.id]);
      expect(r.code).toBe(EXIT.conflict);
      expect(r.data.error).toMatch(/Can't approve/);
      expect((await db.getTask(task.id))?.status).toBe("implementing");
    });

    it("5 when an agent tries to loosen autonomy; tightening is allowed", async () => {
      const task = await db.createTask({ title: "x", description: "", autonomy: "signoff" });
      const agent = { FACTORY_ACTOR: "agent:conductor" };
      const loosen = await json<{ error: string }>(["autonomy", task.id, "autonomous"], agent);
      expect(loosen.code).toBe(EXIT.refused);
      expect(loosen.data.error).toMatch(/only a person can/);
      expect((await cli(["autonomy", task.id, "supervised"], agent)).code).toBe(EXIT.ok);
      expect((await cli(["autonomy", task.id, "autonomous"])).code).toBe(EXIT.ok);
    });

    it("1 when the API is unreachable", async () => {
      const r = await runCli(["list", "--json"], {
        fetch: () => Promise.reject(new Error("ECONNREFUSED")),
        env: {},
        out: (t) => expect(JSON.parse(t).error).toMatch(/Could not reach the factory API at http:\/\/127.0.0.1:8787/),
        err: () => {},
      });
      expect(r).toBe(EXIT.failed);
    });
  });

  it("requires a comment to request changes", async () => {
    const task = await db.createTask({ title: "x", description: "" }, "escalated");
    expect((await cli(["changes", task.id])).code).toBe(EXIT.invalid);
    expect((await cli(["changes", task.id, "--comment", "split it"])).code).toBe(EXIT.ok);
  });

  it("prints help, and JSON help for agents", async () => {
    expect((await cli(["help"])).out).toContain("factory add --title");
    const r = await json<{ commands: Array<{ usage: string }> }>(["help"]);
    expect(r.data.commands.map((c) => c.usage.split(" ")[0])).toContain("approve");
    expect((await cli([])).code).toBe(EXIT.invalid);
  });
});
