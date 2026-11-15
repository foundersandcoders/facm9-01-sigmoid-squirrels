// @vitest-environment node
// The README as a person reads it: every command it names exists, every variable it lists is read
// somewhere, and the end-to-end test stays outside `pnpm test` and `pnpm verify`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const README = join(ROOT, "README.md");

const readme = (): string => readFileSync(README, "utf8");
const scripts = (): Record<string, string> =>
  (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;

const PNPM_BUILT_INS = new Set(["install", "exec"]);

const CONFIG_VARIABLES = [
  "SITE_PORT",
  "CONTENT_PORT",
  "EMDASH_URL",
  "EMDASH_TOKEN",
  "CONTENT_DB",
  "CONTENT_SLOTS",
  "REGION_CONFIG",
  "CONTENT_CYCLE_INTERVAL_MS",
  "CONTENT_URL_TIMEOUT_MS",
  "SITE_DATA_DIR",
];

/** The script names after `pnpm` (or `pnpm run`) in the text. */
function pnpmNames(text: string): string[] {
  const names = new Set<string>();
  for (const match of text.matchAll(/\bpnpm\s+(?:run\s+)?([a-z][\w:.-]*)/g)) {
    const name = match[1];
    if (name) names.add(name.replace(/[.:]+$/, ""));
  }
  return [...names];
}

/** The variable names in the first column of the README's Markdown tables. */
function tableVariables(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^\|\s*`?([A-Z][A-Z0-9_]+)`?\s*\|/.exec(line.trim());
    if (match?.[1]) names.push(match[1]);
  }
  return names;
}

const SKIP_DIRS = new Set(["node_modules", "dist", ".astro", "data", ".turbo", "coverage"]);
const SOURCE = /\.(ts|tsx|mts|mjs|js|astro)$/;
const TEST = /\.(test|e2e|integration\.test)\.(ts|tsx)$/;

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) sourceFiles(path, found);
    else if (SOURCE.test(entry) && !TEST.test(entry)) found.push(path);
  }
  return found;
}

describe("README.md", () => {
  it("exists at the repository root", () => {
    expect(existsSync(README)).toBe(true);
  });

  it("names the start command and the end-to-end test", () => {
    const text = readme();
    expect(text).toContain("pnpm platform:dev");
    expect(text).toContain("pnpm platform:e2e");
  });

  it("names only pnpm commands that are scripts of package.json or pnpm built-ins", () => {
    const known = scripts();
    const names = pnpmNames(readme());
    expect(names.length).toBeGreaterThan(0);
    const unknown = names.filter((name) => !PNPM_BUILT_INS.has(name) && !(name in known));
    expect(unknown).toEqual([]);
  });

  it("lists every configuration variable in a table", () => {
    const listed = tableVariables(readme());
    expect(listed).toEqual(expect.arrayContaining(CONFIG_VARIABLES));
  });

  it("lists only variables that some source file under apps/ reads", () => {
    const listed = tableVariables(readme());
    expect(listed.length).toBeGreaterThan(0);
    const sources = sourceFiles(join(ROOT, "apps")).map((file) => readFileSync(file, "utf8"));
    const unread = listed.filter((name) => !sources.some((text) => text.includes(name)));
    expect(unread).toEqual([]);
  });

  it("mentions the content server's default port and that CONTENT_PORT changes it", () => {
    const text = readme();
    expect(text).toContain("8788");
    expect(text).toContain("CONTENT_PORT");
  });
});

describe("package.json", () => {
  it("has the start command and the end-to-end runner", () => {
    const known = scripts();
    expect(known["platform:dev"]).toBeDefined();
    expect(known["platform:e2e"]).toBeDefined();
  });

  it("keeps the end-to-end test out of test and verify", () => {
    const known = scripts();
    expect(known.test).not.toContain("platform:e2e");
    expect(known.verify).not.toContain("platform:e2e");
    expect(known.test).not.toContain("vitest.e2e");
    expect(known.verify).not.toContain("vitest.e2e");
  });
});
