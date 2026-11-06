import { createElement } from "react";
import { z } from "zod";
import type { FeedbackInput } from "../../../shared/api";
import { TaskStatusSchema } from "../../../shared/api";
import { FeedbackPanel, type FeedbackPanelProps } from "../../dashboard/components/FeedbackPanel";
import { registerUnit } from "../core/registry";
import { shots } from "./fixtures";

const sent: FeedbackInput[] = [];
const record: FeedbackPanelProps["onSubmit"] = (input) => {
  sent.push(input);
};
const awaiting = { status: "awaiting_merge_approval", artifacts: shots, onSubmit: record } as const;

registerUnit<FeedbackPanelProps>({
  id: "FeedbackPanel",
  title: "FeedbackPanel",
  description: "Approve, request changes, or comment on a task, optionally about a specific screenshot.",
  kind: "component",
  render: (props) => {
    sent.length = 0;
    return createElement(FeedbackPanel, props);
  },
  propsSchema: z.object({
    status: TaskStatusSchema,
    artifacts: z.array(z.object({ id: z.string(), kind: z.string() }).loose()),
    selectedArtifactId: z.string().nullish(),
    onSubmit: z.function(),
    error: z.string().nullish(),
  }),
  fixtures: [
    { id: "awaiting", description: "Waiting on a human: Approve is enabled, Request changes needs a comment.", props: awaiting },
    {
      id: "request-changes",
      description: "Type a comment about a screenshot and request changes.",
      props: { ...awaiting, selectedArtifactId: "s2" },
      act: async (ctx) => {
        await ctx.type("#feedback-comment", "  Button overlaps the title  ");
        await ctx.click(".request-changes");
      },
    },
    {
      id: "not-awaiting",
      probe: true,
      description: "Probe: a task mid-pipeline offers Comment only, never Approve.",
      props: { ...awaiting, status: "implementing" },
    },
    {
      id: "whitespace-comment",
      probe: true,
      description: "Probe: a whitespace-only comment can't request changes.",
      props: awaiting,
      act: (ctx) => ctx.type("#feedback-comment", "   "),
    },
    {
      id: "no-screenshots",
      probe: true,
      description: "Probe: no screenshot picker when there are no screenshots.",
      props: { ...awaiting, artifacts: [] },
    },
    { id: "server-error", probe: true, description: "Probe: an API error is shown as an alert.", props: { ...awaiting, error: "Can't approve a task that is done" } },
  ],
  invariants: [
    {
      id: "decisions-iff-awaiting",
      description: "Approve and Request changes appear if and only if the task awaits a human",
      check: ({ root, contract }) => {
        const shown = root.querySelector(".approve") !== null && root.querySelector(".request-changes") !== null;
        return shown === (contract.awaiting === "true") || `shown=${shown} awaiting=${contract.awaiting}`;
      },
    },
    {
      id: "comment-required",
      description: "Request changes and Comment are disabled if and only if the comment is blank",
      check: ({ root, contract }) => {
        const blank = contract["has-comment"] !== "true";
        const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>(".request-changes, .comment"));
        return buttons.every((b) => b.disabled === blank) || `blank=${blank} disabled=${buttons.map((b) => b.disabled)}`;
      },
    },
    {
      id: "picker-iff-screenshots",
      description: "Screenshot picker shown if and only if there are screenshots",
      check: ({ root, props }) => (root.querySelector("#feedback-artifact") !== null) === props.artifacts.some((a) => a.kind === "screenshot"),
    },
    {
      id: "request-changes-sent",
      description: "Sends trimmed comment with the selected screenshot, then clears",
      onlyFixtures: ["request-changes"],
      check: ({ root }) => {
        const [s] = sent;
        const value = root.querySelector<HTMLTextAreaElement>("#feedback-comment")?.value;
        return (sent.length === 1 && s?.decision === "request_changes" && s.comment === "Button overlaps the title" && s.artifactId === "s2" && value === "") ||
          `sent=${JSON.stringify(sent)} value="${value}"`;
      },
    },
    {
      id: "error-shown-iff-error",
      description: "An alert is shown if and only if there's an error",
      check: ({ root, props }) => (root.querySelector("[role=alert]")?.textContent ?? null) === (props.error ?? null),
    },
  ],
});
