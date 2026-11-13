import { createElement } from "react";
import { z } from "zod";
import { TaskStatusSchema } from "../../../shared/api";
import { AWAITING_HUMAN } from "../../../shared/lifecycle";
import { LEVEL_INFO, ModelLevelSchema } from "../../../shared/models";
import { TaskTable, type TaskTableProps } from "../../dashboard/components/TaskTable";
import { registerUnit } from "../core/registry";
import { task } from "./fixtures";

registerUnit<TaskTableProps>({
  id: "TaskTable",
  title: "TaskTable",
  description: "List of tasks with ticket, status, model level, attempts, cost, and a 'Needs you' marker for escalated tasks.",
  kind: "component",
  render: (props) => createElement(TaskTable, props),
  propsSchema: z.object({
    tasks: z.array(
      z.object({
        id: z.string(),
        title: z.string().min(1),
        ticketKey: z.string().nullable(),
        status: TaskStatusSchema,
        modelLevel: ModelLevelSchema,
        attempts: z.number().int().nonnegative(),
        costUsd: z.number().nonnegative(),
        screenshotCount: z.number().int().nonnegative(),
        updatedAt: z.string(),
      }),
    ),
  }),
  fixtures: [
    {
      id: "mixed",
      description: "Tasks across the pipeline at different levels, one escalated.",
      props: {
        tasks: [
          task("a", "Add login page", "escalated", { ticketKey: "#7", screenshotCount: 4, attempts: 3, costUsd: 4.567 }),
          task("b", "Fix nav overflow", "implementing", { ticketKey: "#9", attempts: 1, costUsd: 0.5, modelLevel: "balanced" }),
          task("c", "Scope billing", "scoping", { costUsd: 0.1 }),
          task("d", "Write README", "done", { screenshotCount: 1, costUsd: 1.2, modelLevel: "fast" }),
          task("e", "Tidy spacing", "reviewing", { attempts: 2 }),
          task("f", "Fix typo", "browser_check"),
        ],
      },
    },
    { id: "empty", probe: true, description: "Probe: no tasks shows an empty state, not an empty table.", props: { tasks: [] } },
    {
      id: "long-title",
      probe: true,
      description: "Probe: a very long title and a task id that needs URL encoding.",
      props: { tasks: [task("id with spaces/?", "Refactor ".repeat(25).trim(), "escalated")] },
    },
    {
      id: "rounding",
      probe: true,
      description: "Probe: costs that need rounding (sub-cent, many decimals, large) still show two decimals.",
      props: { tasks: [task("a", "A", "pr", { costUsd: 0.129 }), task("b", "B", "merging", { costUsd: 0.004 }), task("c", "C", "done", { costUsd: 1234.5 })] },
    },
  ],
  invariants: [
    {
      id: "row-cells-match-task",
      description: "Each row shows the task's ticket, status, model level label, attempts and cost to 2 decimals",
      check: ({ root, props }) => {
        const rows = Array.from(root.querySelectorAll<HTMLElement>("tbody tr"));
        const bad = props.tasks.filter((t, i) => {
          const row = rows[i];
          if (!row) return true;
          const level = row.querySelector<HTMLElement>(".level-badge");
          const cost = row.querySelector(".task-table__cost")?.textContent ?? "";
          return (
            row.querySelector(".task-table__ticket")?.textContent !== (t.ticketKey ?? "") ||
            row.querySelector(".status-badge")?.getAttribute("data-status") !== t.status ||
            level?.dataset.level !== t.modelLevel ||
            level.textContent !== LEVEL_INFO[t.modelLevel].label ||
            row.querySelector(".task-table__attempts")?.textContent !== String(t.attempts) ||
            !/^\$\d+\.\d\d$/.test(cost) ||
            cost !== `$${t.costUsd.toFixed(2)}`
          );
        });
        return bad.length === 0 || `wrong rows: ${bad.map((t) => t.id).join(",")}`;
      },
    },
    {
      id: "cost-total",
      description: "The contract's cost is the sum of task costs, to 2 decimals",
      check: ({ props, contract }) => {
        const expected = props.tasks.reduce((n, t) => n + t.costUsd, 0).toFixed(2);
        return contract.cost === expected || `cost=${contract.cost} expected=${expected}`;
      },
    },
    {
      id: "rows-match-count",
      description: "One row per task",
      check: ({ root, contract }) => {
        const rows = root.querySelectorAll("tbody tr").length;
        return rows === Number(contract.count) || `rows=${rows} count=${contract.count}`;
      },
    },
    {
      id: "awaiting-marked",
      description: "Exactly the escalated tasks show 'Needs you'",
      check: ({ root, contract, props }) => {
        const marked = root.querySelectorAll(".needs-you").length;
        const expected = props.tasks.filter((t) => AWAITING_HUMAN.has(t.status)).length;
        return (marked === expected && String(expected) === contract.awaiting) || `marked=${marked} expected=${expected} contract=${contract.awaiting}`;
      },
    },
    {
      id: "links-to-task",
      description: "Each title links to its task page (URL-encoded id)",
      check: ({ root, props }) => {
        const hrefs = Array.from(root.querySelectorAll("tbody a")).map((a) => a.getAttribute("href"));
        const expected = props.tasks.map((t) => `/tasks/${encodeURIComponent(t.id)}`);
        return JSON.stringify(hrefs) === JSON.stringify(expected) || `hrefs=${JSON.stringify(hrefs)}`;
      },
    },
    {
      id: "empty-state-iff-empty",
      description: "Empty-state message shown if and only if there are no tasks",
      check: ({ root, contract }) => (root.querySelector(".empty") !== null) === (contract.count === "0"),
    },
  ],
});
