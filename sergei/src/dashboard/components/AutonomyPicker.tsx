import type { RiskPolicy } from "../../../shared/risk";
import { AUTONOMY_INFO, AUTONOMY_MODES, type Autonomy } from "../../../shared/lifecycle";
import { verifyAttrs } from "../../verify/core/contract";

export interface AutonomyPickerProps {
  value: Autonomy;
  onChange: (value: Autonomy) => void;
  disabled?: boolean;
  /** Radio group name; must be unique on the page. */
  name?: string;
  /** When given, lists what always needs a human (shown for fully autonomous tasks). */
  alwaysHuman?: RiskPolicy["alwaysHuman"];
}

export function AutonomyPicker({ value, onChange, disabled = false, name = "autonomy", alwaysHuman }: AutonomyPickerProps) {
  // Several rules can share a reason (e.g. two auth paths); list each reason once.
  const reasons = alwaysHuman ? [...new Set(alwaysHuman.map((r) => r.reason))] : [];
  return (
    <fieldset className="autonomy" disabled={disabled} {...verifyAttrs({ unit: "AutonomyPicker", value, rules: reasons.length })}>
      <legend>Autonomy</legend>
      {AUTONOMY_MODES.map((mode) => (
        <label key={mode} className="autonomy__option" data-mode={mode} data-selected={mode === value}>
          <input type="radio" name={name} value={mode} checked={mode === value} onChange={() => onChange(mode)} />
          <span>
            <strong>{AUTONOMY_INFO[mode].label}</strong>
            <small>{AUTONOMY_INFO[mode].summary}</small>
          </span>
        </label>
      ))}
      {value === "autonomous" && reasons.length > 0 && (
        <div className="autonomy__rules">
          <p>Falls back to your sign-off if the change:</p>
          <ul>
            {reasons.map((r) => (
              <li key={r}>{r.charAt(0).toLowerCase() + r.slice(1)}</li>
            ))}
            <li>deletes tests, or is too big to review at a glance</li>
          </ul>
        </div>
      )}
    </fieldset>
  );
}
