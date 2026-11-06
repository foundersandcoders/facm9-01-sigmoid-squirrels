/** Shared fixture data for dashboard specs. Images are inline SVGs so fixtures render without the API. */
import type { Artifact, TaskSummary } from "../../../shared/api";

const svg = (text: string, color: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="100%" height="100%" fill="${color}"/><text x="50%" y="50%" text-anchor="middle" font-family="sans-serif" font-size="20">${text}</text></svg>`)}`;

export const shot = (id: string, label: string, color = "#dde6f3"): Artifact => ({
  id,
  taskId: "t1",
  kind: "screenshot",
  path: `screenshots/${label}.png`,
  url: svg(label, color),
  label,
  createdAt: "2026-11-06T10:00:00",
});

export const shots: Artifact[] = [shot("s1", "AC-1 before", "#f3e1dd"), shot("s2", "AC-1 after"), shot("s3", "AC-2 after", "#e1f3dd")];

export const task = (id: string, title: string, status: TaskSummary["status"], screenshotCount = 0): TaskSummary => ({
  id,
  title,
  status,
  screenshotCount,
  updatedAt: "2026-11-06T10:00:00",
});
