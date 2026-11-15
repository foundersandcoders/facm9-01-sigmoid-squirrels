// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildJsonSchema } from "../src/index";
import type { Obj } from "./helpers";

const schemaFile = new URL("../schema/research-contract.schema.json", import.meta.url);

function committedText(): string {
  return readFileSync(schemaFile, "utf8");
}

function committed(): Obj {
  return JSON.parse(committedText()) as Obj;
}

/** The `$defs` map of a schema document. */
function defs(root: Obj): Record<string, Obj> {
  return (root.$defs ?? {}) as Record<string, Obj>;
}

/** The `properties` map of a schema node, if it has one. */
function properties(node: Obj): Record<string, Obj> | undefined {
  return node.properties as Record<string, Obj> | undefined;
}

/** Follow `#/$defs/<Name>` refs until a node without one. */
function resolve(root: Obj, node: Obj | undefined): Obj {
  let current = node;
  for (let hops = 0; current && typeof current.$ref === "string" && hops < 10; hops += 1) {
    const name = (current.$ref as string).replace(/^#\/\$defs\//, "");
    current = defs(root)[name];
  }
  if (!current) throw new Error("dangling node");
  return current;
}

function branches(root: Obj, node: Obj): Obj[] {
  const resolved = resolve(root, node);
  const list = (resolved.oneOf ?? resolved.anyOf ?? []) as Obj[];
  return list.map((branch) => resolve(root, branch));
}

function itemBranch(root: Obj, kind: "event" | "news"): Obj {
  const branch = branches(root, defs(root).ResearchItem as Obj).find((candidate) => {
    const kindNode = properties(candidate)?.kind;
    const kindEnum = kindNode?.enum;
    return kindNode?.const === kind || (Array.isArray(kindEnum) && kindEnum.includes(kind));
  });
  if (!branch) throw new Error(`ResearchItem has no ${kind} branch`);
  return branch;
}

function prop(root: Obj, node: Obj, name: string): Obj {
  const value = properties(resolve(root, node))?.[name];
  if (!value) throw new Error(`no property ${name}`);
  return resolve(root, value);
}

function allRefs(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allRefs);
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, inner]) =>
      key === "$ref" && typeof inner === "string" ? [inner] : allRefs(inner),
    );
  }
  return [];
}

describe("committed JSON Schema (C14)", () => {
  it("matches what the zod schemas generate", () => {
    expect(committedText(), "The JSON Schema is out of date: run pnpm contract:schema and commit the file").toBe(
      buildJsonSchema(),
    );
  });

  it("is draft 2020-12", () => {
    expect(committed().$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  });

  it("names every contract noun under $defs", () => {
    expect(Object.keys(defs(committed()))).toEqual(
      expect.arrayContaining(["Region", "ResearchBrief", "Source", "Image", "ResearchItem", "ResearchBatch", "IngestResponse"]),
    );
  });

  it("only refers to definitions that exist", () => {
    const root = committed();
    const refs = allRefs(root);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^#\/\$defs\//);
      expect(root.$defs).toHaveProperty([ref.replace(/^#\/\$defs\//, "")]);
    }
  });

  it("closes Source to unknown fields", () => {
    expect(defs(committed()).Source?.additionalProperties).toBe(false);
  });

  it.each(["event", "news"] as const)("the %s branch needs a source and limits title and summary", (kind) => {
    const root = committed();
    const branch = itemBranch(root, kind);
    expect(prop(root, branch, "sources").minItems).toBe(1);
    expect(prop(root, branch, "title").maxLength).toBe(140);
    expect(prop(root, branch, "summary").maxLength).toBe(300);
    expect(branch.required).toEqual(expect.arrayContaining(["sources", "title", "kind", kind]));
  });

  it("limits a source excerpt to 500 characters", () => {
    const root = committed();
    expect(prop(root, defs(root).Source as Obj, "excerpt").maxLength).toBe(500);
  });

  it("describes the cross-field rules JSON Schema cannot express", () => {
    const root = committed();
    const event = prop(root, itemBranch(root, "event"), "event");
    const endsAt = prop(root, event, "endsAt");
    expect(typeof endsAt.description).toBe("string");
    expect((endsAt.description as string).length).toBeGreaterThan(0);

    const priceObject = branches(root, prop(root, event, "price")).find((option) => properties(option)?.max);
    expect(priceObject).toBeDefined();
    const max = prop(root, priceObject as Obj, "max");
    expect(typeof max.description).toBe("string");
    expect((max.description as string).length).toBeGreaterThan(0);

    const window = prop(root, defs(root).ResearchBrief as Obj, "window");
    const windowDescription = properties(window)?.to?.description ?? window.description;
    expect(typeof windowDescription).toBe("string");
    expect((windowDescription as string).length).toBeGreaterThan(0);
  });
});

describe("buildJsonSchema", () => {
  it("returns the same text each time, ending in one newline", () => {
    const first = buildJsonSchema();
    expect(buildJsonSchema()).toBe(first);
    expect(first.endsWith("}\n")).toBe(true);
    expect(first.endsWith("\n\n")).toBe(false);
  });

  it("returns JSON", () => {
    expect(() => JSON.parse(buildJsonSchema())).not.toThrow();
  });
});
