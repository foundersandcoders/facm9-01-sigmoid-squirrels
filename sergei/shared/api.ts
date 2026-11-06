/** Request/response contracts for the factory API. Validated on the server, typed on the client. */
import { z } from "zod";
import { AUTONOMY_MODES, TASK_STATUSES } from "./lifecycle";

export const TaskStatusSchema = z.enum(TASK_STATUSES);

export const AutonomySchema = z.enum(AUTONOMY_MODES);

export const CreateTaskInput = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  description: z.string().trim().max(5000).default(""),
  autonomy: AutonomySchema.default("supervised"),
});

export const SetAutonomyInput = z.object({ autonomy: AutonomySchema });
export type CreateTaskInput = z.input<typeof CreateTaskInput>;

export const FeedbackInput = z
  .object({
    decision: z.enum(["approve", "request_changes", "comment"]),
    comment: z.string().trim().max(5000).default(""),
    artifactId: z.string().nullish(),
  })
  .refine((f) => f.decision === "approve" || f.comment.length > 0, {
    message: "A comment is required unless approving",
    path: ["comment"],
  });
export type FeedbackInput = z.input<typeof FeedbackInput>;

export const ArtifactInput = z.object({
  kind: z.enum(["screenshot", "trace", "diff", "report"]),
  /** Path relative to the artifact root, e.g. "screenshots/TaskBoard--seeded.png". */
  path: z.string().min(1).refine((p) => !p.startsWith("/") && !p.split("/").includes(".."), "must be a relative path inside the artifact root"),
  label: z.string().default(""),
});
export type ArtifactInput = z.input<typeof ArtifactInput>;

export interface TaskSummary {
  id: string;
  title: string;
  status: z.infer<typeof TaskStatusSchema>;
  autonomy: z.infer<typeof AutonomySchema>;
  screenshotCount: number;
  updatedAt: string;
}

export interface Task extends TaskSummary {
  description: string;
  createdAt: string;
}

export interface Artifact {
  id: string;
  taskId: string;
  kind: ArtifactInput["kind"];
  path: string;
  /** URL the dashboard can load it from. */
  url: string;
  label: string;
  createdAt: string;
}

export interface Feedback {
  id: string;
  taskId: string;
  decision: z.infer<typeof FeedbackInput>["decision"];
  comment: string;
  artifactId: string | null;
  createdAt: string;
}

export interface TaskEvent {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  ts: string;
}

export interface TaskDetail {
  task: Task;
  artifacts: Artifact[];
  feedback: Feedback[];
  events: TaskEvent[];
}

export interface Learning {
  id: string;
  sourceTaskId: string;
  source: string;
  summary: string;
  status: string;
  createdAt: string;
}

/* ---------------------------- Browser test runs ---------------------------- */

export type RunStatus = "running" | "passed" | "failed" | "error";

export const StartRunInput = z.object({
  /** When set, the run's screenshots are attached to this task. */
  taskId: z.string().nullish(),
});
export type StartRunInput = z.input<typeof StartRunInput>;

export interface RunSummary {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  durationMs: number;
}

export interface TestRun {
  id: string;
  taskId: string | null;
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  summary: RunSummary | null;
  /** Playwright HTML report (includes the trace viewer), once the run has finished. */
  reportUrl: string | null;
}

export type AttachmentKind = "screenshot" | "video" | "trace" | "other";

export interface TestAttachment {
  name: string;
  kind: AttachmentKind;
  /** Path relative to the artifact root. */
  path: string;
  url: string;
}

export interface TestResult {
  title: string;
  file: string;
  status: "passed" | "failed" | "flaky" | "skipped";
  durationMs: number;
  error: string | null;
  attachments: TestAttachment[];
}

export interface RunDetail {
  run: TestRun;
  results: TestResult[];
  /** Tail of the runner's combined stdout/stderr. */
  log: string;
}
