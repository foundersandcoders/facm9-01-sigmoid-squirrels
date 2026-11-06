import { pipelineFor, pipelinePosition, type Actor, type Autonomy, type TaskStatus } from "../../../shared/lifecycle";
import { verifyAttrs } from "../../verify/core/contract";

const WHO: Record<Actor, string> = { agent: "an agent", human: "you", system: "the factory" };

export interface PipelineProgressProps {
  status: TaskStatus;
  /** Skipped human gates are left out of the pipeline. */
  autonomy?: Autonomy;
  /** One-line version for tables. */
  compact?: boolean;
}

/** Where a task is in the pipeline, who is acting on it, and what comes next. */
export function PipelineProgress({ status, autonomy = "supervised", compact = false }: PipelineProgressProps) {
  const { index, total, stage, next } = pipelinePosition(status, autonomy);
  const stages = pipelineFor(autonomy, status);
  const escalated = index === -1;
  const step = escalated ? 0 : index + 1;
  const attrs = verifyAttrs({ unit: "PipelineProgress", status, autonomy, step, total, actor: stage.actor, next: next?.status ?? "" });

  if (compact) {
    return (
      <div className="pipeline pipeline--compact" {...attrs}>
        <progress value={step} max={total} aria-label={`Stage ${step} of ${total}`} />
        <span className="pipeline__caption">
          {escalated ? "Escalated" : `${step}/${total} ${stage.label}`}
          {next && !escalated && <span className="pipeline__next"> → {next.label}</span>}
        </span>
      </div>
    );
  }

  return (
    <section className="pipeline" {...attrs} aria-label="Pipeline progress">
      <ol className="pipeline__steps">
        {stages.map((s, i) => {
          const state = escalated ? "upcoming" : i < index ? "done" : i === index ? "current" : "upcoming";
          return (
            <li key={s.status} data-state={state} data-actor={s.actor} aria-current={state === "current" ? "step" : undefined}>
              <span className="pipeline__dot" aria-hidden="true">{state === "done" ? "✓" : i + 1}</span>
              <span className="pipeline__label">{s.label}</span>
              {s.actor === "human" && <span className="pipeline__you">you</span>}
            </li>
          );
        })}
      </ol>
      <p className="pipeline__now" data-actor={stage.actor}>
        <strong>{escalated ? "Escalated" : `Stage ${step} of ${total}: ${stage.label}`}</strong>. {stage.doing}. Waiting on {WHO[stage.actor]}.
      </p>
      {next && (
        <p className="pipeline__then">
          Next: <strong>{next.label}</strong>. {next.doing}.
        </p>
      )}
    </section>
  );
}
