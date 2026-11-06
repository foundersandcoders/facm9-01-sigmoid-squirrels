import { useCallback, useEffect, useState } from "react";
import type { FeedbackInput, TaskDetail } from "../../../shared/api";
import { api } from "../api";
import { AUTONOMY_INFO, type Autonomy } from "../../../shared/lifecycle";
import type { RiskPolicy } from "../../../shared/risk";
import { AutonomyPicker } from "../components/AutonomyPicker";
import { FeedbackPanel } from "../components/FeedbackPanel";
import { PipelineProgress } from "../components/PipelineProgress";
import { ScreenshotGallery } from "../components/ScreenshotGallery";
import { StatusBadge } from "../components/StatusBadge";

const DECISION_LABEL = { approve: "Approved", request_changes: "Requested changes", comment: "Commented" } as const;

export function TaskPage({ id }: { id: string }) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [policy, setPolicy] = useState<RiskPolicy | null>(null);
  const [autonomyError, setAutonomyError] = useState<string | null>(null);
  const [savingAutonomy, setSavingAutonomy] = useState(false);
  /** Shown immediately on click; cleared once saved (or rolled back on error). */
  const [pendingAutonomy, setPendingAutonomy] = useState<Autonomy | null>(null);

  useEffect(() => {
    api.getPolicy().then(setPolicy, () => setPolicy(null));
  }, []);

  async function changeAutonomy(autonomy: Autonomy) {
    setPendingAutonomy(autonomy);
    setSavingAutonomy(true);
    setAutonomyError(null);
    try {
      const updated = await api.setAutonomy(id, autonomy);
      setDetail((d) => (d ? { ...d, task: updated } : d));
      load(); // refresh history
    } catch (err) {
      setAutonomyError(`Couldn't change autonomy: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPendingAutonomy(null);
      setSavingAutonomy(false);
    }
  }
  const [startingRun, setStartingRun] = useState(false);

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

  const load = useCallback(() => {
    api.getTask(id).then(setDetail, (err: unknown) => setLoadError(err instanceof Error ? err.message : String(err)));
  }, [id]);
  useEffect(load, [load]);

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

  const { task, artifacts, feedback, events } = detail;
  const autonomy = pendingAutonomy ?? task.autonomy;
  const artifactLabel = (artifactId: string | null) => artifacts.find((a) => a.id === artifactId)?.label;

  return (
    <article className="task-page">
      <a href="/">← All tasks</a>
      <header>
        <h1>{task.title}</h1>
        <StatusBadge status={task.status} />
        <button type="button" className="run-tests" onClick={runTests} disabled={startingRun}>
          {startingRun ? "Starting…" : "▶ Run browser tests"}
        </button>
      </header>
      {runError && <p role="alert" className="error">{runError}</p>}
      <PipelineProgress status={task.status} autonomy={autonomy} />
      {task.description && <p className="task-page__description">{task.description}</p>}
      <div className="task-page__body">
        <ScreenshotGallery artifacts={artifacts} selectedId={selected} onSelect={setSelected} />
        <aside>
          <section className="autonomy-panel">
            <AutonomyPicker value={autonomy} onChange={changeAutonomy} disabled={savingAutonomy || task.status === "done"} name="task-autonomy" alwaysHuman={policy?.alwaysHuman} />
            {autonomyError && <p role="alert" className="error">{autonomyError}</p>}
          </section>
          <FeedbackPanel status={task.status} artifacts={artifacts} selectedArtifactId={selected} onSubmit={sendFeedback} error={feedbackError} />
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
                .filter((e) => e.type === "status_changed" || e.type === "autonomy_changed")
                .map((e) => (
                  <li key={`e${e.id}`} className="history__event" data-type={e.type}>
                    {e.type === "autonomy_changed"
                      ? `Autonomy ${AUTONOMY_INFO[e.payload.from as Autonomy]?.label ?? String(e.payload.from)} → ${AUTONOMY_INFO[e.payload.to as Autonomy]?.label ?? String(e.payload.to)}`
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
