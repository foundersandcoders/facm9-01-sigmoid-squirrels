import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { effectiveAutonomy, humanGates, pipelineFor, pipelinePosition } from "./lifecycle";
import { classifyRisk, matchesGlob, RiskPolicy, type FileChange } from "./risk";

const policy = RiskPolicy.parse(JSON.parse(readFileSync("factory.policy.json", "utf8")));
const mod = (path: string, lines = 10): FileChange => ({ path, status: "modified", added: lines, removed: 0 });

describe("matchesGlob", () => {
  it.each([
    ["src/auth/login.ts", "**/auth/**", true],
    ["auth/x.ts", "**/auth/**", true],
    ["src/author.ts", "**/auth/**", false],
    ["e2e/a/b.spec.ts", "e2e/**", true],
    ["server/app.test.ts", "**/*.test.ts", true],
    ["server/app.ts", "**/*.test.ts", false],
    ["apps/web/.env.local", "**/.env*", true],
    ["package.json", "package.json", true],
    ["apps/package.json", "package.json", false],
    ["./package.json", "package.json", true],
    ["a.b", "a?b", true],
    ["a/b", "a?b", false],
  ])("%s vs %s → %s", (path, glob, expected) => {
    expect(matchesGlob(path, glob)).toBe(expected);
  });
});

describe("classifyRisk with the project policy", () => {
  it("is low for a small UI change", () => {
    expect(classifyRisk([mod("src/dashboard/components/TaskTable.tsx"), mod("src/styles.css")], policy)).toEqual({ level: "low", reasons: [] });
  });

  it("is high when the change touches what judges it", () => {
    const r = classifyRisk([mod("src/dashboard/components/TaskTable.tsx"), mod("src/verify/specs/TaskTable.verify.ts")], policy);
    expect(r.level).toBe("high");
    expect(r.reasons).toEqual(["Changes the verification framework or specs: src/verify/specs/TaskTable.verify.ts"]);
  });

  it.each(["package.json", "factory.policy.json", "server/basic-auth.ts", "src/auth/session.ts", ".github/workflows/ci.yml"])(
    "is high when %s changes",
    (path) => {
      expect(classifyRisk([mod(path)], policy).level).toBe("high");
    },
  );

  it("is high when tests are deleted or the change is too big", () => {
    expect(classifyRisk([{ path: "src/x.spec.tsx", status: "deleted", added: 0, removed: 5 }], policy).reasons).toContain("Deletes tests: src/x.spec.tsx");
    expect(classifyRisk([mod("src/a.ts", 401)], policy).reasons).toEqual(["Changes 401 lines (limit 400)"]);
    expect(classifyRisk(Array.from({ length: 21 }, (_, i) => mod(`src/f${i}.ts`, 1)), policy).reasons).toEqual(["Changes 21 files (limit 20)"]);
  });
});

describe("autonomy modes", () => {
  it("define which human gates apply", () => {
    expect([...humanGates("supervised")]).toEqual(["awaiting_scope_approval", "awaiting_merge_approval"]);
    expect([...humanGates("signoff")]).toEqual(["awaiting_merge_approval"]);
    expect([...humanGates("autonomous")]).toEqual([]);
  });

  it("fall back to a sign-off when an autonomous change is high risk", () => {
    expect(effectiveAutonomy("autonomous", "high")).toBe("signoff");
    expect(effectiveAutonomy("autonomous", "low")).toBe("autonomous");
    expect(effectiveAutonomy("supervised", "low")).toBe("supervised");
  });

  it("shape the pipeline each task sees", () => {
    expect(pipelineFor("supervised")).toHaveLength(12);
    expect(pipelineFor("signoff").map((s) => s.label)).toContain("Sign-off");
    expect(pipelineFor("signoff").map((s) => s.status)).not.toContain("awaiting_scope_approval");
    expect(pipelineFor("autonomous").filter((s) => s.actor === "human")).toEqual([]);
    expect(pipelinePosition("browser_verifying", "autonomous").next?.status).toBe("merge_queue");
    expect(pipelinePosition("browser_verifying", "signoff").next?.label).toBe("Sign-off");
  });

  it("still show a skipped gate if the task is sitting in it (mode changed mid-flight)", () => {
    const pos = pipelinePosition("awaiting_scope_approval", "autonomous");
    expect(pos.index).toBeGreaterThan(-1);
    expect(pos.stage.status).toBe("awaiting_scope_approval");
  });
});
