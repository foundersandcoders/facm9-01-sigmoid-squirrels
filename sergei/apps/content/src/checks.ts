/**
 * The editorial checks: fixed rules a received item must meet before it can go on to the site.
 * Pure: the check run gathers the brief, the time, the URL answers and the published keys.
 */
import type { ResearchBrief, ResearchItem } from "../../../packages/research-contract/src/index";
import { dedupeKey } from "./dedupe-key";

export const CHECKS = [
  "required_fields",
  "length_limits",
  "end_after_start",
  "event_window",
  "event_not_past",
  "sources_reachable",
  "published_duplicate",
] as const;
export type CheckName = (typeof CHECKS)[number];

/** One editorial check an item did not meet. */
export interface CheckFailure {
  check: CheckName;
  message: string;
  path?: string;
}

/** What a URL answered: an HTTP status, or why there was none. */
export type UrlAnswer = { status: number } | { error: string };

/** The research contract's limits, measured as `String.length` (as zod's `.max()` does). */
export const LIMITS = { title: 140, summary: 300, excerpt: 500 } as const;

export interface CheckInput {
  item: ResearchItem;
  /** The brief the item was sent in; the item does not carry it. */
  briefId: string;
  /** The registered brief, or none. */
  brief: ResearchBrief | undefined;
  now: Date;
  /** Keyed by source URL as written. */
  urlAnswers: ReadonlyMap<string, UrlAnswer>;
  /** Dedupe keys of other items at published. */
  publishedKeys: ReadonlySet<string>;
}

const isBlank = (value: unknown) => typeof value !== "string" || value.trim() === "";

function requiredFields(item: ResearchItem): CheckFailure[] {
  const failures: CheckFailure[] = [];
  for (const field of ["title", "summary", "body"] as const) {
    if (isBlank(item[field])) failures.push({ check: "required_fields", message: "Required", path: field });
  }
  if (!Array.isArray(item.sources) || item.sources.length === 0) {
    failures.push({ check: "required_fields", message: "Required", path: "sources" });
  }
  return failures;
}

function lengthLimits(item: ResearchItem): CheckFailure[] {
  const failures: CheckFailure[] = [];
  const over = (limit: number, path: string) =>
    failures.push({ check: "length_limits", message: `Longer than ${limit} characters`, path });
  if (typeof item.title === "string" && item.title.length > LIMITS.title) over(LIMITS.title, "title");
  if (typeof item.summary === "string" && item.summary.length > LIMITS.summary) over(LIMITS.summary, "summary");
  (item.sources ?? []).forEach((source, i) => {
    if (source.excerpt.length > LIMITS.excerpt) over(LIMITS.excerpt, `sources.${i}.excerpt`);
  });
  return failures;
}

function eventChecks(input: CheckInput): CheckFailure[] {
  const { item, brief, briefId, now } = input;
  if (item.kind !== "event") return [];
  const failures: CheckFailure[] = [];
  const start = Date.parse(item.event.startsAt);

  if (item.event.endsAt !== undefined && Date.parse(item.event.endsAt) <= start) {
    failures.push({ check: "end_after_start", message: "Must be after startsAt", path: "event.endsAt" });
  }

  if (!brief) {
    failures.push({
      check: "event_window",
      message: `Brief "${briefId}" is not registered, so the window cannot be checked`,
    });
  } else if (start < Date.parse(brief.window.from) || start >= Date.parse(brief.window.to)) {
    failures.push({
      check: "event_window",
      message: `Outside the brief window (${brief.window.from} to ${brief.window.to})`,
      path: "event.startsAt",
    });
  }

  if (start < now.getTime()) {
    failures.push({ check: "event_not_past", message: "Starts in the past", path: "event.startsAt" });
  }
  return failures;
}

function sourcesReachable(item: ResearchItem, answers: ReadonlyMap<string, UrlAnswer>): CheckFailure[] {
  const failures: CheckFailure[] = [];
  (item.sources ?? []).forEach((source, i) => {
    const answer = answers.get(source.url);
    const path = `sources.${i}.url`;
    if (answer === undefined) {
      failures.push({ check: "sources_reachable", message: `${source.url} did not answer: no answer`, path });
    } else if ("error" in answer) {
      failures.push({ check: "sources_reachable", message: `${source.url} did not answer: ${answer.error}`, path });
    } else if (answer.status < 200 || answer.status > 399) {
      failures.push({ check: "sources_reachable", message: `${source.url} answered ${answer.status}`, path });
    }
  });
  return failures;
}

function publishedDuplicate(item: ResearchItem, keys: ReadonlySet<string>): CheckFailure[] {
  let key: string;
  try {
    key = dedupeKey(item);
  } catch {
    return []; // a news item with no sources has no key; required_fields already fails it
  }
  return keys.has(key) ? [{ check: "published_duplicate", message: "Duplicate of a published item" }] : [];
}

/** Every check runs. Failures come out in CHECKS order, then in field or source order. Empty means passed. */
export function checkItem(input: CheckInput): CheckFailure[] {
  return [
    ...requiredFields(input.item),
    ...lengthLimits(input.item),
    ...eventChecks(input),
    ...sourcesReachable(input.item, input.urlAnswers),
    ...publishedDuplicate(input.item, input.publishedKeys),
  ];
}
