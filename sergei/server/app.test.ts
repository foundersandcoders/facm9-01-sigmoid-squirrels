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

async function taskAwaitingMerge(): Promise<Task> {
  return db.createTask({ title: "Ship it", description: "" }, "awaiting_merge_approval");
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
    const task = await taskAwaitingMerge();
    const add = await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path: "screenshots/a b.png", label: "AC-1 after" });
    expect(add.status).toBe(201);

    const detail = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    expect(detail.task.screenshotCount).toBe(1);
    expect(detail.artifacts[0]).toMatchObject({ label: "AC-1 after", url: "/artifacts/screenshots/a%20b.png" });
    expect(detail.events.map((e) => e.type)).toEqual(["task_created", "artifact_added"]);
  });

  it("refuses artifact paths that escape the artifact root", async () => {
    const task = await taskAwaitingMerge();
    for (const path of ["../secrets.png", "/etc/passwd", "screenshots/../../x.png"]) {
      expect((await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path })).status).toBe(400);
    }
  });
});

describe("feedback", () => {
  it("approve moves a task awaiting merge into the merge queue", async () => {
    const task = await taskAwaitingMerge();
    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "approve" });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { task: Task; feedback: Feedback };
    expect(body.task.status).toBe("merge_queue");
    expect(body.feedback).toMatchObject({ decision: "approve", comment: "", artifactId: null });

    const detail = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    expect(detail.events.at(-1)).toMatchObject({ type: "status_changed", payload: { from: "awaiting_merge_approval", to: "merge_queue", by: "human" } });
  });

  it("request_changes sends it back to implementing and records a learning", async () => {
    const task = await taskAwaitingMerge();
    await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path: "screenshots/x.png" });
    const artifactId = ((await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail).artifacts[0]!.id;

    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "request_changes", comment: "Button overlaps the title", artifactId });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { task: Task }).task.status).toBe("implementing");

    const learnings = (await (await app.request("/api/learnings")).json()) as Learning[];
    expect(learnings).toHaveLength(1);
    expect(learnings[0]).toMatchObject({ source: "human_feedback", summary: "Button overlaps the title", sourceTaskId: task.id, status: "open" });
  });

  it("requires a comment when requesting changes", async () => {
    const task = await taskAwaitingMerge();
    const res = await post(`/api/tasks/${task.id}/feedback`, { decision: "request_changes", comment: "  " });
    expect(res.status).toBe(400);
    expect(((await db.getTask(task.id)) as Task).status).toBe("awaiting_merge_approval");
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
    const a = await taskAwaitingMerge();
    const b = await taskAwaitingMerge();
    const other = await db.addArtifact(b.id, { kind: "screenshot", path: "screenshots/b.png", label: "" });
    const res = await post(`/api/tasks/${a.id}/feedback`, { decision: "request_changes", comment: "x", artifactId: other.id });
    expect(res.status).toBe(400);
  });
});

describe("timestamps", () => {
  it("are second-precision ISO strings everywhere", async () => {
    const task = await taskAwaitingMerge();
    await post(`/api/tasks/${task.id}/artifacts`, { kind: "screenshot", path: "screenshots/x.png" });
    await post(`/api/tasks/${task.id}/feedback`, { decision: "comment", comment: "hi" });
    const d = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
    for (const ts of [d.task.createdAt, d.task.updatedAt, d.artifacts[0]!.createdAt, d.feedback[0]!.createdAt, ...d.events.map((e) => e.ts)]) {
      expect(ts).toMatch(iso);
    }
  });
});

describe("autonomy", () => {
  it("defaults to supervised and can be chosen at creation", async () => {
    const a = (await (await post("/api/tasks", { title: "A" })).json()) as Task;
    const b = (await (await post("/api/tasks", { title: "B", autonomy: "autonomous" })).json()) as Task;
    expect([a.autonomy, b.autonomy]).toEqual(["supervised", "autonomous"]);
  });

  it("can be changed per task, and the change is recorded", async () => {
    const task = await db.createTask({ title: "x", description: "" });
    const put = (body: unknown) => app.request(`/api/tasks/${task.id}/autonomy`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(((await (await put({ autonomy: "signoff" })).json()) as Task).autonomy).toBe("signoff");
    expect((await put({ autonomy: "yolo" })).status).toBe(400);
    const detail = (await (await app.request(`/api/tasks/${task.id}`)).json()) as TaskDetail;
    expect(detail.events.at(-1)).toMatchObject({ type: "autonomy_changed", payload: { from: "supervised", to: "signoff", by: "human" } });
  });

  it("404s for an unknown task", async () => {
    const res = await app.request("/api/tasks/nope/autonomy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ autonomy: "signoff" }) });
    expect(res.status).toBe(404);
  });

});
