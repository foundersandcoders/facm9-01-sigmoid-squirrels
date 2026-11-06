import type { CreateTaskInput, Feedback, FeedbackInput, RunDetail, StartRunInput, Task, TaskDetail, TaskSummary, TestRun } from "../../shared/api";

import type { Autonomy } from "../../shared/lifecycle";
import type { RiskPolicy } from "../../shared/risk";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export const api = {
  listTasks: () => request<TaskSummary[]>("/api/tasks"),
  getTask: (id: string) => request<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}`),
  createTask: (input: CreateTaskInput) => request<Task>("/api/tasks", { method: "POST", body: JSON.stringify(input) }),
  sendFeedback: (id: string, input: FeedbackInput) =>
    request<{ task: Task; feedback: Feedback }>(`/api/tasks/${encodeURIComponent(id)}/feedback`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  setAutonomy: (id: string, autonomy: Autonomy) =>
    request<Task>(`/api/tasks/${encodeURIComponent(id)}/autonomy`, { method: "PUT", body: JSON.stringify({ autonomy }) }),
  getPolicy: () => request<RiskPolicy>("/api/policy"),
  listRuns: () => request<TestRun[]>("/api/runs"),
  getRun: (id: string) => request<RunDetail>(`/api/runs/${encodeURIComponent(id)}`),
  startRun: (input: StartRunInput = {}) => request<TestRun>("/api/runs", { method: "POST", body: JSON.stringify(input) }),
};
