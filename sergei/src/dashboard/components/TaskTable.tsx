import type { TaskSummary } from "../../../shared/api";
import { AWAITING_HUMAN } from "../../../shared/lifecycle";
import { LEVEL_INFO } from "../../../shared/models";
import { verifyAttrs } from "../../verify/core/contract";
import { PipelineProgress } from "./PipelineProgress";
import { StatusBadge } from "./StatusBadge";

export interface TaskTableProps {
  tasks: TaskSummary[];
}

export const formatCost = (usd: number) => `$${usd.toFixed(2)}`;

export function TaskTable({ tasks }: TaskTableProps) {
  const awaiting = tasks.filter((t) => AWAITING_HUMAN.has(t.status)).length;
  const cost = tasks.reduce((sum, t) => sum + t.costUsd, 0);
  return (
    <section className="task-table" {...verifyAttrs({ unit: "TaskTable", count: tasks.length, awaiting, cost: cost.toFixed(2) })}>
      {tasks.length === 0 ? (
        <p className="empty">No tasks yet. Add one above.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Ticket</th>
              <th scope="col">Task</th>
              <th scope="col">Status</th>
              <th scope="col">Progress</th>
              <th scope="col">Models</th>
              <th scope="col">Attempts</th>
              <th scope="col">Cost</th>
              <th scope="col">Screenshots</th>
              <th scope="col">Updated</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id} data-task-id={t.id} data-awaiting={AWAITING_HUMAN.has(t.status)}>
                <td className="task-table__ticket">{t.ticketKey ?? ""}</td>
                <td className="task-table__title">
                  <a href={`/tasks/${encodeURIComponent(t.id)}`}>{t.title}</a>
                  {AWAITING_HUMAN.has(t.status) && <span className="needs-you">Needs you</span>}
                </td>
                <td>
                  <StatusBadge status={t.status} />
                </td>
                <td>
                  <PipelineProgress status={t.status} compact />
                </td>
                <td>
                  <span className="level-badge" data-level={t.modelLevel}>
                    {LEVEL_INFO[t.modelLevel].label}
                  </span>
                </td>
                <td className="task-table__attempts">{t.attempts}</td>
                <td className="task-table__cost">{formatCost(t.costUsd)}</td>
                <td>{t.screenshotCount}</td>
                <td>
                  <time dateTime={t.updatedAt}>{t.updatedAt.replace("T", " ")}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
