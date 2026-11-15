// @vitest-environment node
// The content lifecycle: which stage may follow which (C1 to C4).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decideMove, STAGES, type Stage } from "./lifecycle";

const ALLOWED: ReadonlyArray<readonly [Stage, Stage]> = [
  ["received", "checked"],
  ["received", "rejected"],
  ["checked", "staged"],
  ["checked", "received"],
  ["staged", "scheduled"],
  ["staged", "withdrawn"],
  ["staged", "received"],
  ["scheduled", "published"],
  ["scheduled", "staged"],
  ["scheduled", "withdrawn"],
  ["scheduled", "received"],
  ["published", "withdrawn"],
  ["published", "received"],
  ["rejected", "received"],
];

const allowedSet = new Set(ALLOWED.map(([from, to]) => `${from}>${to}`));
const STAGE_LIST: readonly Stage[] = STAGES;
const PAIRS: Array<[Stage, Stage, boolean]> = STAGE_LIST.flatMap((from: Stage) =>
  STAGE_LIST.map((to: Stage): [Stage, Stage, boolean] => [from, to, allowedSet.has(`${from}>${to}`)]),
);

describe("the stages", () => {
  it("are the seven stages in order", () => {
    expect([...STAGES]).toEqual(["received", "checked", "staged", "scheduled", "published", "rejected", "withdrawn"]);
  });
});

describe("decideMove over every pair (C2)", () => {
  it("covers 49 pairs of which 14 are allowed", () => {
    expect(PAIRS).toHaveLength(49);
    expect(PAIRS.filter(([, , allowed]) => allowed)).toHaveLength(14);
  });

  it.each(PAIRS)("%s to %s allowed: %s", (from, to, allowed) => {
    expect(decideMove(from, to).ok).toBe(allowed);
  });
});

describe("refusals (C3)", () => {
  it("names both stages in a refusal", () => {
    const decision = decideMove("rejected", "published");
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(typeof decision.message).toBe("string");
    expect(decision.message).toContain("rejected");
    expect(decision.message).toContain("published");
  });

  it.each<Stage>([...STAGES])("refuses %s to itself", (stage) => {
    expect(decideMove(stage, stage)).toMatchObject({ ok: false });
  });

  it("answers ok true with no message for an allowed move", () => {
    expect(decideMove("received", "checked")).toEqual({ ok: true });
  });
});

describe("guards by name (C4)", () => {
  it.each<Stage>(["staged", "scheduled", "published"])("refuses rejected to %s", (to) => {
    expect(decideMove("rejected", to).ok).toBe(false);
  });

  it("allows published only from scheduled", () => {
    const from = STAGE_LIST.filter((stage: Stage) => decideMove(stage, "published").ok);
    expect(from).toEqual(["scheduled"]);
  });

  it("allows nothing from withdrawn", () => {
    expect(STAGE_LIST.filter((to: Stage) => decideMove("withdrawn", to).ok)).toEqual([]);
  });
});

describe("purity (C1)", () => {
  it("imports nothing and reads no clock", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "lifecycle.ts"), "utf8");
    expect(source).not.toMatch(/^\s*import\b/m);
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toContain("Date");
  });
});
