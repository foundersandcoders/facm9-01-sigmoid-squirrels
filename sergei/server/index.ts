/**
 * Starts the factory API. Env: FACTORY_DB (default data/factory.duckdb), FACTORY_ARTIFACTS (default artifacts),
 * API_PORT (default 8787), FACTORY_TEST_COMMAND (default: pnpm exec playwright test).
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { RiskPolicy } from "../shared/risk";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { createEffects } from "./effects";
import { Orchestrator } from "./orchestrator";
import { ghTracker, Planner } from "./planning/pm";
import { Conductor } from "./conductor";
import { FactoryDb } from "./db";
import { TestRunner } from "./runner";

const dbPath = process.env.FACTORY_DB ?? "data/factory.duckdb";
const artifactDir = process.env.FACTORY_ARTIFACTS ?? "artifacts";
const port = Number(process.env.API_PORT ?? 8787);

if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
const db = await FactoryDb.open(dbPath);
const interrupted = await db.failInterruptedRuns();
if (interrupted > 0) console.log(`marked ${interrupted} interrupted test run(s) as errors`);
// FACTORY_TEST_COMMAND overrides the suite command (space-separated), e.g. for a fake runner in tests.
const command = process.env.FACTORY_TEST_COMMAND?.split(" ").filter(Boolean);
const runner = new TestRunner(db, { artifactRoot: artifactDir, command });
const policyFile = process.env.FACTORY_POLICY ?? "factory.policy.json";
// Fail fast on an invalid policy: a typo must never silently loosen what needs a human.
const policy = existsSync(policyFile) ? RiskPolicy.parse(JSON.parse(readFileSync(policyFile, "utf8"))) : undefined;

// The orchestrator: on by default, the loop paused until started (dashboard switch or `factory start`).
// It needs the risk policy, because the merge policy depends on it.
let orchestrator: Orchestrator | undefined;
let planner: Planner | undefined;
const config = loadConfig();
if (config.enabled && policy) {
  const effects = createEffects(config.effects);
  orchestrator = new Orchestrator(db, effects, { ...config.orchestrator, policy, baseBranch: config.effects.base });
  planner = new Planner(db, effects, ghTracker(config.effects.repo), {
    projectDir: config.effects.projectDir,
    base: config.effects.base,
    maxAttempts: config.orchestrator.maxAttempts,
    artifactRoot: config.orchestrator.artifactRoot,
    dryRun: process.env.FACTORY_DRY_RUN_PLAN === "1",
  });
  // Optional reference agents, off by default: an external PM / orchestrator drives the factory through the CLI
  // (docs/INTERFACE.md). FACTORY_INTAKE_POLL_MS turns on intake polling, FACTORY_CONDUCTOR_MS the built-in conductor.
  const intake = planner;
  const loop = orchestrator;
  const intakeMs = Number(process.env.FACTORY_INTAKE_POLL_MS ?? 0);
  if (intakeMs > 0) {
    setInterval(() => {
      if (loop.running) intake.pollIntake().catch((error: unknown) => console.error("[factory] intake poll failed:", error));
    }, intakeMs).unref();
  }
  const conductorMs = Number(process.env.FACTORY_CONDUCTOR_MS ?? 0);
  if (conductorMs > 0) {
    const conductor = new Conductor(db, effects, { cwd: process.cwd(), artifactRoot: config.orchestrator.artifactRoot, apiUrl: `http://127.0.0.1:${port}` });
    setInterval(() => {
      if (loop.running) conductor.run().catch((error: unknown) => console.error("[factory] conductor failed:", error));
    }, conductorMs).unref();
  }
  // Restart safety (v2 §5.5): an environment lease left by a stopped server is freed, and its process group stopped.
  const lease = await db.getLease("env");
  if (lease) {
    if (lease.pid) await effects.env.stop(lease.pid);
    await db.releaseLease("env");
    console.log(`freed a stale environment lease (task ${lease.taskId ?? "-"}, pid ${lease.pid ?? "-"})`);
  }
  if (config.autostart) orchestrator.start();
  console.log(
    `orchestrator ${orchestrator.running ? "running" : "paused"}: base ${config.effects.remote}/${config.effects.base}, project ${config.effects.projectDir || "."}, home ${config.effects.home}`,
  );
} else if (config.enabled) {
  console.log("orchestrator off: no risk policy loaded (FACTORY_POLICY)");
}
const app = createApp(db, { runner, policy, orchestrator, planner });
app.use("/artifacts/*", serveStatic({ root: artifactDir, rewriteRequestPath: (p) => p.replace(/^\/artifacts/, "") }));

// Loopback only: the API has no auth of its own; reach it through the Vite proxy.
serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => console.log(`factory API on http://127.0.0.1:${port} (db: ${dbPath}, artifacts: ${artifactDir})`));
