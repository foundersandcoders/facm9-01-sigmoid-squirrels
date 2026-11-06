import { useCallback, useEffect, useState } from "react";
import type { CreateTaskInput, TaskSummary } from "../../../shared/api";
import { api } from "../api";
import { NewTaskForm } from "../components/NewTaskForm";
import { PipelineOverview } from "../components/PipelineOverview";
import { TaskTable } from "../components/TaskTable";

export function HomePage() {
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.listTasks().then(setTasks, (err: unknown) => setLoadError(String(err instanceof Error ? err.message : err)));
  }, []);
  useEffect(load, [load]);

  async function create(input: CreateTaskInput) {
    setCreateError(null);
    try {
      await api.createTask(input);
      load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  return (
    <div className="home">
      <NewTaskForm onCreate={create} error={createError} />
      <div>
        <h2>Tasks</h2>
        {loadError && <p role="alert" className="error">Couldn't load tasks: {loadError}. Is the API running (pnpm factory:server)?</p>}
        {tasks && <PipelineOverview tasks={tasks} />}
        {tasks ? <TaskTable tasks={tasks} /> : !loadError && <p>Loading…</p>}
      </div>
    </div>
  );
}
