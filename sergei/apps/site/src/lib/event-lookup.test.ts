// @vitest-environment node
import { describe, expect, it } from "vitest";
import { entryOrNotFound } from "./events";

describe("entryOrNotFound", () => {
  it("returns the entry when the lookup found one", () => {
    const entry = { id: "e1" };
    expect(entryOrNotFound({ entry })).toBe(entry);
  });

  it("returns null when the lookup gave no entry (unpublished)", () => {
    expect(entryOrNotFound({ entry: null })).toBeNull();
    expect(entryOrNotFound({})).toBeNull();
  });

  it("returns null for a not-found error, so an unknown slug answers 404", () => {
    // Shaped like Astro's LiveEntryNotFoundError, which EmDash returns for an unknown slug.
    const error = Object.assign(new Error("Entry events → no-such-event was not found."), {
      name: "LiveEntryNotFoundError",
    });
    expect(entryOrNotFound({ entry: undefined, error })).toBeNull();
  });

  it("rethrows any other error", () => {
    const error = new Error("database unavailable");
    expect(() => entryOrNotFound({ entry: undefined, error })).toThrow(error);
  });
});
