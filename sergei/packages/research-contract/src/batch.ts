// Research batches an agent sends, and the ingest response the content server returns.
import { z } from "zod";
import { ResearchItem } from "./item";
import * as m from "./messages";
import { onCode, schemaVersion, text } from "./primitives";

export const ResearchBatch = z.strictObject({
  schemaVersion,
  briefId: text,
  items: z.array(ResearchItem),
});
export type ResearchBatch = z.infer<typeof ResearchBatch>;

/** A batch whose items are not looked at, so each can be checked on its own. */
export const BatchEnvelope = z.strictObject({
  schemaVersion,
  briefId: text,
  items: z.array(z.unknown()),
});
export type BatchEnvelope = z.infer<typeof BatchEnvelope>;

export const Issue = z.strictObject({
  path: z.string().meta({ description: "Dot-joined path to the field; empty for the whole input." }),
  message: text,
});
export type Issue = z.infer<typeof Issue>;

const index = z.number().int().min(0);

export const IngestResult = z.discriminatedUnion(
  "status",
  [
    z.strictObject({
      index,
      status: z.literal("accepted"),
      externalId: text,
      itemId: text,
      outcome: z.enum(["created", "updated"], { error: onCode("invalid_value", m.OUTCOME) }),
    }),
    z.strictObject({ index, status: z.literal("duplicate"), externalId: text, duplicateOf: text }),
    z.strictObject({ index, status: z.literal("invalid"), externalId: text.optional(), issues: z.array(Issue).min(1) }),
  ],
  { error: onCode("invalid_union", m.STATUS) },
);
export type IngestResult = z.infer<typeof IngestResult>;

export const IngestResponse = z.strictObject({
  schemaVersion,
  briefId: text,
  results: z.array(IngestResult),
});
export type IngestResponse = z.infer<typeof IngestResponse>;
