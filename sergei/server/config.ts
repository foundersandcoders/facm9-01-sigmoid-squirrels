/**
 * Factory configuration from the environment (BUILD-SPEC v2 §20, adapted). Every value has a default that
 * works from this project folder; docs/AUTONOMOUS-OPERATION.md lists them.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { EffectsConfig } from "./effects";
import type { OrchestratorConfig } from "./orchestrator";

type Env = Record<string, string | undefined>;

const words = (value: string | undefined, fallback: string[]): string[] => (value?.trim() ? value.trim().split(/\s+/) : fallback);
const num = (value: string | undefined, fallback: number): number => (value && Number.isFinite(Number(value)) ? Number(value) : fallback);

export interface FactoryConfig {
  enabled: boolean;
  autostart: boolean;
  effects: EffectsConfig;
  orchestrator: Omit<OrchestratorConfig, "policy">;
}

export function loadConfig(env: Env = process.env, cwd = process.cwd()): FactoryConfig {
  const repo = env.FACTORY_REPO ?? execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
  const home = resolve(env.FACTORY_HOME ?? join(homedir(), ".factory", basename(repo)));
  const browserLibs = env.FACTORY_BROWSER_LIBS ?? join(homedir(), ".local/share/factory/chromium-libs");
  const libPath = [join(browserLibs, "usr/lib/x86_64-linux-gnu"), join(browserLibs, "lib/x86_64-linux-gnu")].filter(existsSync).join(":");
  // The browser tool server starts outside the repository (v2 lesson 30), with a pinned version.
  const mcp = env.FACTORY_PLAYWRIGHT_MCP;
  const browserMcp = mcp
    ? {
        command: "sh",
        args: ["-c", `cd ${JSON.stringify(home)} && exec npx -y ${mcp} --headless --isolated --ignore-https-errors`],
        ...(libPath ? { env: { LD_LIBRARY_PATH: libPath } } : {}),
      }
    : undefined;

  return {
    enabled: env.FACTORY_ORCHESTRATOR !== "0",
    autostart: env.FACTORY_AUTOSTART === "1",
    effects: {
      repo,
      projectDir: env.FACTORY_PROJECT_DIR ?? relative(repo, cwd),
      remote: env.FACTORY_REMOTE ?? "origin",
      base: env.FACTORY_BASE ?? "factory/main",
      home,
      claudeCommand: words(env.FACTORY_CLAUDE_COMMAND, ["claude"]),
      installCommand: words(env.FACTORY_INSTALL, ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"]),
      syncCommand: words(env.FACTORY_SYNC, ["pnpm", "install", "--no-frozen-lockfile", "--prefer-offline"]),
      lintCommand: words(env.FACTORY_LINT, ["pnpm", "exec", "oxlint", "--deny-warnings"]),
      typecheckCommand: words(env.FACTORY_TYPECHECK, ["pnpm", "exec", "tsc", "--noEmit", "--pretty", "false"]),
      testCommand: words(env.FACTORY_TEST, ["pnpm", "exec", "vitest", "run"]),
      env: {
        start: env.FACTORY_ENV_START ? words(env.FACTORY_ENV_START, []) : null,
        healthUrls: (env.FACTORY_ENV_HEALTH ?? "").split(",").map((u) => u.trim()).filter(Boolean),
        logLines: 60,
      },
    },
    orchestrator: {
      artifactRoot: resolve(cwd, env.FACTORY_ARTIFACTS ?? "artifacts"),
      maxAttempts: num(env.FACTORY_MAX_ATTEMPTS, 3),
      guardScript: fileURLToPath(new URL("./guard.mjs", import.meta.url)),
      envStartTimeoutMs: num(env.FACTORY_ENV_START_TIMEOUT_MS, 300_000),
      browserBaseUrl: env.FACTORY_BROWSER_URL ?? "http://localhost:4321",
      browserMcp,
      mergeCooloffMs: num(env.FACTORY_MERGE_COOLOFF_MS, 10 * 60_000),
      // Until the factory has earned trust it stops before merging (v2 §17 step 8). FACTORY_DRY_RUN_MERGE=0 turns merging on.
      dryRunMerge: env.FACTORY_DRY_RUN_MERGE !== "0",
      tickMs: num(env.FACTORY_TICK_MS, 5000),
    },
  };
}
