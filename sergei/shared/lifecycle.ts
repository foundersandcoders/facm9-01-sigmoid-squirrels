/** Task lifecycle shared by the server and the dashboard. Mirrors SPEC §4. */
export const TASK_STATUSES = [
  "backlog",
  "scoping",
  "awaiting_scope_approval",
  "design",
  "test_writing",
  "implementing",
  "reviewing",
  "browser_verifying",
  "awaiting_merge_approval",
  "merge_queue",
  "retro",
  "done",
  "escalated",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Statuses where the pipeline is waiting on a human decision. */
export const AWAITING_HUMAN: ReadonlySet<TaskStatus> = new Set([
  "awaiting_scope_approval",
  "awaiting_merge_approval",
  "escalated",
]);

export type Decision = "approve" | "request_changes" | "comment";

/** Where a human decision sends the task. Missing entry = decision not allowed in that status. */
export const DECISION_TRANSITIONS: Record<Exclude<Decision, "comment">, Partial<Record<TaskStatus, TaskStatus>>> = {
  approve: {
    awaiting_scope_approval: "design",
    awaiting_merge_approval: "merge_queue",
    escalated: "backlog",
  },
  request_changes: {
    awaiting_scope_approval: "scoping",
    awaiting_merge_approval: "implementing",
    escalated: "backlog",
  },
};

export function nextStatusFor(status: TaskStatus, decision: Decision): TaskStatus | null {
  if (decision === "comment") return status;
  return DECISION_TRANSITIONS[decision][status] ?? null;
}

export function statusLabel(status: TaskStatus): string {
  return status.replaceAll("_", " ");
}

/* ------------------------------ Pipeline view ------------------------------ */

export type Actor = "agent" | "human" | "system";

export interface Stage {
  status: TaskStatus;
  label: string;
  actor: Actor;
  /** What happens while a task is in this stage. */
  doing: string;
}

/** The happy path, in order. `escalated` sits outside it. */
export const PIPELINE: readonly Stage[] = [
  { status: "backlog", label: "Backlog", actor: "system", doing: "Waiting for the orchestrator to pick it up" },
  { status: "scoping", label: "Scoping", actor: "agent", doing: "Scoping agent writes testable acceptance criteria" },
  { status: "awaiting_scope_approval", label: "Scope review", actor: "human", doing: "Approve the scope or request changes" },
  { status: "design", label: "Design", actor: "agent", doing: "Design agent plans types, files and tests" },
  { status: "test_writing", label: "Tests", actor: "agent", doing: "Test writer adds failing tests, then locks them" },
  { status: "implementing", label: "Implement", actor: "agent", doing: "Implementer codes until pnpm verify passes" },
  { status: "reviewing", label: "Review", actor: "agent", doing: "Reviewers check correctness, security and simplicity" },
  { status: "browser_verifying", label: "Browser check", actor: "agent", doing: "Browser verifier runs Playwright and takes screenshots" },
  { status: "awaiting_merge_approval", label: "Merge review", actor: "human", doing: "Review screenshots, then approve or request changes" },
  { status: "merge_queue", label: "Merge", actor: "system", doing: "Rebase, re-run pnpm verify, merge" },
  { status: "retro", label: "Retro", actor: "agent", doing: "Retro agent records learnings" },
  { status: "done", label: "Done", actor: "system", doing: "Shipped" },
];

export const ESCALATED_STAGE: Stage = {
  status: "escalated",
  label: "Escalated",
  actor: "human",
  doing: "Retries or budget ran out; decide whether to re-scope or retry",
};

export interface PipelinePosition {
  /** 0-based index in PIPELINE, or -1 when escalated. */
  index: number;
  total: number;
  stage: Stage;
  next: Stage | null;
}

export function pipelinePosition(status: TaskStatus, mode: Autonomy = "supervised"): PipelinePosition {
  const stages = pipelineFor(mode, status);
  const index = stages.findIndex((s) => s.status === status);
  if (index === -1) return { index: -1, total: stages.length, stage: ESCALATED_STAGE, next: stages[0] ?? null };
  return { index, total: stages.length, stage: stages[index]!, next: stages[index + 1] ?? null };
}

/* ------------------------------ Autonomy ------------------------------ */

/** Chosen per task: how much the factory may do without a human. */
export const AUTONOMY_MODES = ["supervised", "signoff", "autonomous"] as const;
export type Autonomy = (typeof AUTONOMY_MODES)[number];

export const AUTONOMY_INFO: Record<Autonomy, { label: string; summary: string }> = {
  supervised: { label: "Supervised", summary: "You approve the scope, then sign off after browser verification." },
  signoff: { label: "Sign-off only", summary: "Runs on its own; you sign off once, after browser verification." },
  autonomous: {
    label: "Fully autonomous",
    summary: "Ships to staging without review, unless the change touches code that always needs a human.",
  },
};

/** The human gates a task in this mode must stop at. */
export function humanGates(mode: Autonomy): ReadonlySet<TaskStatus> {
  if (mode === "supervised") return new Set(["awaiting_scope_approval", "awaiting_merge_approval"]);
  if (mode === "signoff") return new Set(["awaiting_merge_approval"]);
  return new Set();
}

/**
 * Autonomous tasks whose change is high risk fall back to a sign-off (SPEC §15.2);
 * the other modes already include one.
 */
export function effectiveAutonomy(mode: Autonomy, risk: "low" | "high" | null): Autonomy {
  return mode === "autonomous" && risk === "high" ? "signoff" : mode;
}

/** The pipeline as a task in this mode experiences it: skipped human gates are removed. */
export function pipelineFor(mode: Autonomy, current?: TaskStatus): Stage[] {
  const gates = humanGates(mode);
  return PIPELINE.filter((s) => s.actor !== "human" || gates.has(s.status) || s.status === current).map((s) =>
    mode === "signoff" && s.status === "awaiting_merge_approval"
      ? { ...s, label: "Sign-off", doing: "Watch the browser verification, then sign off or request changes" }
      : s,
  );
}
