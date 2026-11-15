// Invalid research batches: each is the mixed valid batch with one change, and the issues it must give.
import type { Issue, ResearchBatch, ResearchItem } from "../src/index";
import { validBatches } from "./valid-batches";

export interface InvalidBatchFixture {
  name: string;
  batch: unknown;
  issues: Issue[];
}

type EventItem = Extract<ResearchItem, { kind: "event" }>;
type NewsItem = Extract<ResearchItem, { kind: "news" }>;

interface MixedParts {
  batch: ResearchBatch;
  event: EventItem;
  news: NewsItem;
}

const TIME_MESSAGE = "Must be an ISO 8601 date-time with an offset (Z or ±hh:mm)";

/** The mixed batch: items.0 an event, items.1 a news item. */
function mixedParts(): MixedParts {
  const fixture = validBatches().find((candidate) => candidate.name === "mixed");
  if (!fixture) throw new Error("validBatches() has no mixed batch");
  const [event, news] = fixture.batch.items;
  if (event?.kind !== "event" || news?.kind !== "news") {
    throw new Error("the mixed batch must hold an event then a news item");
  }
  return { batch: fixture.batch, event, news };
}

/** The mixed batch with its items swapped for `items` and any batch fields overridden. */
function mixed(items: (parts: MixedParts) => [unknown, unknown], fields: Record<string, unknown> = {}) {
  const parts = mixedParts();
  return { ...parts.batch, ...fields, items: items(parts) };
}

function build(): InvalidBatchFixture[] {
  return [
    {
      name: "no-sources",
      batch: mixed(({ event, news }) => [{ ...event, sources: [] }, news]),
      issues: [{ path: "items.0.sources", message: "Must have at least one entry" }],
    },
    {
      name: "ends-before-start",
      batch: mixed(({ event, news }) => [
        {
          ...event,
          event: {
            ...event.event,
            startsAt: "2030-05-10T18:00:00+01:00",
            endsAt: "2030-05-10T17:00:00+01:00",
          },
        },
        news,
      ]),
      issues: [{ path: "items.0.event.endsAt", message: "Must be after startsAt" }],
    },
    {
      name: "time-without-offset",
      batch: mixed(({ event, news }) => [
        event,
        { ...news, news: { ...news.news, happenedAt: "2030-05-02T08:00:00" } },
      ]),
      issues: [{ path: "items.1.news.happenedAt", message: TIME_MESSAGE }],
    },
    {
      name: "title-too-long",
      batch: mixed(({ event, news }) => [{ ...event, title: "a".repeat(141) }, news]),
      issues: [{ path: "items.0.title", message: "Must be at most 140 characters" }],
    },
    {
      name: "unknown-kind",
      batch: mixed(({ event, news }) => [{ ...event, kind: "sport" }, news]),
      issues: [{ path: "items.0.kind", message: 'Must be "event" or "news"' }],
    },
    {
      name: "wrong-schema-version",
      batch: mixed(({ event, news }) => [event, news], { schemaVersion: 2 }),
      issues: [{ path: "schemaVersion", message: "Must be 1" }],
    },
    {
      name: "unknown-field",
      batch: mixed(({ event, news }) => {
        const { images, ...rest } = event;
        return [{ ...rest, imagez: images }, news];
      }),
      issues: [{ path: "items.0.imagez", message: "Unknown field" }],
    },
    {
      name: "several-faults",
      batch: mixed(({ event, news }) => [
        event,
        { ...news, sources: [], summary: "a".repeat(301), confidence: 1.2 },
      ]),
      issues: [
        { path: "items.1.summary", message: "Must be at most 300 characters" },
        { path: "items.1.sources", message: "Must have at least one entry" },
        { path: "items.1.confidence", message: "Must be at most 1" },
      ],
    },
  ];
}

export function invalidBatches(): InvalidBatchFixture[] {
  return build();
}
