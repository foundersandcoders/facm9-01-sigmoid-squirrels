import { LEVEL_INFO, MODEL_LEVELS, PHASES, PLANNING_PHASES, modelPlan, type ModelLevel, type PhaseModels } from "../../../shared/models";
import { verifyAttrs } from "../../verify/core/contract";

export interface ModelPickerProps {
  level: ModelLevel;
  /** Per-phase overrides set on the task. */
  phaseModels?: PhaseModels;
  onChange: (level: ModelLevel) => void;
  disabled?: boolean;
  /** Id of the level select; must be unique on the page. */
  id?: string;
}

const phaseLabel = (phase: string) => phase.replaceAll("_", " ");

/** The task's model level and the model each phase will run on. */
export function ModelPicker({ level, phaseModels = {}, onChange, disabled = false, id = "model-level" }: ModelPickerProps) {
  const plan = modelPlan(level, phaseModels);
  const overridden = PHASES.filter((p) => phaseModels[p] !== undefined);
  return (
    <fieldset className="models" disabled={disabled} {...verifyAttrs({ unit: "ModelPicker", level, overridden: overridden.length, phases: PHASES.length })}>
      <legend>Models</legend>
      <label htmlFor={id}>Model level</label>
      <select id={id} value={level} onChange={(e) => onChange(e.target.value as ModelLevel)}>
        {MODEL_LEVELS.map((l) => (
          <option key={l} value={l}>
            {LEVEL_INFO[l].label}
          </option>
        ))}
      </select>
      <p className="models__summary">{LEVEL_INFO[level].summary}</p>
      <table className="models__plan">
        <thead>
          <tr>
            <th scope="col">Phase</th>
            <th scope="col">Model</th>
          </tr>
        </thead>
        <tbody>
          {PHASES.map((p) => {
            const isOverride = phaseModels[p] !== undefined;
            return (
              <tr key={p} data-phase={p} data-overridden={isOverride} data-kind={PLANNING_PHASES.has(p) ? "planning" : "building"}>
                <td>{phaseLabel(p)}</td>
                <td>
                  <code className="models__model">{plan[p]}</code>
                  {isOverride && <span className="models__override">override</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </fieldset>
  );
}
