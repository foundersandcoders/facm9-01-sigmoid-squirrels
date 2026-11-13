import { useCallback, useEffect, useState } from "react";
import type { FeedbackInput, TaskDetail } from "../../../shared/api";
import { LEVEL_INFO, type ModelLevel } from "../../../shared/models";
import { api } from "../api";
import { AgentRunList } from "../components/AgentRunList";
import { FeedbackPanel } from "../components/FeedbackPanel";
import { ModelPicker } from "../components/ModelPicker";
import { PipelineProgress } from "../components/PipelineProgress";
import { ScreenshotGallery } from "../components/ScreenshotGallery";
import { StatusBadge } from "../components/StatusBadge";
import { formatCost } from "../components/TaskTable";
import { TaskNotes } from "../components/TaskNotes";

const DECISION_LABEL = { approve: "Retried the stage", request_changes: "Requested changes", comment: "Commented" } as const;

const levelLabel = (value: unknown) => (typeof value === "string" && value in LEVEL_INFO ? LEVEL_INFO[value as ModelLevel].label : String(value));

export function TaskPage({ id }: { id: string }) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [startingRun, setStartingRun] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  /** Shown immediately on change; cleared once saved (or rolled back on error). */
  const [pendingLevel, setPendingLevel] = useState<ModelLevel | null>(null);
  const [stepping, setStepping] = useState(false);
  const [stepNote, setStepNote] = useState<string | null>(null);

  const load = useCallback(() => {
    api.getTask(id).then(setDetail, (err: unknown) => setLoadError(err instanceof Error ? err.message : String(err)));
  }, [id]);
  useEffect(load, [load]);

  async function changeLevel(modelLevel: ModelLevel) {
    setPendingLevel(modelLevel);
    setModelsError(null);
    try {
      const updated = await api.setModels(id, { modelLevel });
      setDetail((d) => (d ? { ...d, task: updated } : d));
      load(); // refresh history
    } catch (err) {
      setModelsError(`Couldn't change models: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPendingLevel(null);
    }
  }

  async function runTests() {
    setStartingRun(true);
    setRunError(null);
    try {
      const run = await api.startRun({ taskId: id });
      window.location.assign(`/runs/${encodeURIComponent(run.id)}`);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : String(err));
      setStartingRun(false);
    }
  }

  async function step() {
    setStepping(true);
    setStepNote(null);
    try {
      await api.stepTask(id);
      setStepNote("Started the next step.");
      load();
    } catch (err) {
      setStepNote(`Couldn't start the next step: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setStepping(false);
    }
  }

  async function sendFeedback(input: FeedbackInput) {
    setFeedbackError(null);
    try {
      await api.sendFeedback(id, input);
      load();
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  if (loadError) return <p role="alert" className="error">{loadError}</p>;
  if (!detail) return <p>Loading…</p>;

  const { task, agentRuns, artifacts, feedback, events } = detail;
  const level = pendingLevel ?? task.modelLevel;
  const artifactLabel = (artifactId: string | null) => artifacts.find((a) => a.id === artifactId)?.label;

  return (
    <article className="task-page">
      <a href="/">← All tasks</a>
      <header>
        <h1>
          {task.ticketKey && <span className="task-page__ticket">{task.ticketKey}</span>}
          {task.title}
        </h1>
        <StatusBadge status={task.status} />
        <button type="button" className="step" onClick={step} disabled={stepping || task.status === "done"}>
          {stepping ? "Starting…" : "Run next step"}
        </button>
        <button type="button" className="run-tests" onClick={runTests} disabled={startingRun}>
          {startingRun ? "Starting…" : "▶ Run browser tests"}
        </button>
      </header>
      <p className="task-page__facts">
        Attempts: <strong>{task.attempts}</strong> · Cost: <strong>{formatCost(task.costUsd)}</strong>
        {task.branch && (
          <>
            {" "}· Branch: <code>{task.branch}</code>
          </>
        )}
        {task.prNumber !== null && (
          <>
            {" "}· PR <strong>#{task.prNumber}</strong>
          </>
        )}
      </p>
      {runError && <p role="alert" className="error">{runError}</p>}
      {stepNote && <p className="task-page__step-note" role="status">{stepNote}</p>}
      <PipelineProgress status={task.status} needsBrowser={task.context.needsBrowser} />
      {task.description && <p className="task-page__description">{task.description}</p>}
      <TaskNotes context={task.context} />
      <div className="task-page__body">
        <div>
          <ScreenshotGallery artifacts={artifacts} selectedId={selected} onSelect={setSelected} />
          <AgentRunList runs={agentRuns} />
        </div>
        <aside>
          <FeedbackPanel status={task.status} context={task.context} artifacts={artifacts} selectedArtifactId={selected} onSubmit={sendFeedback} error={feedbackError} />
          <section className="models-panel">
            <ModelPicker level={level} phaseModels={task.phaseModels} onChange={changeLevel} disabled={pendingLevel !== null || task.status === "done"} id="task-model-level" />
            {modelsError && <p role="alert" className="error">{modelsError}</p>}
          </section>
          <section className="history">
            <h2>History</h2>
            <ol>
              {feedback.map((f) => (
                <li key={f.id} className="history__feedback" data-decision={f.decision}>
                  <strong>{DECISION_LABEL[f.decision]}</strong>
                  {f.artifactId && <> on <em>{artifactLabel(f.artifactId) ?? "a screenshot"}</em></>}
                  {f.comment && <>: “{f.comment}”</>} <time dateTime={f.createdAt}>{f.createdAt.replace("T", " ")}</time>
                </li>
              ))}
              {events
                .filter((e) => e.type === "status_changed" || e.type === "models_changed")
                .map((e) => (
                  <li key={`e${e.id}`} className="history__event" data-type={e.type}>
                    {e.type === "models_changed"
                      ? `Models ${levelLabel((e.payload.from as { modelLevel?: unknown } | undefined)?.modelLevel)} → ${levelLabel((e.payload.to as { modelLevel?: unknown } | undefined)?.modelLevel)}`
                      : `Moved ${String(e.payload.from).replaceAll("_", " ")} → ${String(e.payload.to).replaceAll("_", " ")}`}{" "}
                    <time dateTime={e.ts}>{e.ts.replace("T", " ")}</time>
                  </li>
                ))}
            </ol>
          </section>
        </aside>
      </div>
    </article>
  );
}
