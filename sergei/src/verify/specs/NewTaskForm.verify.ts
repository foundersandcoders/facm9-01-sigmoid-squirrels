import { createElement } from "react";
import { z } from "zod";
import { NewTaskForm, type NewTaskFormProps } from "../../dashboard/components/NewTaskForm";
import { registerUnit } from "../core/registry";

/** Records what the form submitted, so invariants can check it. */
const created: Array<{ title: string; description?: string; ticketKey?: string; phaseModels?: unknown }> = [];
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
      id: "with-ticket",
      description: "Give a ticket; it is sent trimmed with the task, then the form resets.",
      props: { onCreate: record },
      act: async (ctx) => {
        await ctx.type("#task-title", "Tidy spacing");
        await ctx.type("#task-ticket", "  #12  ");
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
      id: "whitespace-ticket",
      probe: true,
      description: "Probe: a whitespace-only ticket is left out rather than sent as an empty key.",
      props: { onCreate: record },
      act: async (ctx) => {
        await ctx.type("#task-title", "Fix typo");
        await ctx.type("#task-ticket", "   ");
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
      id: "ticket-sent-and-reset",
      description: "The trimmed ticket is submitted with the task, then the ticket field clears",
      onlyFixtures: ["with-ticket"],
      check: ({ root }) => {
        const ticket = root.querySelector<HTMLInputElement>("#task-ticket")?.value;
        return (created.length === 1 && created[0]?.ticketKey === "#12" && ticket === "") || `created=${JSON.stringify(created)} ticket="${ticket}"`;
      },
    },
    {
      id: "no-ticket-no-overrides",
      description: "No ticket key and no model overrides are sent when none are given (overrides are set on the task page)",
      onlyFixtures: ["submit", "whitespace-ticket"],
      check: () => (created.length === 1 && !("ticketKey" in (created[0] ?? {})) && !("phaseModels" in (created[0] ?? {}))) || `created=${JSON.stringify(created)}`,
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
