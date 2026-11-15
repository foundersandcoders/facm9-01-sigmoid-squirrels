// Builds the JSON Schema text that is committed next to the package.
import { z } from "zod";
import { BatchEnvelope, IngestResponse, IngestResult, Issue, ResearchBatch } from "./batch";
import { Region, ResearchBrief } from "./brief";
import { Image, ResearchItem, Source } from "./item";
import { SCHEMA_VERSION } from "./primitives";

const named: Array<[string, z.ZodType]> = [
  ["Region", Region],
  ["ResearchBrief", ResearchBrief],
  ["Source", Source],
  ["Image", Image],
  ["ResearchItem", ResearchItem],
  ["ResearchBatch", ResearchBatch],
  ["BatchEnvelope", BatchEnvelope],
  ["Issue", Issue],
  ["IngestResult", IngestResult],
  ["IngestResponse", IngestResponse],
];

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([key, inner]) => [key, sortKeys(inner)]));
  }
  return value;
}

/** The exact text of `schema/research-contract.schema.json`. */
export function buildJsonSchema(): string {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of named) registry.add(schema, { id });
  const { schemas } = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    uri: (id) => `#/$defs/${id}`,
    // `format: "date-time"` already names RFC 3339, which needs the offset; zod's long regex adds nothing a reader can use.
    override: ({ jsonSchema }) => {
      if (jsonSchema.format === "date-time") delete jsonSchema.pattern;
    },
  });

  const defs: Record<string, unknown> = {};
  for (const [id, schema] of Object.entries(schemas)) {
    // Per-definition $schema and $id would make the `#/$defs/` refs resolve against the wrong base.
    const definition: Record<string, unknown> = { ...schema };
    delete definition.$schema;
    delete definition.$id;
    defs[id] = definition;
  }

  const document = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Research contract",
    schemaVersion: SCHEMA_VERSION,
    $defs: defs,
  };
  return `${JSON.stringify(sortKeys(document), null, 2)}\n`;
}
