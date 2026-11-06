import { createElement } from "react";
import { z } from "zod";
import { TaskStatusSchema } from "../../../shared/api";
import { PIPELINE, pipelinePosition } from "../../../shared/lifecycle";
import { PipelineProgress, type PipelineProgressProps } from "../../dashboard/components/PipelineProgress";
import { registerUnit } from "../core/registry";

registerUnit<PipelineProgressProps>({
  id: "PipelineProgress",
  title: "PipelineProgress",
  description: "Where a task is in the pipeline, who acts next, and what comes after.",
  kind: "component",
  render: (props) => createElement(PipelineProgress, props),
  propsSchema: z.object({ status: TaskStatusSchema, compact: z.boolean().optional() }),
  fixtures: [
    { id: "implementing", description: "Mid-pipeline, an agent is working.", props: { status: "implementing" } },
    { id: "merge-review", description: "Waiting on a human to review screenshots.", props: { status: "awaiting_merge_approval" } },
    { id: "backlog", probe: true, description: "Probe: first stage, nothing done yet.", props: { status: "backlog" } },
    { id: "done", probe: true, description: "Probe: last stage, nothing next.", props: { status: "done" } },
    { id: "escalated", probe: true, description: "Probe: escalated sits outside the pipeline; no stage is current.", props: { status: "escalated" } },
    { id: "compact", description: "One-line version used in the task table.", props: { status: "reviewing", compact: true } },
  ],
  invariants: [
    {
      id: "contract-matches-pipeline",
      description: "step, actor and next in the contract match the pipeline definition",
      check: ({ contract, props }) => {
        const pos = pipelinePosition(props.status);
        const expected = { step: String(pos.index + 1), total: String(PIPELINE.length), actor: pos.stage.actor, next: pos.next?.status ?? "" };
        const actual = { step: contract.step, total: contract.total, actor: contract.actor, next: contract.next };
        return JSON.stringify(actual) === JSON.stringify(expected) || `expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`;
      },
    },
    {
      id: "steps-done-current-upcoming",
      description: "Earlier stages are done, exactly one is current (none when escalated), later ones upcoming",
      check: ({ root, props }) => {
        if (props.compact) return true;
        const states = Array.from(root.querySelectorAll<HTMLElement>(".pipeline__steps li")).map((li) => li.dataset.state);
        const { index } = pipelinePosition(props.status);
        const expected = PIPELINE.map((_, i) => (index === -1 ? "upcoming" : i < index ? "done" : i === index ? "current" : "upcoming"));
        const current = root.querySelectorAll('[aria-current="step"]').length;
        return (JSON.stringify(states) === JSON.stringify(expected) && current === (index === -1 ? 0 : 1)) || `states=${states.join(",")} current=${current}`;
      },
    },
    {
      id: "says-what-is-next",
      description: "Shows the next stage's label if and only if there is one",
      check: ({ root, props }) => {
        const next = pipelinePosition(props.status).next;
        const text = root.textContent ?? "";
        return next ? text.includes(next.label) : !root.querySelector(".pipeline__then, .pipeline__next");
      },
    },
    {
      id: "progress-bar-matches",
      description: "Compact progress bar value equals the step",
      onlyFixtures: ["compact"],
      check: ({ root, contract }) => root.querySelector("progress")?.getAttribute("value") === contract.step,
    },
  ],
});
