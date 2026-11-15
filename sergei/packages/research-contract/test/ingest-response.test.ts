// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseBatchEnvelope, parseIngestResponse, parseResearchItem } from "../src/index";
import { invalidBatches } from "../fixtures/index";
import { batch, set, unset, type Obj } from "./helpers";

const STATUS_MESSAGE = 'Must be "accepted", "duplicate" or "invalid"';

function refused(path: string, message: string) {
  return { ok: false, issues: [{ path, message }] };
}

function response(): Obj {
  return {
    schemaVersion: 1,
    briefId: "brief-1",
    results: [
      { index: 0, status: "accepted", externalId: "ext-a", itemId: "item-1", outcome: "created" },
      { index: 1, status: "duplicate", externalId: "ext-b", duplicateOf: "item-0" },
      { index: 2, status: "invalid", externalId: "ext-c", issues: [{ path: "title", message: "Required" }] },
    ],
  };
}

describe("parseIngestResponse (C12)", () => {
  it("accepts a response with one result of each status", () => {
    const input = response();
    expect(parseIngestResponse(input)).toEqual({ ok: true, value: input });
  });

  it("accepts an accepted result with outcome updated", () => {
    expect(parseIngestResponse(set(response(), "results.0.outcome", "updated")).ok).toBe(true);
  });

  it("accepts an empty results list", () => {
    expect(parseIngestResponse(set(response(), "results", [])).ok).toBe(true);
  });

  it("refuses an unknown status at results.0.status", () => {
    expect(parseIngestResponse(set(response(), "results.0.status", "rejected"))).toEqual(
      refused("results.0.status", STATUS_MESSAGE),
    );
  });

  it("refuses a duplicate without duplicateOf", () => {
    expect(parseIngestResponse(unset(response(), "results.1.duplicateOf"))).toEqual(
      refused("results.1.duplicateOf", "Required"),
    );
  });

  it("refuses an invalid result with no issues", () => {
    expect(parseIngestResponse(set(response(), "results.2.issues", []))).toEqual(
      refused("results.2.issues", "Must have at least one entry"),
    );
  });

  it("refuses an invalid result without issues", () => {
    expect(parseIngestResponse(unset(response(), "results.2.issues"))).toEqual(refused("results.2.issues", "Required"));
  });

  it("accepts an invalid result without externalId", () => {
    expect(parseIngestResponse(unset(response(), "results.2.externalId")).ok).toBe(true);
  });

  it("accepts an issue whose path is empty", () => {
    expect(parseIngestResponse(set(response(), "results.2.issues.0.path", "")).ok).toBe(true);
  });

  it("refuses an accepted result without externalId", () => {
    expect(parseIngestResponse(unset(response(), "results.0.externalId"))).toEqual(
      refused("results.0.externalId", "Required"),
    );
  });

  it("refuses an unknown outcome", () => {
    expect(parseIngestResponse(set(response(), "results.0.outcome", "new"))).toEqual(
      refused("results.0.outcome", 'Must be "created" or "updated"'),
    );
  });

  it("refuses a negative index", () => {
    expect(parseIngestResponse(set(response(), "results.0.index", -1))).toEqual(
      refused("results.0.index", "Must be at least 0"),
    );
  });

  it("refuses a fractional index", () => {
    expect(parseIngestResponse(set(response(), "results.0.index", 1.5))).toEqual(
      refused("results.0.index", "Must be a whole number"),
    );
  });

  it("refuses schemaVersion 2", () => {
    expect(parseIngestResponse(set(response(), "schemaVersion", 2))).toEqual(refused("schemaVersion", "Must be 1"));
  });

  it.each(["schemaVersion", "briefId", "results"])("refuses a response without %s with Required", (path) => {
    expect(parseIngestResponse(unset(response(), path))).toEqual(refused(path, "Required"));
  });

  it("refuses an unknown key on a result", () => {
    expect(parseIngestResponse(set(response(), "results.1.itemId", "item-9"))).toEqual(
      refused("results.1.itemId", "Unknown field"),
    );
  });
});

describe("parseBatchEnvelope with parseResearchItem (user stories 5 and 6)", () => {
  function severalFaults(): Obj {
    const fixture = invalidBatches().find((candidate) => candidate.name === "several-faults");
    if (!fixture) throw new Error("invalidBatches() has no several-faults fixture");
    return fixture.batch as Obj;
  }

  it("accepts the envelope of a batch whose items are faulty", () => {
    expect(parseBatchEnvelope(severalFaults()).ok).toBe(true);
  });

  it("accepts an envelope whose items are not items at all", () => {
    expect(parseBatchEnvelope(set(batch(), "items", [1, "two", null])).ok).toBe(true);
  });

  it("checks items one by one and builds a response the contract accepts", () => {
    const input = severalFaults();
    const envelope = parseBatchEnvelope(input);
    expect(envelope.ok).toBe(true);
    if (!envelope.ok) return;

    const results = envelope.value.items.map((item, index) => {
      const parsed = parseResearchItem(item);
      if (parsed.ok) {
        return {
          index,
          status: "accepted",
          externalId: parsed.value.externalId,
          itemId: `item-${index}`,
          outcome: "created",
        };
      }
      const externalId = (item as Obj | null)?.externalId;
      return {
        index,
        status: "invalid",
        ...(typeof externalId === "string" ? { externalId } : {}),
        issues: parsed.issues,
      };
    });

    expect(results[0]?.status).toBe("accepted");
    expect(results[1]?.status).toBe("invalid");
    const built = { schemaVersion: 1, briefId: envelope.value.briefId, results };
    expect(parseIngestResponse(built)).toEqual({ ok: true, value: built });
  });

  it("refuses an envelope with schemaVersion 2", () => {
    expect(parseBatchEnvelope(set(batch(), "schemaVersion", 2))).toEqual(refused("schemaVersion", "Must be 1"));
  });

  it("refuses an envelope whose items is not an array", () => {
    expect(parseBatchEnvelope(set(batch(), "items", "lots"))).toEqual(refused("items", "Expected array"));
  });

  it("refuses an envelope with an unknown key", () => {
    expect(parseBatchEnvelope(set(batch(), "agent", "x"))).toEqual(refused("agent", "Unknown field"));
  });

  it.each(["schemaVersion", "briefId", "items"])("refuses an envelope without %s", (path) => {
    expect(parseBatchEnvelope(unset(batch(), path))).toEqual(refused(path, "Required"));
  });
});
