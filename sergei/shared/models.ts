/**
 * Which model runs each phase of a task. A task picks a level; single phases can be overridden per task.
 * Each level names a planning model (scoping, design, the decider: judgement-heavy, little context) and a
 * building model (tests, implement, review, browser check, PR text, retro: context-heavy). BUILD-SPEC v2 §5.6.
 */
import { z } from "zod";

export const PHASES = ["scoping", "design", "test_writing", "implementing", "reviewing", "browser_check", "pr", "decider", "retro"] as const;
export type Phase = (typeof PHASES)[number];

export const MODEL_LEVELS = ["fast", "balanced", "deep"] as const;
export type ModelLevel = (typeof MODEL_LEVELS)[number];

export const MODELS = {
  fable: "claude-fable-5-2",
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
} as const;

export const PLANNING_PHASES: ReadonlySet<Phase> = new Set(["scoping", "design", "decider"]);

export const LEVEL_INFO: Record<ModelLevel, { label: string; summary: string; planning: string; building: string }> = {
  fast: { label: "Fast", summary: "Cheapest. Small, well-described tasks", planning: MODELS.sonnet, building: MODELS.haiku },
  balanced: { label: "Balanced", summary: "Routine tasks", planning: MODELS.opus, building: MODELS.sonnet },
  deep: { label: "Deep", summary: "The default: Fable plans, Opus builds", planning: MODELS.fable, building: MODELS.opus },
};

export const DEFAULT_MODEL_LEVEL: ModelLevel = "deep";

export const ModelId = z.string().regex(/^claude-[a-z0-9.-]+$/, 'Model must be a Claude model id, e.g. "claude-sonnet-5-5"');
export const ModelLevelSchema = z.enum(MODEL_LEVELS);
export const PhaseModels = z.partialRecord(z.enum(PHASES), ModelId);
export type PhaseModels = z.infer<typeof PhaseModels>;

export function modelFor(phase: Phase, level: ModelLevel, overrides: PhaseModels = {}): string {
  const info = LEVEL_INFO[level];
  return overrides[phase] ?? (PLANNING_PHASES.has(phase) ? info.planning : info.building);
}

/** The model of every phase for a task, for display. */
export function modelPlan(level: ModelLevel, overrides: PhaseModels = {}): Record<Phase, string> {
  return Object.fromEntries(PHASES.map((p) => [p, modelFor(p, level, overrides)])) as Record<Phase, string>;
}
