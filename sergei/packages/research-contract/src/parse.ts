// The parse functions: run a schema with the contract's messages and report flat, dot-path issues.
import { z } from "zod";
import { BatchEnvelope, IngestResponse, ResearchBatch, type Issue } from "./batch";
import { ResearchBrief } from "./brief";
import { ResearchItem } from "./item";
import * as m from "./messages";

export type ParseResult<T> = { ok: true; value: T } | { ok: false; issues: Issue[] };

const namedTypes = new Set(["string", "number", "boolean", "array", "object"]);

/** The message for each zod issue code. A message set on a schema wins over this map. */
const contractErrorMap: z.core.$ZodErrorMap = (issue) => {
  // A missing field: zod reports invalid_type for most schemas and invalid_value for literals.
  if ((issue.code === "invalid_type" || issue.code === "invalid_value") && issue.input === undefined) {
    return m.REQUIRED;
  }
  switch (issue.code) {
    case "invalid_type":
      if (issue.expected === "int") return m.WHOLE_NUMBER;
      return namedTypes.has(issue.expected) ? m.expected(issue.expected) : m.INVALID;
    case "too_small":
      if (issue.origin === "string" && Number(issue.minimum) === 1) return m.NOT_EMPTY;
      if (issue.origin === "array" && Number(issue.minimum) === 1) return m.AT_LEAST_ONE;
      if (issue.origin === "number") return m.atLeast(issue.minimum);
      return m.INVALID;
    case "too_big":
      if (issue.origin === "string") return m.atMostCharacters(issue.maximum);
      if (issue.origin === "number") return m.atMost(issue.maximum);
      return m.INVALID;
    case "invalid_format":
      if (issue.format === "url") return m.URL;
      if (issue.format === "datetime") return m.TIME;
      return m.INVALID;
    case "unrecognized_keys":
      return m.UNKNOWN_FIELD;
    default:
      return m.INVALID;
  }
};

type Path = ReadonlyArray<PropertyKey>;

function joinPath(path: Path): string {
  return path.map((key) => String(key)).join(".");
}

function toIssues(issue: z.core.$ZodIssue, prefix: Path): Issue[] {
  const path = [...prefix, ...issue.path];
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => ({ path: joinPath([...path, key]), message: m.UNKNOWN_FIELD }));
  }
  if (issue.code === "invalid_union" && issue.errors.length > 0) {
    // Nested option issues are relative to the union. When only one option got past the union's own
    // level, its issues say what is wrong; otherwise the union's own message does.
    const reachable = issue.errors.filter((option) => !option.some((inner) => inner.path.length === 0));
    if (reachable.length === 1) return (reachable[0] ?? []).flatMap((inner) => toIssues(inner, path));
  }
  return [{ path: joinPath(path), message: issue.message }];
}

function parseWith<T>(schema: z.ZodType<T>, input: unknown): ParseResult<T> {
  const result = schema.safeParse(input, { error: contractErrorMap });
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, issues: result.error.issues.flatMap((issue) => toIssues(issue, [])) };
}

export function parseResearchBrief(input: unknown): ParseResult<ResearchBrief> {
  return parseWith(ResearchBrief, input);
}

export function parseResearchItem(input: unknown): ParseResult<ResearchItem> {
  return parseWith(ResearchItem, input);
}

export function parseResearchBatch(input: unknown): ParseResult<ResearchBatch> {
  return parseWith(ResearchBatch, input);
}

export function parseBatchEnvelope(input: unknown): ParseResult<BatchEnvelope> {
  return parseWith(BatchEnvelope, input);
}

export function parseIngestResponse(input: unknown): ParseResult<IngestResponse> {
  return parseWith(IngestResponse, input);
}
