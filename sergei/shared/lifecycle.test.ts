import { describe, expect, it } from "vitest";
import { DECISION_TRANSITIONS, PIPELINE, TASK_STATUSES, pipelinePosition } from "./lifecycle";

describe("pipeline", () => {
  it("covers every status exactly once (escalated aside)", () => {
    expect(PIPELINE.map((s) => s.status)).toEqual(TASK_STATUSES.filter((s) => s !== "escalated"));
  });

  it("marks every status where humans can decide as a human stage", () => {
    const humanDecides = new Set(Object.values(DECISION_TRANSITIONS).flatMap((t) => Object.keys(t)));
    for (const status of humanDecides) expect(pipelinePosition(status as never).stage.actor).toBe("human");
  });

  it("knows what's next", () => {
    expect(pipelinePosition("implementing")).toMatchObject({ index: 5, total: 12, next: { status: "reviewing" } });
    expect(pipelinePosition("done").next).toBeNull();
    expect(pipelinePosition("escalated")).toMatchObject({ index: -1, stage: { label: "Escalated", actor: "human" } });
  });
});
