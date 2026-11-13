/** HTTP API for the dashboard (and, later, the orchestrator). Pure: no filesystem or ports, so it's testable in-process. */
import { Hono } from "hono";
import { ArtifactInput, CreateTaskInput, FeedbackInput, SetAutonomyInput, StartRunInput, type RunDetail } from "../shared/api";
import { ACTOR_HEADER, ActorSchema, isAgent, loosensAutonomy, type Actor } from "../shared/actor";
import type { RiskPolicy } from "../shared/risk";
import { nextStatusFor, statusLabel } from "../shared/lifecycle";
import type { FactoryDb } from "./db";
import { RunBusyError, type TestRunner } from "./runner";

export function createApp(db: FactoryDb, opts: { runner?: TestRunner; policy?: RiskPolicy } = {}) {
  const { runner, policy } = opts;
  const app = new Hono<{ Variables: { actor: Actor } }>();

  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "Internal error" }, 500);
  });

  /** Every request names its actor (default "human"); events record it, and some actions are refused to agents. */
  app.use("/api/*", async (c, next) => {
    const parsed = ActorSchema.safeParse(c.req.header(ACTOR_HEADER) ?? "human");
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid actor" }, 400);
    c.set("actor", parsed.data);
    await next();
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.get("/api/tasks", async (c) => c.json(await db.listTasks()));

  app.post("/api/tasks", async (c) => {
    const parsed = CreateTaskInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
    return c.json(await db.createTask(parsed.data, "backlog", c.get("actor")), 201);
  });

  app.get("/api/tasks/:id", async (c) => {
    const detail = await db.getTaskDetail(c.req.param("id"));
    return detail ? c.json(detail) : c.json({ error: "Task not found" }, 404);
  });

  app.put("/api/tasks/:id/autonomy", async (c) => {
    const parsed = SetAutonomyInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
    const current = await db.getTask(c.req.param("id"));
    if (!current) return c.json({ error: "Task not found" }, 404);
    const actor = c.get("actor");
    // Only a person may give the factory more room to act alone (AUTONOMOUS-OPERATION §4).
    if (isAgent(actor) && loosensAutonomy(current.autonomy, parsed.data.autonomy)) {
      return c.json({ error: `${actor} may not change autonomy from ${current.autonomy} to ${parsed.data.autonomy}; only a person can` }, 403);
    }
    return c.json(await db.setAutonomy(current.id, parsed.data.autonomy, actor));
  });

  /** What always needs a human, so the dashboard can explain the autonomy modes. */
  app.get("/api/policy", (c) => (policy ? c.json(policy) : c.json({ error: "No policy loaded" }, 404)));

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
    const feedback = await db.recordFeedback(task, { decision, comment, artifactId }, next, c.get("actor"));
    return c.json({ feedback, task: await db.getTask(task.id) }, 201);
  });

  /* ---------------------------- Browser test runs ---------------------------- */

  app.get("/api/runs", async (c) => c.json(await db.listRuns()));

  app.post("/api/runs", async (c) => {
    if (!runner) return c.json({ error: "Test runs are not enabled on this server" }, 503);
    const parsed = StartRunInput.safeParse((await c.req.json().catch(() => ({}))) ?? {});
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
    const taskId = parsed.data.taskId ?? null;
    if (taskId && !(await db.getTask(taskId))) return c.json({ error: "Task not found" }, 404);
    try {
      const { run } = await runner.start(taskId);
      return c.json(run, 202);
    } catch (err) {
      if (err instanceof RunBusyError) return c.json({ error: err.message, runningId: err.runningId }, 409);
      throw err;
    }
  });

  app.get("/api/runs/:id", async (c) => {
    const id = c.req.param("id");
    const run = await db.getRun(id);
    if (!run) return c.json({ error: "Run not found" }, 404);
    const detail: RunDetail = { run, results: await db.getRunResults(id), log: runner?.readLog(id) ?? "" };
    return c.json(detail);
  });

  app.get("/api/learnings", async (c) => c.json(await db.listLearnings()));

  return app;
}
