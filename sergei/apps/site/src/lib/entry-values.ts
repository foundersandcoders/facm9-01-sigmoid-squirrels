/** An entry as EmDash returns it from a collection or entry query. */
export interface CmsEntry {
  id: string;
  slug?: string;
  status?: string;
  data: Record<string, unknown>;
}

/** Trimmed text; null when not a string or blank. */
export function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** A Date or ISO string as a Date; null when missing or invalid. */
export function instant(value: unknown): Date | null {
  let date: Date;
  if (value instanceof Date) date = value;
  else if (typeof value === "string" && value.trim() !== "") date = new Date(value);
  else return null;
  return Number.isNaN(date.getTime()) ? null : date;
}

/** True when the entry's status (top-level, else in its data) is absent or "published". */
export function isPublished(entry: CmsEntry): boolean {
  const status = entry.status ?? entry.data.status;
  return status === undefined || status === "published";
}
