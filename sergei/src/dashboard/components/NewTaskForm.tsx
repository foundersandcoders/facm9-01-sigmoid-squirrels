import { useState, type FormEvent } from "react";
import type { CreateTaskInput } from "../../../shared/api";
import { verifyAttrs } from "../../verify/core/contract";

export interface NewTaskFormProps {
  onCreate: (input: CreateTaskInput) => Promise<void> | void;
  /** Error from the last create attempt, e.g. the API rejected it. */
  error?: string | null;
}

export function NewTaskForm({ onCreate, error }: NewTaskFormProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [ticketKey, setTicketKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const canSubmit = title.trim().length > 0 && !submitting;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const ticket = ticketKey.trim();
      await onCreate({ title: title.trim(), description: description.trim(), ...(ticket ? { ticketKey: ticket } : {}) });
      setTitle("");
      setDescription("");
      setTicketKey("");
    } catch {
      // The parent surfaces the error via the `error` prop; keep the user's input.
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="new-task" onSubmit={submit} {...verifyAttrs({ unit: "NewTaskForm", "can-submit": canSubmit, submitting, "has-error": Boolean(error) })}>
      <h2>New task</h2>
      <label htmlFor="task-title">Title</label>
      <input id="task-title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What should the factory build?" />
      <label htmlFor="task-description">Details (optional)</label>
      <textarea id="task-description" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Context, links, acceptance criteria…" />
      <label htmlFor="task-ticket">Ticket (optional)</label>
      <input id="task-ticket" type="text" value={ticketKey} onChange={(e) => setTicketKey(e.target.value)} placeholder="e.g. #12" />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="submit" disabled={!canSubmit}>
        {submitting ? "Adding…" : "Add task"}
      </button>
    </form>
  );
}
