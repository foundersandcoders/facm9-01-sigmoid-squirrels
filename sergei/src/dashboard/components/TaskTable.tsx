import type { TaskSummary } from "../../../shared/api";
import { AUTONOMY_INFO, AWAITING_HUMAN } from "../../../shared/lifecycle";
import { verifyAttrs } from "../../verify/core/contract";
import { PipelineProgress } from "./PipelineProgress";
import { StatusBadge } from "./StatusBadge";

export interface TaskTableProps {
  tasks: TaskSummary[];
}

export function TaskTable({ tasks }: TaskTableProps) {
  const awaiting = tasks.filter((t) => AWAITING_HUMAN.has(t.status)).length;
  return (
    <section className="task-table" {...verifyAttrs({ unit: "TaskTable", count: tasks.length, awaiting })}>
      {tasks.length === 0 ? (
        <p className="empty">No tasks yet. Add one above.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Task</th>
              <th scope="col">Status</th>
              <th scope="col">Progress</th>
              <th scope="col">Screenshots</th>
              <th scope="col">Updated</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id} data-task-id={t.id} data-awaiting={AWAITING_HUMAN.has(t.status)}>
                <td className="task-table__title">
                  <a href={`/tasks/${encodeURIComponent(t.id)}`}>{t.title}</a>
                  {AWAITING_HUMAN.has(t.status) && <span className="needs-you">Needs you</span>}
                  {t.autonomy !== "supervised" && (
                    <span className="autonomy-badge" data-mode={t.autonomy}>
                      {AUTONOMY_INFO[t.autonomy].label}
                    </span>
                  )}
                </td>
                <td>
                  <StatusBadge status={t.status} />
                </td>
                <td>
                  <PipelineProgress status={t.status} autonomy={t.autonomy} compact />
                </td>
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
