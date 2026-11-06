/**
 * DuckDB storage. This process is the only writer (DuckDB allows one read-write process per file);
 * agents never touch the database. Schema follows SPEC §7, plus a `feedback` table.
 */
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import type { Artifact, ArtifactInput, Feedback, Learning, Task, TaskDetail, TaskEvent, TaskSummary } from "../shared/api";
import type { Decision, TaskStatus } from "../shared/lifecycle";

const SCHEMA = `
CREATE SEQUENCE IF NOT EXISTS event_seq;
CREATE TABLE IF NOT EXISTS tasks (
  id VARCHAR PRIMARY KEY,
  title VARCHAR NOT NULL,
  description VARCHAR NOT NULL DEFAULT '',
  status VARCHAR NOT NULL,
  acceptance_criteria JSON,
  file_plan JSON,
  locked_files JSON,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  updated_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS events (
  id BIGINT PRIMARY KEY DEFAULT nextval('event_seq'),
  task_id VARCHAR,
  ts TIMESTAMP NOT NULL DEFAULT now(),
  type VARCHAR NOT NULL,
  payload JSON
);
CREATE TABLE IF NOT EXISTS artifacts (
  id VARCHAR PRIMARY KEY,
  task_id VARCHAR NOT NULL,
  attempt_id VARCHAR,
  kind VARCHAR NOT NULL,
  path VARCHAR NOT NULL,
  label VARCHAR NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS feedback (
  id VARCHAR PRIMARY KEY,
  task_id VARCHAR NOT NULL,
  decision VARCHAR NOT NULL,
  comment VARCHAR NOT NULL DEFAULT '',
  artifact_id VARCHAR,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS learnings (
  id VARCHAR PRIMARY KEY,
  source_task_id VARCHAR,
  source VARCHAR NOT NULL,
  category VARCHAR,
  summary VARCHAR NOT NULL,
  evidence JSON,
  status VARCHAR NOT NULL DEFAULT 'open',
  promoted_to VARCHAR,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
`;

type Row = Record<string, unknown>;
type Param = string | number | boolean | null;

export class FactoryDb {
  private constructor(
    private readonly instance: DuckDBInstance,
    private readonly conn: DuckDBConnection,
  ) {}

  /** `path` is a DuckDB file, or ":memory:" for tests. */
  static async open(path: string): Promise<FactoryDb> {
    const instance = await DuckDBInstance.create(path);
    const conn = await instance.connect();
    await conn.run(SCHEMA);
    return new FactoryDb(instance, conn);
  }

  close(): void {
    this.conn.closeSync();
    this.instance.closeSync();
  }

  private async all(sql: string, params: Param[] = []): Promise<Row[]> {
    return (await this.conn.runAndReadAll(sql, params)).getRowObjectsJson() as Row[];
  }

  private async exec(sql: string, params: Param[] = []): Promise<void> {
    await this.conn.run(sql, params);
  }

