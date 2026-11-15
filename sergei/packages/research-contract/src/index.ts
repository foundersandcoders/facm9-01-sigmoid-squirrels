// The research contract: schemas, types and parse functions shared by research agents and the content server.
export { SCHEMA_VERSION } from "./primitives";
export { Region, ResearchBrief } from "./brief";
export { Image, ResearchItem, Source } from "./item";
export { BatchEnvelope, IngestResponse, IngestResult, Issue, ResearchBatch } from "./batch";
export {
  parseBatchEnvelope,
  parseIngestResponse,
  parseResearchBatch,
  parseResearchBrief,
  parseResearchItem,
  type ParseResult,
} from "./parse";
export { buildJsonSchema } from "./json-schema";
