/** Who is calling the API: a person (the default) or a named agent. See docs/AUTONOMOUS-OPERATION.md §3-4. */
import { z } from "zod";
import { AUTONOMY_MODES, type Autonomy } from "./lifecycle";

export const ACTOR_HEADER = "x-factory-actor";

export const ActorSchema = z
  .string()
  .regex(/^(human|agent:[a-z0-9][a-z0-9-]{0,39})$/, 'Actor must be "human" or "agent:<name>" (lowercase letters, digits, dashes)');
export type Actor = z.infer<typeof ActorSchema>;

export function isAgent(actor: Actor): boolean {
  return actor.startsWith("agent:");
}

/** True when moving from one mode to the other gives the factory more room to act without a person. */
export function loosensAutonomy(from: Autonomy, to: Autonomy): boolean {
  return AUTONOMY_MODES.indexOf(to) > AUTONOMY_MODES.indexOf(from);
}
