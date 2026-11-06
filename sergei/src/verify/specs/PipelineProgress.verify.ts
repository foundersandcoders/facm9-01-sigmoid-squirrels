import { createElement } from "react";
import { z } from "zod";
import { AutonomySchema, TaskStatusSchema } from "../../../shared/api";
import { pipelineFor, pipelinePosition } from "../../../shared/lifecycle";
import { PipelineProgress, type PipelineProgressProps } from "../../dashboard/components/PipelineProgress";
import { registerUnit } from "../core/registry";

registerUnit<PipelineProgressProps>({
  id: "PipelineProgress",
  title: "PipelineProgress",
  description: "Where a task is in the pipeline, who acts next, and what comes after.",
  kind: "component",
  render: (props) => createElement(PipelineProgress, props),
  propsSchema: z.object({ status: TaskStatusSchema, autonomy: AutonomySchema.optional(), compact: z.boolean().optional() }),
  fixtures: [
    { id: "implementing", description: "Mid-pipeline, an agent is working.", props: { status: "implementing" } },
    { id: "merge-review", description: "Waiting on a human to review screenshots.", props: { status: "awaiting_merge_approval" } },
    { id: "backlog", probe: true, description: "Probe: first stage, nothing done yet.", props: { status: "backlog" } },
    { id: "done", probe: true, description: "Probe: last stage, nothing next.", props: { status: "done" } },
    { id: "escalated", probe: true, description: "Probe: escalated sits outside the pipeline; no stage is current.", props: { status: "escalated" } },
    { id: "compact", description: "One-line version used in the task table.", props: { status: "reviewing", compact: true } },
    { id: "signoff", description: "Sign-off only: no scope review, merge review becomes Sign-off.", props: { status: "browser_verifying", autonomy: "signoff" } },
    { id: "autonomous", description: "Fully autonomous: no human stages at all.", props: { status: "reviewing", autonomy: "autonomous" } },
    {
      id: "mode-changed-midflight",
      probe: true,
      description: "Probe: task waiting in scope review after being switched to autonomous still shows where it is.",
      props: { status: "awaiting_scope_approval", autonomy: "autonomous" },
    },
  ],
  invariants: [
    {
      id: "no-skipped-gates",
      description: "Human gates the mode skips are not shown (unless the task is sitting in one)",
      check: ({ root, props }) => {
        if (props.compact) return true;
        const shown = Array.from(root.querySelectorAll<HTMLElement>('.pipeline__steps li[data-actor="human"]')).length;
        const expected = pipelineFor(props.autonomy ?? "supervised", props.status).filter((s) => s.actor === "human").length;
        return shown === expected || `shown=${shown} expected=${expected}`;
      },
    },
    {
      id: "contract-matches-pipeline",
      description: "step, actor and next in the contract match the pipeline definition",
      check: ({ contract, props }) => {
        const pos = pipelinePosition(props.status, props.autonomy);
        const expected = { step: String(pos.index + 1), total: String(pipelineFor(props.autonomy ?? "supervised", props.status).length), actor: pos.stage.actor, next: pos.next?.status ?? "" };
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
        const { index } = pipelinePosition(props.status, props.autonomy);
        const expected = pipelineFor(props.autonomy ?? "supervised", props.status).map((_, i) => (index === -1 ? "upcoming" : i < index ? "done" : i === index ? "current" : "upcoming"));
        const current = root.querySelectorAll('[aria-current="step"]').length;
        return (JSON.stringify(states) === JSON.stringify(expected) && current === (index === -1 ? 0 : 1)) || `states=${states.join(",")} current=${current}`;
      },
    },
    {
      id: "says-what-is-next",
      description: "Shows the next stage's label if and only if there is one",
      check: ({ root, props }) => {
        const next = pipelinePosition(props.status, props.autonomy).next;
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
