// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface SeedEntry {
  id?: string;
  slug?: string;
  status?: string;
  data: Record<string, unknown>;
}
interface Seed {
  content: Record<string, SeedEntry[]>;
}

const seed = JSON.parse(readFileSync(fileURLToPath(new URL("../../seed/seed.json", import.meta.url)), "utf8")) as Seed;

const events = (): SeedEntry[] => seed.content.events ?? [];
const published = (): SeedEntry[] => events().filter((e) => e.status === "published");

function time(value: unknown): number {
  return typeof value === "string" ? new Date(value).getTime() : Number.NaN;
}

function nonEmpty(value: unknown): boolean {
  return typeof value === "string" && value.trim() !== "";
}

describe("seed: sample events for the event pages", () => {
  it("has a published event with a Portable Text body", () => {
    const withBody = published().filter((e) => {
      const body = e.data.body;
      return (
        Array.isArray(body) &&
        body.length > 0 &&
        body.every((block) => typeof block === "object" && block !== null && "_type" in block)
      );
    });
    expect(withBody.length).toBeGreaterThanOrEqual(1);
  });

  it("has a published event that ended before 2026", () => {
    const cutoff = new Date("2026-01-01T00:00:00Z").getTime();
    const ended = published().filter((e) => {
      const end = e.data.ends_at === undefined ? time(e.data.starts_at) : time(e.data.ends_at);
      return end < cutoff;
    });
    expect(ended.length).toBeGreaterThanOrEqual(1);
  });

  it("has at least three published events starting after 2027-01-01", () => {
    const cutoff = new Date("2027-01-01T00:00:00Z").getTime();
    expect(published().filter((e) => time(e.data.starts_at) > cutoff).length).toBeGreaterThanOrEqual(3);
  });

  it("covers missing, free and other prices", () => {
    const prices = published().map((e) => e.data.price);
    expect(prices.some((p) => !nonEmpty(p))).toBe(true);
    expect(prices.some((p) => typeof p === "string" && /^free$/i.test(p.trim()))).toBe(true);
    expect(prices.some((p) => nonEmpty(p) && !/^free$/i.test(String(p).trim()))).toBe(true);
  });

  it("covers events with and without a booking link", () => {
    const links = published().map((e) => e.data.booking_url);
    expect(links.some(nonEmpty)).toBe(true);
    expect(links.some((l) => !nonEmpty(l))).toBe(true);
  });

  it("covers events with and without a venue address", () => {
    const addresses = published().map((e) => e.data.venue_address);
    expect(addresses.some(nonEmpty)).toBe(true);
    expect(addresses.some((a) => !nonEmpty(a))).toBe(true);
  });

  it("gives every event a unique URL-safe slug", () => {
    const slugs = events().map((e) => e.slug);
    for (const slug of slugs) {
      expect(typeof slug === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug), `slug ${String(slug)}`).toBe(true);
    }
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("keeps the existing sample events", () => {
    const slugs = events().map((e) => e.slug);
    expect(slugs).toEqual(
      expect.arrayContaining([
        "sample-midnight-lantern-walk",
        "sample-summer-fair",
        "sample-brass-band-concert",
        "sample-unpublished-event",
      ]),
    );
  });

  it("has a published upcoming event with a source URL of 120 characters or more", () => {
    const cutoff = new Date("2027-01-01T00:00:00Z").getTime();
    const found = published()
      .filter((e) => time(e.data.starts_at) > cutoff)
      .some((e) => {
        const sources = e.data.sources;
        return (
          Array.isArray(sources) &&
          sources.some(
            (s) =>
              typeof s === "object" &&
              s !== null &&
              typeof (s as Record<string, unknown>).url === "string" &&
              ((s as Record<string, unknown>).url as string).length >= 120,
          )
        );
      });
    expect(found).toBe(true);
  });
});
