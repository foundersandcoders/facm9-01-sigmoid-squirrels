import { createElement } from "react";
import { z } from "zod";
import { TaskStatusSchema } from "../../../shared/api";
import { AWAITING_HUMAN } from "../../../shared/lifecycle";
import { TaskTable, type TaskTableProps } from "../../dashboard/components/TaskTable";
import { registerUnit } from "../core/registry";
import { task } from "./fixtures";

registerUnit<TaskTableProps>({
  id: "TaskTable",
  title: "TaskTable",
  description: "List of tasks with status, screenshot count, and a 'Needs you' marker for tasks awaiting a human.",
  kind: "component",
  render: (props) => createElement(TaskTable, props),
  propsSchema: z.object({
    tasks: z.array(z.object({ id: z.string(), title: z.string().min(1), status: TaskStatusSchema, autonomy: z.enum(["supervised", "signoff", "autonomous"]), screenshotCount: z.number().int().nonnegative(), updatedAt: z.string() })),
  }),
  fixtures: [
    {
      id: "mixed",
      description: "Tasks across the pipeline, two waiting on a human.",
      props: {
        tasks: [
          task("a", "Add login page", "awaiting_merge_approval", 4),
          task("b", "Fix nav overflow", "implementing"),
          task("c", "Scope billing", "awaiting_scope_approval"),
          task("d", "Write README", "done", 1),
          task("e", "Tidy spacing", "reviewing", 0, "autonomous"),
          task("f", "Fix typo", "browser_verifying", 0, "signoff"),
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
  ],
  invariants: [
    {
      id: "autonomy-badges",
      description: "Non-supervised tasks show their autonomy; supervised ones don't",
      check: ({ root, props }) => {
        const badges = Array.from(root.querySelectorAll<HTMLElement>(".autonomy-badge")).map((b) => b.dataset.mode);
        const expected = props.tasks.filter((t) => t.autonomy !== "supervised").map((t) => t.autonomy);
        return badges.join() === expected.join() || `badges=${badges} expected=${expected}`;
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
      description: "Exactly the tasks awaiting a human show 'Needs you'",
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
