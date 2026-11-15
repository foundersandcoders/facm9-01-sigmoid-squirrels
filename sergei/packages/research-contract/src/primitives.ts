// Shared field schemas used across the contract.
import { z } from "zod";
import * as m from "./messages";

export const SCHEMA_VERSION = 1;

/** An error function that gives `message` for one zod issue code and leaves the rest to the error map. */
export function onCode(code: string, message: string) {
  return (issue: { code?: string; input?: unknown }) =>
    issue.code === code && issue.input !== undefined ? message : undefined;
}

export const schemaVersion = z.literal(SCHEMA_VERSION, { error: onCode("invalid_value", m.SCHEMA_VERSION_ONE) });

export const text = z.string().min(1);

export const time = z.iso
  .datetime({ offset: true, error: onCode("invalid_format", m.TIME) })
  .meta({ description: "ISO 8601 date-time with seconds and an offset (Z or ±hh:mm)." });

export const url = z.httpUrl({ error: onCode("invalid_format", m.URL) });

export const slug = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { error: m.SLUG });

export const country = z.string().regex(/^[A-Z]{2}$/, { error: m.COUNTRY });

export const currency = z.string().regex(/^[A-Z]{3}$/, { error: m.CURRENCY });

export const kind = z.enum(["event", "news"], { error: onCode("invalid_value", m.KIND) });

/**
 * Both values as instants, or undefined when either is not a contract time. A value without an
 * offset is skipped, so its format fault is reported once, at its own field.
 */
export function instants(a: unknown, b: unknown): [number, number] | undefined {
  if (!time.safeParse(a).success || !time.safeParse(b).success) return undefined;
  if (typeof a !== "string" || typeof b !== "string") return undefined;
  const first = Date.parse(a);
  const second = Date.parse(b);
  if (Number.isNaN(first) || Number.isNaN(second)) return undefined;
  return [first, second];
}
