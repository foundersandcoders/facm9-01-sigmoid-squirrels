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
