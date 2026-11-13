// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Feedback, Learning, Task, TaskDetail, TaskSummary } from "../shared/api";
import { createApp } from "./app";
import { FactoryDb } from "./db";

let db: FactoryDb;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  db = await FactoryDb.open(":memory:");
  app = createApp(db);
});
afterEach(() => db.close());

const post = (path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function escalatedTask(from: "design" | "browser_check" = "browser_check"): Promise<Task> {
  const task = await db.createTask({ title: "Ship it", description: "" }, "escalated");
  await db.updateTask(task.id, { attempts: 3, context: { escalation: "The browser check failed 3 times", escalatedFrom: from, deciderUsed: ["implementing"] } });
  return (await db.getTask(task.id))!;
}

describe("tasks", () => {
  it("creates a task in backlog and lists it", async () => {
    const res = await post("/api/tasks", { title: "  Build login  " });
    expect(res.status).toBe(201);
    const task = (await res.json()) as Task;
    expect(task).toMatchObject({ title: "Build login", status: "backlog", description: "", screenshotCount: 0 });

    const list = (await (await app.request("/api/tasks")).json()) as TaskSummary[];
    expect(list.map((t) => t.id)).toEqual([task.id]);
  });

  it("rejects a blank title", async () => {
    const res = await post("/api/tasks", { title: "   " });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Title is required" });
  });

  it("rejects a non-JSON body", async () => {
    const res = await app.request("/api/tasks", { method: "POST", body: "nope" });
    expect(res.status).toBe(400);
  });

  it("404s for an unknown task", async () => {
    expect((await app.request("/api/tasks/nope")).status).toBe(404);
  });

  it("returns detail with artifacts, history and screenshot count", async () => {
    const task = await escalatedTask();
    const add = await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path: "screenshots/a b.png", label: "AC-1 after" });
    expect(add.status).toBe(201);

    const detail = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    expect(detail.task.screenshotCount).toBe(1);
    expect(detail.artifacts[0]).toMatchObject({ label: "AC-1 after", url: "/artifacts/screenshots/a%20b.png" });
    expect(detail.events.map((e) => e.type)).toEqual(["task_created", "artifact_added"]);
  });

  it("refuses artifact paths that escape the artifact root", async () => {
    const task = await escalatedTask();
    for (const path of ["../secrets.png", "/etc/passwd", "screenshots/../../x.png"]) {
      expect((await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path })).status).toBe(400);
    }
  });
});

describe("feedback", () => {
  it("approve retries the stage that escalated, with a fresh retry budget and decider", async () => {
    const task = await escalatedTask();
    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "approve" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { task: Task; feedback: Feedback };
    expect(body.task).toMatchObject({ status: "browser_check", attempts: 0 });
    expect(body.task.context.deciderUsed).toEqual([]);
    expect(body.task.context.escalation).toBeUndefined();
    expect(body.feedback).toMatchObject({ decision: "approve", comment: "", artifactId: null });

    const detail = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    expect(detail.events.at(-1)).toMatchObject({ type: "status_changed", payload: { from: "escalated", to: "browser_check", by: "human" } });
  });

  it("request_changes sends it to implement when code exists, with the comment as feedback, and saves no learning", async () => {
    const task = await escalatedTask();
    await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path: "screenshots/x.png" });
    const artifactId = ((await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail).artifacts[0]!.id;

    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "request_changes", comment: "Button overlaps the title", artifactId });
    expect(res.status).toBe(201);
    const moved = ((await res.json()) as { task: Task }).task;
    expect(moved.status).toBe("implementing");
    expect(moved.context.feedback).toEqual(["A person asked for changes: Button overlaps the title"]);
    expect((await (await app.request("/api/learnings")).json()) as Learning[]).toEqual([]);
  });

  it("request_changes before code exists goes back to the stage that escalated", async () => {
    const task = await escalatedTask("design");
    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "request_changes", comment: "Use the existing card" });
    expect(((await res.json()) as { task: Task }).task.status).toBe("design");
  });

  it("requires a comment when requesting changes", async () => {
    const task = await escalatedTask();
    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "request_changes", comment: "  " });
    expect(res.status).toBe(400);
    expect(((await db.getTask(task.id)) as Task).status).toBe("escalated");
  });

  it("refuses to approve a task that isn't waiting on a human (409) and changes nothing", async () => {
    const task = await db.createTask({ title: "Busy", description: "" }, "implementing");
    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "approve" });
    expect(res.status).toBe(409);
    const detail = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    expect(detail.feedback).toEqual([]);
    expect(detail.task.status).toBe("implementing");
  });

  it("allows comments in any status without changing it", async () => {
    const task = await db.createTask({ title: "Busy", description: "" }, "implementing");
    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "comment", comment: "FYI: use the design tokens" });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { task: Task }).task.status).toBe("implementing");
  });

  it("rejects feedback pointing at another task's screenshot", async () => {
    const a = await escalatedTask();
    const b = await escalatedTask();
    const other = await db.addArtifact(b.id, { kind: "screenshot", path: "screenshots/b.png", label: "" });
    const res = await post(`/api/tasks/${a.id}/feedback`, { decision: "request_changes", comment: "x", artifactId: other.id });
    expect(res.status).toBe(400);
  });
});

