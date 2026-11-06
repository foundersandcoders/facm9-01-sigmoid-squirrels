import { createElement } from "react";
import { z } from "zod";
import { TaskStatusSchema } from "../../../shared/api";
import { PipelineOverview, type PipelineOverviewProps } from "../../dashboard/components/PipelineOverview";
import { registerUnit } from "../core/registry";
import { task } from "./fixtures";

const mixed = [
  task("a", "A", "implementing"),
  task("b", "B", "implementing"),
  task("c", "C", "awaiting_merge_approval"),
  task("d", "D", "done"),
  task("e", "E", "backlog"),
];

registerUnit<PipelineOverviewProps>({
  id: "PipelineOverview",
  title: "PipelineOverview",
  description: "Task counts per pipeline stage across the factory.",
  kind: "component",
  render: (props) => createElement(PipelineOverview, props),
  propsSchema: z.object({ tasks: z.array(z.object({ id: z.string(), status: TaskStatusSchema }).loose()) }),
  fixtures: [
    { id: "mixed", description: "Tasks spread across stages, one waiting on a human.", props: { tasks: mixed } },
    { id: "empty", probe: true, description: "Probe: no tasks.", props: { tasks: [] } },
    { id: "escalated", probe: true, description: "Probe: an escalated task gets its own column.", props: { tasks: [...mixed, task("f", "F", "escalated")] } },
  ],
  invariants: [
    {
      id: "stage-counts-add-up",
      description: "Per-stage counts add up to the total",
      check: ({ root, contract }) => {
        const sum = Array.from(root.querySelectorAll<HTMLElement>(".overview__stages li")).reduce((n, li) => n + Number(li.dataset.count), 0);
        return sum === Number(contract.total) || `sum=${sum} total=${contract.total}`;
      },
    },
    {
      id: "stage-counts-correct",
      description: "Each stage shows how many tasks are in it",
      check: ({ root, props }) => {
        const wrong = Array.from(root.querySelectorAll<HTMLElement>(".overview__stages li")).filter(
          (li) => Number(li.dataset.count) !== props.tasks.filter((t) => t.status === li.dataset.status).length,
        );
        return wrong.length === 0 || `wrong: ${wrong.map((li) => li.dataset.status).join(",")}`;
      },
    },
    {
      id: "in-flight-plus-done",
      description: "In-flight + done = total",
      check: ({ contract }) => Number(contract["in-flight"]) + Number(contract.done) === Number(contract.total),
    },
    {
      id: "escalated-column-iff-escalated",
      description: "Escalated column appears if and only if a task is escalated",
      check: ({ root, contract }) => (root.querySelector('[data-status="escalated"]') !== null) === (contract.escalated !== "0"),
    },
  ],
});
