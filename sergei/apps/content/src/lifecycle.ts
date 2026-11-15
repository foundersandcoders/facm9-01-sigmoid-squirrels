/**
 * The content lifecycle: the stages an item moves through and which stage may follow which.
 * Ingest puts every new item in "received". Every stage change in the store asks `decideMove` first.
 * Pure: no imports, no clock.
 */
export const STAGES = ["received", "checked", "staged", "scheduled", "published", "rejected", "withdrawn"] as const;
export type Stage = (typeof STAGES)[number];

export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}

export type MoveDecision = { ok: true } | { ok: false; message: string };

// "received" is reachable from every stage but "withdrawn", because a changed resend goes back
// through the editorial checks. A withdrawn item stays withdrawn.
const MOVES: Record<Stage, readonly Stage[]> = {
  received: ["checked", "rejected"],
  checked: ["staged", "received"],
  staged: ["scheduled", "withdrawn", "received"],
  scheduled: ["published", "staged", "withdrawn", "received"],
  published: ["withdrawn", "received"],
  rejected: ["received"],
  withdrawn: [],
};

/** Never throws for two valid stages. A refusal's message names both. */
export function decideMove(from: Stage, to: Stage): MoveDecision {
  if (MOVES[from].includes(to)) return { ok: true };
  return { ok: false, message: `Cannot move from ${from} to ${to}` };
}
