/**
 * Creates a demo task waiting for merge approval, with every PNG in <FACTORY_ARTIFACTS>/screenshots attached.
 * Stand-in for the orchestrator until it exists. Usage: pnpm factory:seed [--reset]
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { FactoryDb } from "./db";

const dbPath = process.env.FACTORY_DB ?? "data/factory.duckdb";
const artifactDir = process.env.FACTORY_ARTIFACTS ?? "artifacts";

if (process.argv.includes("--reset")) {
  for (const f of [dbPath, `${dbPath}.wal`]) rmSync(f, { force: true });
}

mkdirSync(dirname(dbPath), { recursive: true });
const db = await FactoryDb.open(dbPath);
const task = await db.createTask(
  { title: "Demo: verify the task board", description: "Seeded task with screenshots from the last browser run.", autonomy: "signoff" },
  "awaiting_merge_approval",
);
const shotsDir = join(artifactDir, "screenshots");
const shots = existsSync(shotsDir) ? readdirSync(shotsDir).filter((f) => f.endsWith(".png")).sort() : [];
for (const file of shots) {
  await db.addArtifact(task.id, { kind: "screenshot", path: `screenshots/${file}`, label: file.replace(/\.png$/, "") });
}
await db.createTask({ title: "Add a learnings page to the dashboard", description: "" });
await db.createTask({ title: "Tidy dashboard spacing", description: "Small CSS-only change.", autonomy: "autonomous" }, "implementing");
db.close();
console.log(`seeded task ${task.id} with ${shots.length} screenshot(s) into ${dbPath}`);
