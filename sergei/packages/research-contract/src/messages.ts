// Every message the contract gives a caller. No zod default message reaches a caller.

export const REQUIRED = "Required";
export const NOT_EMPTY = "Must not be empty";
export const AT_LEAST_ONE = "Must have at least one entry";
export const WHOLE_NUMBER = "Must be a whole number";
export const TIME = "Must be an ISO 8601 date-time with an offset (Z or ±hh:mm)";
export const URL = "Must be an absolute http or https URL";
export const SLUG = "Must be lower-case letters, digits and hyphens";
export const COUNTRY = "Must be two upper-case letters";
export const CURRENCY = "Must be three upper-case letters";
export const SCHEMA_VERSION_ONE = "Must be 1";
export const KIND = 'Must be "event" or "news"';
export const KINDS_REPEAT = "Must not repeat a kind";
export const STATUS = 'Must be "accepted", "duplicate" or "invalid"';
export const OUTCOME = 'Must be "created" or "updated"';
export const PRICE = 'Must be "free" or { min, max, currency }';
export const UNKNOWN_FIELD = "Unknown field";
export const ENDS_AFTER_START = "Must be after startsAt";
export const WINDOW_TO_AFTER_FROM = "Must be after window.from";
export const MAX_NOT_BELOW_MIN = "Must not be less than min";
export const LAT_LNG_TOGETHER = "lat and lng must be given together";
export const INVALID = "Invalid value";

export function expected(type: string): string {
  return `Expected ${type}`;
}

export function atMostCharacters(n: number | bigint): string {
  return `Must be at most ${n} characters`;
}

export function atLeast(n: number | bigint): string {
  return `Must be at least ${n}`;
}

export function atMost(n: number | bigint): string {
  return `Must be at most ${n}`;
}