  /** Run `fn` in a transaction; roll back if it throws. */
  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    await this.exec("BEGIN TRANSACTION");
    try {
      const out = await fn();
      await this.exec("COMMIT");
      return out;
    } catch (err) {
      await this.exec("ROLLBACK");
      throw err;
    }
  }

  private async event(taskId: string, type: string, payload: Record<string, unknown>): Promise<void> {
    await this.exec("INSERT INTO events (task_id, type, payload) VALUES ($1, $2, $3)", [taskId, type, JSON.stringify(payload)]);
  }

  async createTask(input: { title: string; description: string }, status: TaskStatus = "backlog"): Promise<Task> {
    const id = crypto.randomUUID();
    await this.tx(async () => {
      await this.exec("INSERT INTO tasks (id, title, description, status) VALUES ($1, $2, $3, $4)", [id, input.title, input.description, status]);
      await this.event(id, "task_created", { title: input.title, status });
    });
    const task = await this.getTask(id);
    if (!task) throw new Error(`task ${id} vanished after insert`);
    return task;
  }

  async listTasks(): Promise<TaskSummary[]> {
    const rows = await this.all(`
      SELECT t.id, t.title, t.status, strftime(t.updated_at, '%Y-%m-%dT%H:%M:%S') AS updated_at,
             (SELECT count(*) FROM artifacts a WHERE a.task_id = t.id AND a.kind = 'screenshot')::INTEGER AS screenshot_count
      FROM tasks t ORDER BY t.updated_at DESC, t.created_at DESC`);
    return rows.map(toSummary);
  }

  async getTask(id: string): Promise<Task | null> {
    const [row] = await this.all(
      `SELECT t.* REPLACE (strftime(t.created_at, '%Y-%m-%dT%H:%M:%S') AS created_at, strftime(t.updated_at, '%Y-%m-%dT%H:%M:%S') AS updated_at),
              (SELECT count(*) FROM artifacts a WHERE a.task_id = t.id AND a.kind = 'screenshot')::INTEGER AS screenshot_count
       FROM tasks t WHERE t.id = $1`,
      [id],
    );
    return row ? { ...toSummary(row), description: String(row.description), createdAt: String(row.created_at) } : null;
  }

  async getTaskDetail(id: string): Promise<TaskDetail | null> {
    const task = await this.getTask(id);
    if (!task) return null;
    const [artifacts, feedback, events] = await Promise.all([
      this.all("SELECT * REPLACE (strftime(created_at, '%Y-%m-%dT%H:%M:%S') AS created_at) FROM artifacts WHERE task_id = $1 ORDER BY created_at, label", [id]),
      this.all("SELECT * REPLACE (strftime(created_at, '%Y-%m-%dT%H:%M:%S') AS created_at) FROM feedback WHERE task_id = $1 ORDER BY created_at", [id]),
      this.all("SELECT id::INTEGER AS id, type, payload, strftime(ts, '%Y-%m-%dT%H:%M:%S') AS ts FROM events WHERE task_id = $1 ORDER BY id", [id]),
    ]);
    return {
      task,
      artifacts: artifacts.map(toArtifact),
      feedback: feedback.map(toFeedback),
      events: events.map((e): TaskEvent => ({ id: Number(e.id), type: String(e.type), payload: parseJson(e.payload), ts: String(e.ts) })),
    };
  }

  async addArtifact(taskId: string, input: Required<ArtifactInput>): Promise<Artifact> {
    const id = crypto.randomUUID();
    await this.tx(async () => {
      await this.exec("INSERT INTO artifacts (id, task_id, kind, path, label) VALUES ($1, $2, $3, $4, $5)", [id, taskId, input.kind, input.path, input.label]);
      await this.exec("UPDATE tasks SET updated_at = now() WHERE id = $1", [taskId]);
      await this.event(taskId, "artifact_added", { artifactId: id, kind: input.kind, path: input.path });
    });
    const [row] = await this.all("SELECT * REPLACE (strftime(created_at, '%Y-%m-%dT%H:%M:%S') AS created_at) FROM artifacts WHERE id = $1", [id]);
    return toArtifact(row!);
  }

  async artifactBelongsTo(artifactId: string, taskId: string): Promise<boolean> {
    return (await this.all("SELECT 1 FROM artifacts WHERE id = $1 AND task_id = $2", [artifactId, taskId])).length > 0;
  }

  /**
   * Record a human decision. Moves the task to `nextStatus` and, for "request_changes",
   * saves the comment as a learning (SPEC §9: human rejections feed the improvement loop).
   */
  async recordFeedback(
    task: Task,
    input: { decision: Decision; comment: string; artifactId: string | null },
    nextStatus: TaskStatus,
  ): Promise<Feedback> {
    const id = crypto.randomUUID();
    await this.tx(async () => {
      await this.exec("INSERT INTO feedback (id, task_id, decision, comment, artifact_id) VALUES ($1, $2, $3, $4, $5)", [
        id, task.id, input.decision, input.comment, input.artifactId,
      ]);
      await this.event(task.id, "human_feedback", { feedbackId: id, decision: input.decision, artifactId: input.artifactId });
      if (nextStatus !== task.status) {
        await this.exec("UPDATE tasks SET status = $1, updated_at = now() WHERE id = $2", [nextStatus, task.id]);
        await this.event(task.id, "status_changed", { from: task.status, to: nextStatus, by: "human" });
      } else {
        await this.exec("UPDATE tasks SET updated_at = now() WHERE id = $1", [task.id]);
      }
      if (input.decision === "request_changes") {
        await this.exec("INSERT INTO learnings (id, source_task_id, source, summary, evidence) VALUES ($1, $2, 'human_feedback', $3, $4)", [
          crypto.randomUUID(), task.id, input.comment, JSON.stringify({ feedbackId: id, artifactId: input.artifactId, status: task.status }),
        ]);
      }
    });
    const [row] = await this.all("SELECT * REPLACE (strftime(created_at, '%Y-%m-%dT%H:%M:%S') AS created_at) FROM feedback WHERE id = $1", [id]);
    return toFeedback(row!);
  }

  async listLearnings(): Promise<Learning[]> {
    const rows = await this.all("SELECT * REPLACE (strftime(created_at, '%Y-%m-%dT%H:%M:%S') AS created_at) FROM learnings ORDER BY created_at DESC");
    return rows.map((r) => ({
      id: String(r.id),
      sourceTaskId: String(r.source_task_id),
      source: String(r.source),
      summary: String(r.summary),
      status: String(r.status),
      createdAt: String(r.created_at),
    }));
  }
}

function toSummary(r: Row): TaskSummary {
  return {
    id: String(r.id),
    title: String(r.title),
    status: r.status as TaskStatus,
    screenshotCount: Number(r.screenshot_count ?? 0),
    updatedAt: String(r.updated_at),
  };
}

function toArtifact(r: Row): Artifact {
  const path = String(r.path);
  return {
    id: String(r.id),
    taskId: String(r.task_id),
    kind: r.kind as Artifact["kind"],
    path,
    url: `/artifacts/${path.split("/").map(encodeURIComponent).join("/")}`,
    label: String(r.label ?? ""),
    createdAt: String(r.created_at),
  };
}

function toFeedback(r: Row): Feedback {
  return {
    id: String(r.id),
    taskId: String(r.task_id),
    decision: r.decision as Decision,
    comment: String(r.comment ?? ""),
    artifactId: r.artifact_id == null ? null : String(r.artifact_id),
    createdAt: String(r.created_at),
  };
}

function parseJson(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return {};
  }
}
