import { createElement } from "react";
import { z } from "zod";
import { AutonomySchema } from "../../../shared/api";
import { AUTONOMY_MODES } from "../../../shared/lifecycle";
import { AutonomyPicker, type AutonomyPickerProps } from "../../dashboard/components/AutonomyPicker";
import { registerUnit } from "../core/registry";

const chosen: string[] = [];
const record: AutonomyPickerProps["onChange"] = (v) => {
  chosen.push(v);
};
const rules = [
  { pattern: "e2e/**", reason: "Changes the browser tests that judge the work" },
  { pattern: "**/auth/**", reason: "Touches authentication" },
  { pattern: "server/basic-auth.ts", reason: "Touches authentication" },
];

registerUnit<AutonomyPickerProps>({
  id: "AutonomyPicker",
  title: "AutonomyPicker",
  description: "Choose how much the factory may do on a task without a human.",
  kind: "component",
  render: (props) => {
    chosen.length = 0;
    return createElement(AutonomyPicker, props);
  },
  propsSchema: z.object({
    value: AutonomySchema,
    onChange: z.function(),
    disabled: z.boolean().optional(),
    name: z.string().optional(),
    alwaysHuman: z.array(z.object({ pattern: z.string(), reason: z.string() })).optional(),
  }),
  fixtures: [
    { id: "supervised", description: "Default: supervised.", props: { value: "supervised", onChange: record } },
    { id: "autonomous-with-rules", description: "Fully autonomous lists what always needs a human.", props: { value: "autonomous", onChange: record, alwaysHuman: rules } },
    {
      id: "choose-signoff",
      description: "Clicking a mode reports it.",
      props: { value: "supervised", onChange: record },
      act: (ctx) => ctx.click('input[value="signoff"]'),
    },
    { id: "disabled", probe: true, description: "Probe: a finished task can't change mode.", props: { value: "signoff", onChange: record, disabled: true } },
    { id: "autonomous-no-policy", probe: true, description: "Probe: no policy loaded shows no rule list.", props: { value: "autonomous", onChange: record } },
  ],
  invariants: [
    {
      id: "one-option-per-mode",
      description: "One radio per mode, and exactly the current value is checked",
      check: ({ root, props }) => {
        const radios = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
        const checked = radios.filter((r) => r.checked).map((r) => r.value);
        return (radios.map((r) => r.value).join() === AUTONOMY_MODES.join() && checked.join() === props.value) || `checked=${checked}`;
      },
    },
    {
      id: "rules-only-when-autonomous",
      description: "Rule list shows only for fully autonomous with a policy, each reason once",
      check: ({ root, props }) => {
        const items = Array.from(root.querySelectorAll(".autonomy__rules li")).map((li) => li.textContent);
        if (props.value !== "autonomous" || !props.alwaysHuman) return items.length === 0 || `items=${items.length}`;
        const unique = new Set(props.alwaysHuman.map((r) => r.reason)).size;
        return items.length === unique + 1 || `items=${items.length} expected=${unique + 1}`;
      },
    },
    { id: "click-reports", description: "Clicking Sign-off only reports 'signoff' once", onlyFixtures: ["choose-signoff"], check: () => chosen.join() === "signoff" || `chosen=${chosen}` },
    {
      id: "disabled-disables-all",
      description: "Disabled disables every radio",
      onlyFixtures: ["disabled"],
      check: ({ root }) => root.querySelector<HTMLFieldSetElement>("fieldset")?.disabled === true,
    },
  ],
});
