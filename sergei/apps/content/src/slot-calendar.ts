/**
 * The slot calendar: slot instants from a slot configuration and the region's time zone, an event's
 * due time and deadline, and whether an event has ended. Pure: no clock, no I/O; every function takes
 * the instant it needs. Time zone arithmetic uses `Intl.DateTimeFormat` only.
 */

export interface SlotConfig {
  /** Local clock times "HH:MM", ascending and unique; `capacity` items per slot. */
  news: { times: string[]; capacity: number };
  /** Events are due as soon as staged; the deadline is this many days before the start. */
  events: { latestDaysBeforeStart: number };
}

export const DEFAULT_SLOT_CONFIG: SlotConfig = {
  news: { times: ["08:00", "12:00", "17:00"], capacity: 1 },
  events: { latestDaysBeforeStart: 0 },
};

export class SlotConfigError extends Error {
  override name = "SlotConfigError";
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 24 * 3600 * 1000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** A valid configuration, or a `SlotConfigError` whose message names every wrong field. */
export function parseSlotConfig(input: unknown): SlotConfig {
  if (!isObject(input)) throw new SlotConfigError("Invalid slot configuration: expected an object with news and events");
  const problems: string[] = [];
  for (const key of Object.keys(input)) {
    if (key !== "news" && key !== "events") problems.push(`${key}: unknown kind`);
  }

  const news = input.news;
  let times: string[] = [];
  let capacity = 0;
  if (!isObject(news)) {
    problems.push("news: expected an object with times and capacity");
  } else {
    const raw = news.times;
    if (!Array.isArray(raw) || raw.length === 0) {
      problems.push("news.times: expected a list of at least one time");
    } else if (!raw.every((t): t is string => typeof t === "string" && TIME.test(t))) {
      problems.push("news.times: each time must be HH:MM from 00:00 to 23:59");
    } else if (!raw.every((t, i) => i === 0 || (raw[i - 1] as string) < t)) {
      problems.push("news.times: times must be in ascending order, each once");
    } else {
      times = [...raw];
    }
    if (typeof news.capacity !== "number" || !Number.isInteger(news.capacity) || news.capacity < 1) {
      problems.push("news.capacity: expected a whole number of at least 1");
    } else {
      capacity = news.capacity;
    }
  }

  const events = input.events;
  let latestDaysBeforeStart = 0;
  if (!isObject(events)) {
    problems.push("events: expected an object with latestDaysBeforeStart");
  } else {
    const days = events.latestDaysBeforeStart;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 0) {
      problems.push("events.latestDaysBeforeStart: expected a whole number of at least 0");
    } else {
      latestDaysBeforeStart = days;
    }
  }

  if (problems.length > 0) throw new SlotConfigError(`Invalid slot configuration: ${problems.join("; ")}`);
  return { news: { times, capacity }, events: { latestDaysBeforeStart } };
}

export function isTimeZone(value: string): boolean {
  if (value === "") return false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(timeZone, format);
  }
  return format;
}

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallTime(at: Date, timeZone: string): WallTime {
  const parts = formatFor(timeZone).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour") % 24,
    minute: part("minute"),
    second: part("second"),
  };
}

/** The zone's offset from UTC at an instant, in milliseconds (positive east of Greenwich). */
function offsetMs(timeZone: string, at: number): number {
  const w = wallTime(new Date(at), timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(at / 1000) * 1000;
}

/**
 * The instant of a wall time in the zone. A wall time that happens twice gives the earlier instant;
 * one in a spring gap gives the wall time moved forward by the gap.
 */
function instantOf(timeZone: string, year: number, month: number, day: number, hour: number, minute: number): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const before = offsetMs(timeZone, guess - DAY_MS);
  const after = offsetMs(timeZone, guess + DAY_MS);
  const valid = [before, after].map((offset) => guess - offset).filter((t) => guess - offsetMs(timeZone, t) === t);
  if (valid.length > 0) return Math.min(...valid);
  return guess - before;
}

function parseTime(time: string): { hour: number; minute: number } {
  const [hour, minute] = time.split(":").map(Number);
  return { hour: hour ?? 0, minute: minute ?? 0 };
}

/** News slot instants with `from <= t < to`, ascending. */
export function slotsBetween(config: SlotConfig, timeZone: string, from: Date, to: Date): Date[] {
  if (to.getTime() <= from.getTime()) return [];
  const first = wallTime(from, timeZone);
  const last = wallTime(to, timeZone);
  const start = Date.UTC(first.year, first.month - 1, first.day) - DAY_MS;
  const end = Date.UTC(last.year, last.month - 1, last.day) + DAY_MS;
  const found = new Set<number>();
  for (let day = start; day <= end; day += DAY_MS) {
    const date = new Date(day);
    for (const time of config.news.times) {
      const { hour, minute } = parseTime(time);
      const t = instantOf(timeZone, date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute);
      if (t >= from.getTime() && t < to.getTime()) found.add(t);
    }
  }
  return [...found].sort((a, b) => a - b).map((t) => new Date(t));
}

/** The first news slot strictly later than `after`. */
export function nextSlotAfter(config: SlotConfig, timeZone: string, after: Date): Date {
  const from = new Date(after.getTime() + 1);
  const [next] = slotsBetween(config, timeZone, from, new Date(after.getTime() + 3 * DAY_MS));
  if (!next) throw new Error("No news slot within three days");
  return next;
}

export function isSlot(config: SlotConfig, timeZone: string, at: Date): boolean {
  return slotsBetween(config, timeZone, at, new Date(at.getTime() + 1)).length > 0;
}

/** An event is due when it was staged; it is late when that is after its deadline. */
export function eventDue(
  config: SlotConfig,
  event: { startsAt: string },
  stagedAt: Date,
): { due: Date; deadline: Date; late: boolean } {
  const deadline = new Date(Date.parse(event.startsAt) - config.events.latestDaysBeforeStart * DAY_MS);
  return { due: new Date(stagedAt.getTime()), deadline, late: stagedAt.getTime() > deadline.getTime() };
}

/** The local date "YYYY-MM-DD" of an instant in the zone. */
export function localDate(at: Date, timeZone: string): string {
  const w = wallTime(at, timeZone);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/**
 * The glossary's ended event (the site's rule): with an end and not all-day, once the end has passed;
 * otherwise once the local date of now is after the local date of the end (or the start).
 */
export function isEnded(event: { startsAt: string; endsAt?: string; allDay: boolean }, timeZone: string, now: Date): boolean {
  if (event.endsAt !== undefined && !event.allDay) return now.getTime() >= Date.parse(event.endsAt);
  const anchor = new Date(Date.parse(event.endsAt ?? event.startsAt));
  return localDate(now, timeZone) > localDate(anchor, timeZone);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The wall time in the zone with its offset, to the minute: "2030-05-02T08:00+01:00". */
export function localText(at: Date, timeZone: string): string {
  const w = wallTime(at, timeZone);
  const offsetMinutes = Math.round(offsetMs(timeZone, at.getTime()) / 60000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  const abs = Math.abs(offsetMinutes);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
