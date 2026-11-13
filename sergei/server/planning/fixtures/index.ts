/**
 * Planning fixtures: the content-platform plan (the golden example, filed by hand as issues #3–#13) and the spec
 * and issues as they were filed. The spec is a snapshot, so later edits to specs/content-platform.md do not break
 * the golden tests.
 */
import { readFileSync } from "node:fs";
import { PlanOutput } from "../plan";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

export const contentPlatformSpec = read("./content-platform.spec.md");

/** A fresh copy each call, so tests can break it. */
export function contentPlatformPlan(): PlanOutput {
  return PlanOutput.parse(JSON.parse(read("./content-platform.plan.json")));
}

export interface GoldenIssue {
  number: number;
  title: string;
  labels: string[];
  body: string;
}

/** Issues #3 (the spec) to #13 as filed on GitHub. */
export function contentPlatformIssues(): GoldenIssue[] {
  return JSON.parse(read("./content-platform.issues.json")) as GoldenIssue[];
}
