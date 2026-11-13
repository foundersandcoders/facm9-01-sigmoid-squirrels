import { createElement } from "react";
import { z } from "zod";
import { LEVEL_INFO, MODEL_LEVELS, MODELS, ModelLevelSchema, PHASES, PhaseModels, modelPlan, type PhaseModels as PhaseModelsT } from "../../../shared/models";
import { ModelPicker, type ModelPickerProps } from "../../dashboard/components/ModelPicker";
import { registerUnit } from "../core/registry";

const chosen: string[] = [];
const record: ModelPickerProps["onChange"] = (v) => {
  chosen.push(v);
};
const everyPhase: PhaseModelsT = Object.fromEntries(PHASES.map((p) => [p, MODELS.haiku]));

registerUnit<ModelPickerProps>({
  id: "ModelPicker",
  title: "ModelPicker",
  description: "Choose a task's model level and see which model runs each phase, with per-phase overrides marked.",
  kind: "component",
  render: (props) => {
    chosen.length = 0;
    return createElement(ModelPicker, props);
  },
  propsSchema: z.object({
    level: ModelLevelSchema,
    phaseModels: PhaseModels.optional(),
    onChange: z.function(),
    disabled: z.boolean().optional(),
    id: z.string().optional(),
  }),
  fixtures: [
    { id: "deep-default", description: "Default: deep, no overrides (Fable plans, Opus builds).", props: { level: "deep", onChange: record } },
    { id: "balanced-one-override", description: "Balanced with the implementer overridden.", props: { level: "balanced", phaseModels: { implementing: MODELS.opus }, onChange: record } },
    {
      id: "choose-fast",
      description: "Choosing Fast reports it.",
      props: { level: "deep", onChange: record },
      act: (ctx) => ctx.select("select", "fast"),
    },
    { id: "every-phase-overridden", probe: true, description: "Probe: every phase overridden; the level changes nothing shown.", props: { level: "fast", phaseModels: everyPhase, onChange: record } },
    {
      id: "override-equals-default",
      probe: true,
      description: "Probe: an override that names the level's own model is still marked as an override.",
      props: { level: "deep", phaseModels: { scoping: MODELS.fable }, onChange: record },
    },
    { id: "disabled", probe: true, description: "Probe: a finished task can't change models.", props: { level: "balanced", onChange: record, disabled: true } },
  ],
  invariants: [
    {
      id: "select-shows-level",
      description: "One option per level, labelled from LEVEL_INFO, and the task's level is selected",
      check: ({ root, props }) => {
        const select = root.querySelector<HTMLSelectElement>("select");
        const options = Array.from(select?.options ?? []);
        const values = options.map((o) => o.value).join();
        const labels = options.map((o) => o.textContent).join();
        const expectedLabels = MODEL_LEVELS.map((l) => LEVEL_INFO[l].label).join();
        return (values === MODEL_LEVELS.join() && labels === expectedLabels && select?.value === props.level) || `values=${values} labels=${labels} selected=${select?.value}`;
      },
    },
    {
      id: "plan-matches-modelPlan",
      description: "One row per phase, in order, showing modelPlan(level, overrides)",
      check: ({ root, props }) => {
        const plan = modelPlan(props.level, props.phaseModels);
        const rows = Array.from(root.querySelectorAll<HTMLElement>("tbody tr")).map((tr) => [tr.dataset.phase, tr.querySelector(".models__model")?.textContent]);
        const expected = PHASES.map((p) => [p, plan[p]]);
        return JSON.stringify(rows) === JSON.stringify(expected) || `rows=${JSON.stringify(rows)}`;
      },
    },
    {
      id: "overrides-marked",
      description: "Exactly the overridden phases are marked, and the contract counts them",
      check: ({ root, props, contract }) => {
        const marked = Array.from(root.querySelectorAll<HTMLElement>("tbody tr"))
          .filter((tr) => tr.dataset.overridden === "true" && tr.querySelector(".models__override"))
          .map((tr) => tr.dataset.phase);
        const tags = root.querySelectorAll(".models__override").length;
        const expected = PHASES.filter((p) => props.phaseModels?.[p] !== undefined);
        return (marked.join() === expected.join() && tags === expected.length && contract.overridden === String(expected.length)) ||
          `marked=${marked} tags=${tags} expected=${expected} contract=${contract.overridden}`;
      },
    },
    { id: "change-reports", description: "Choosing Fast reports 'fast' once", onlyFixtures: ["choose-fast"], check: () => chosen.join() === "fast" || `chosen=${chosen}` },
    {
      id: "disabled-disables-select",
      description: "Disabled disables the level select",
      onlyFixtures: ["disabled"],
      check: ({ root }) => root.querySelector<HTMLSelectElement>("select")?.matches(":disabled") === true,
    },
  ],
});
