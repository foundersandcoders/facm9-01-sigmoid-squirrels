// Shared test helpers: build inputs from the valid fixtures and change one field.
import { demoBrief, validBatches } from "../fixtures/index";

export type Obj = Record<string, unknown>;

export const TIME_MESSAGE = "Must be an ISO 8601 date-time with an offset (Z or ±hh:mm)";
export const URL_MESSAGE = "Must be an absolute http or https URL";
export const KIND_MESSAGE = 'Must be "event" or "news"';

function allItems(): Obj[] {
  return validBatches().flatMap((fixture) => fixture.batch.items) as Obj[];
}

function firstOfKind(kind: "event" | "news"): Obj {
  const item = allItems().find((candidate) => candidate.kind === kind);
  if (!item) throw new Error(`validBatches() has no ${kind} item`);
  return structuredClone(item);
}

export function eventItem(): Obj {
  return firstOfKind("event");
}

export function newsItem(): Obj {
  return firstOfKind("news");
}

export function brief(): Obj {
  return structuredClone(demoBrief()) as Obj;
}

/** A batch that should parse: one event and one news item for the demo brief. */
export function batch(): Obj {
  return { schemaVersion: 1, briefId: demoBrief().briefId, items: [eventItem(), newsItem()] };
}

function parentOf(target: Obj, path: string): [Obj, string] {
  const keys = path.split(".");
  const last = keys.pop() as string;
  let node: Obj = target;
  for (const key of keys) {
    if (node[key] === undefined || node[key] === null) node[key] = {};
    node = node[key] as Obj;
  }
  return [node, last];
}

/** Set a dot path on an object, creating parents as needed. Returns the object. */
export function set<T extends Obj>(target: T, path: string, value: unknown): T {
  const [node, key] = parentOf(target, path);
  node[key] = value;
  return target;
}

/** Remove a dot path from an object. Returns the object. */
export function unset<T extends Obj>(target: T, path: string): T {
  const [node, key] = parentOf(target, path);
  delete node[key];
  return target;
}