describe("timestamps", () => {
  it("are second-precision ISO strings everywhere", async () => {
    const task = await escalatedTask();
    await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path: "screenshots/x.png" });
    await post(`/api/tasks/${task.id}/feedback`, { decision: "comment", comment: "hi" });
    const d = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
    for (const ts of [d.task.createdAt, d.task.updatedAt, d.artifacts[0]!.createdAt, d.feedback[0]!.createdAt, ...d.events.map((e) => e.ts)]) {
      expect(ts).toMatch(iso);
    }
  });
});

describe("models", () => {
  it("default to the deep level and can be chosen at creation", async () => {
    const a = (await (await post("/api/tasks", { title: "A" })).json()) as Task;
    const b = (await (await post("/api/tasks", { title: "B", modelLevel: "fast", phaseModels: { implementing: "claude-opus-5-5" } })).json()) as Task;
    expect([a.modelLevel, b.modelLevel]).toEqual(["deep", "fast"]);
    expect(b.phaseModels).toEqual({ implementing: "claude-opus-5-5" });
    expect((await post("/api/tasks", { title: "C", phaseModels: { implementing: "gpt-5" } })).status).toBe(400);
    expect((await post("/api/tasks", { title: "C", phaseModels: { cooking: "claude-opus-5-5" } })).status).toBe(400);
  });

  it("can be changed per task, overrides cleared, and the change is recorded with its actor", async () => {
    const task = await db.createTask({ title: "x", description: "", phaseModels: { reviewing: "claude-opus-5-5" } });
    const put = (body: unknown) =>
      app.request(`/api/tasks/${task.id}/models`, { method: "PUT", headers: { "content-type": "application/json", "x-factory-actor": "agent:conductor" }, body: JSON.stringify(body) });
    const changed = (await (await put({ modelLevel: "balanced", phaseModels: { design: "claude-fable-5-2" }, clear: ["reviewing"] })).json()) as Task;
    expect(changed).toMatchObject({ modelLevel: "balanced", phaseModels: { design: "claude-fable-5-2" } });
    expect((await put({ modelLevel: "yolo" })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    const detail = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    expect(detail.events.at(-1)).toMatchObject({ type: "models_changed", payload: { to: { modelLevel: "balanced" }, by: "agent:conductor" } });
  });

  it("404s for an unknown task", async () => {
    const res = await app.request("/api/tasks/nope/models", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ modelLevel: "fast" }) });
    expect(res.status).toBe(404);
  });
});

describe("tickets", () => {
  it("allow one task per ticket", async () => {
    const first = (await (await post("/api/tasks", { title: "#3", ticketKey: "#3" })).json()) as Task;
    const res = await post("/api/tasks", { title: "again", ticketKey: "#3" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ taskId: first.id });
  });
});

describe("orchestrator routes", () => {
  it("answer 503 when the server has no orchestrator", async () => {
    expect(await (await app.request("/api/orchestrator")).json()).toEqual({ available: false, running: false });
    const put = await app.request("/api/orchestrator", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ running: true }) });
    expect(put.status).toBe(503);
    const task = await db.createTask({ title: "x", description: "" });
    expect((await post(`/api/tasks/${task.id}/step`, {})).status).toBe(503);
  });
});

