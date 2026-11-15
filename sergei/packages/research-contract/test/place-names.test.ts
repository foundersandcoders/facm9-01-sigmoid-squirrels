// @vitest-environment node
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { demoRegion } from "../fixtures/index";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

function contractFiles(): Array<{ name: string; text: string }> {
  const paths = [
    ...walk(join(packageRoot, "src")),
    ...walk(join(packageRoot, "scripts")),
    ...walk(join(packageRoot, "schema")),
    join(packageRoot, "package.json"),
  ].filter((path) => existsSync(path));
  return paths.map((path) => ({
    name: relative(packageRoot, path).split("\\").join("/"),
    text: readFileSync(path, "utf8"),
  }));
}

function placeWords(): string[] {
  const region = demoRegion();
  const city = region.timeZone.split("/").pop() ?? "";
  return [region.name, region.slug, region.timeZone, city, city.replace(/_/g, " ")]
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
}

describe("no place in contract code (C17)", () => {
  it("scans the contract's source, scripts, schema and manifest", () => {
    const names = contractFiles().map((file) => file.name);
    expect(names).toEqual(expect.arrayContaining(["src/index.ts", "package.json", "schema/research-contract.schema.json"]));
  });

  it.each(contractFiles())("$name names no part of the demo region", ({ text }) => {
    const lower = text.toLowerCase();
    for (const word of placeWords()) expect(lower, `found "${word}"`).not.toContain(word);
  });

  it.each(contractFiles())("$name does not quote the demo country code", ({ text }) => {
    const { country } = demoRegion();
    expect(text).not.toContain(`"${country}"`);
    expect(text).not.toContain(`'${country}'`);
  });

  it.each(contractFiles())("$name does not import the fixtures", ({ text }) => {
    expect(text).not.toMatch(/(from|import)\s*\(?\s*["'][^"']*fixtures/);
  });
});
