// The stages an item moves through in the content store. Ingest puts every item in "received".
export const STAGES = ["received", "checked", "staged", "scheduled", "published", "rejected", "withdrawn"] as const;
export type Stage = (typeof STAGES)[number];

export function isStage(value: string): value is Stage {
  return (STAGES as readonly string[]).includes(value);
}
