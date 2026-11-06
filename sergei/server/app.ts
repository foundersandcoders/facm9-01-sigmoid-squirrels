/** HTTP API for the dashboard (and, later, the orchestrator). Pure: no filesystem or ports, so it's testable in-process. */
import { Hono } from "hono";
import { ArtifactInput, CreateTaskInput, FeedbackInput } from "../shared/api";
import { nextStatusFor, statusLabel } from "../shared/lifecycle";
import type { FactoryDb } from "./db";

export function createApp(db: FactoryDb) {
  const app = new Hono();

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  app.get("/api/tasks", async (c) => c.json(await db.listTasks()));

  app.post("/api/tasks", async (c) => {
    const parsed = CreateTaskInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
    return c.json(await db.createTask(parsed.data), 201);
  });

  app.get("/api/tasks/:id", async (c) => {
    const detail = await db.getTaskDetail(c.req.param("id"));
    return detail ? c.json(detail) : c.json({ error: "Task not found" }, 404);
  });

  /** Agents (via the orchestrator) register screenshots, traces and reports here. */
  app.post("/api/tasks/:id/artifacts", async (c) => {
    const task = await db.getTask(c.req.param("id"));
    if (!task) return c.json({ error: "Task not found" }, 404);
    const parsed = ArtifactInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
    return c.json(await db.addArtifact(task.id, parsed.data), 201);
  });

  app.post("/api/tasks/:id/feedback", async (c) => {
    const task = await db.getTask(c.req.param("id"));
    if (!task) return c.json({ error: "Task not found" }, 404);
    const parsed = FeedbackInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);

    const { decision, comment } = parsed.data;
    const artifactId = parsed.data.artifactId ?? null;
    if (artifactId && !(await db.artifactBelongsTo(artifactId, task.id))) {
      return c.json({ error: "Screenshot does not belong to this task" }, 400);
    }
    const next = nextStatusFor(task.status, decision);
    if (!next) {
      return c.json({ error: `Can't ${decision.replace("_", " ")} a task that is ${statusLabel(task.status)}` }, 409);
    }
    const feedback = await db.recordFeedback(task, { decision, comment, artifactId }, next);
    return c.json({ feedback, task: await db.getTask(task.id) }, 201);
  });

  app.get("/api/learnings", async (c) => c.json(await db.listLearnings()));

  return app;
}
