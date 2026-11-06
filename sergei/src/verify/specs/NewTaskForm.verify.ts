import { createElement } from "react";
import { z } from "zod";
import { NewTaskForm, type NewTaskFormProps } from "../../dashboard/components/NewTaskForm";
import { registerUnit } from "../core/registry";

/** Records what the form submitted, so invariants can check it. */
const created: Array<{ title: string; description?: string; autonomy?: string }> = [];
const record: NewTaskFormProps["onCreate"] = (input) => {
  created.push(input);
};

registerUnit<NewTaskFormProps>({
  id: "NewTaskForm",
  title: "NewTaskForm",
  description: "Form for giving the factory a new task.",
  kind: "component",
  render: (props) => {
    created.length = 0;
    return createElement(NewTaskForm, props);
  },
  propsSchema: z.object({ onCreate: z.function(), error: z.string().nullish() }),
  fixtures: [
    { id: "empty", description: "Nothing typed; Add is disabled.", props: { onCreate: record } },
    {
      id: "submit",
      description: "Type a title and details, submit; the form clears.",
      props: { onCreate: record },
      act: async (ctx) => {
        await ctx.type("#task-title", "  Add dark mode  ");
        await ctx.type("#task-description", "Respect prefers-color-scheme");
        await ctx.click("button[type=submit]");
      },
    },
    {
      id: "autonomous-submit",
      description: "Choose fully autonomous; it is sent with the task and the picker resets.",
      props: { onCreate: record },
      act: async (ctx) => {
        await ctx.type("#task-title", "Tidy spacing");
        await ctx.click('input[value="autonomous"]');
        await ctx.click("button[type=submit]");
      },
    },
    {
      id: "whitespace-submit",
      probe: true,
      description: "Probe: a whitespace-only title can't be submitted.",
      props: { onCreate: record },
      act: async (ctx) => {
        await ctx.type("#task-title", "   ");
        await ctx.click("button[type=submit]");
      },
    },
    {
      id: "server-error",
      probe: true,
      description: "Probe: an API error is shown as an alert.",
      props: { onCreate: record, error: "Title is required" },
    },
  ],
  invariants: [
    {
      id: "submit-disabled-iff-cannot-submit",
      description: "Add button is disabled if and only if the form can't submit",
      check: ({ root, contract }) => {
        const btn = root.querySelector<HTMLButtonElement>("button[type=submit]");
        return btn?.disabled === (contract["can-submit"] !== "true") || `disabled=${btn?.disabled} can-submit=${contract["can-submit"]}`;
      },
    },
    {
      id: "submitted-trimmed-and-cleared",
      description: "Submitting sends the trimmed title once and clears the form",
      onlyFixtures: ["submit"],
      check: ({ root }) => {
        const title = root.querySelector<HTMLInputElement>("#task-title")?.value;
        return (created.length === 1 && created[0]?.title === "Add dark mode" && created[0]?.description === "Respect prefers-color-scheme" && title === "") ||
          `created=${JSON.stringify(created)} title="${title}"`;
      },
    },
    {
      id: "autonomy-sent-and-reset",
      description: "The chosen autonomy is submitted, then the picker resets to supervised",
      onlyFixtures: ["autonomous-submit"],
      check: ({ contract }) => (created[0]?.autonomy === "autonomous" && contract.autonomy === "supervised") || `created=${JSON.stringify(created)} now=${contract.autonomy}`,
    },
    {
      id: "default-supervised",
      description: "Tasks default to supervised",
      onlyFixtures: ["submit"],
      check: () => created[0]?.autonomy === "supervised" || `autonomy=${created[0]?.autonomy}`,
    },
    {
      id: "whitespace-not-submitted",
      description: "Whitespace-only title is never sent",
      onlyFixtures: ["whitespace-submit"],
      check: () => created.length === 0 || `created=${JSON.stringify(created)}`,
    },
    {
      id: "error-shown-iff-error",
      description: "An alert is shown if and only if there's an error",
      check: ({ root, props }) => (root.querySelector("[role=alert]")?.textContent ?? null) === (props.error ?? null),
    },
  ],
});
