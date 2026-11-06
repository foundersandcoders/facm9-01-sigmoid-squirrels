// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryDb } from "./db";

let db: FactoryDb;
beforeEach(async () => {
  db = await FactoryDb.open(":memory:");
});
afterEach(() => db.close());

describe("concurrency", () => {
  it("runs overlapping transactions one at a time instead of interleaving them", async () => {
    const tasks = await Promise.all(Array.from({ length: 25 }, (_, i) => db.createTask({ title: `t${i}`, description: "" }, "awaiting_merge_approval")));
    // Interleave writes and reads on the same tasks.
    await Promise.all(
      tasks.flatMap((t, i) => [
        db.addArtifact(t.id, { kind: "screenshot", path: `screenshots/${i}.png`, label: "" }),
        db.recordFeedback(t, { decision: "request_changes", comment: `fix ${i}`, artifactId: null }, "implementing"),
        db.listTasks(),
      ]),
    );
    const list = await db.listTasks();
    expect(list).toHaveLength(25);
    expect(list.every((t) => t.status === "implementing" && t.screenshotCount === 1)).toBe(true);
    expect(await db.listLearnings()).toHaveLength(25);
  });

  it("rolls back a failed transaction without blocking later ones", async () => {
    const task = await db.createTask({ title: "x", description: "" });
    // artifact_id is a VARCHAR; an object can't be bound, so this transaction fails mid-way.
    await expect(db.recordFeedback(task, { decision: "comment", comment: "c", artifactId: {} as unknown as string }, task.status)).rejects.toThrow("Cannot create values of type ANY");
    expect((await db.getTaskDetail(task.id))?.feedback).toEqual([]);
    await db.recordFeedback(task, { decision: "comment", comment: "ok", artifactId: null }, task.status);
    expect((await db.getTaskDetail(task.id))?.feedback).toHaveLength(1);
  });
});

describe("test runs", () => {
  it("marks runs interrupted by a restart as errors", async () => {
    const run = await db.createRun(null);
    expect(await db.failInterruptedRuns()).toBe(1);
    expect((await db.getRun(run.id))?.status).toBe("error");
  });
});
