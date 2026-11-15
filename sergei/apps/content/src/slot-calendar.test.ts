// @vitest-environment node
// The slot calendar (C1 to C7): pure functions over a slot configuration and a region time zone.
// Every expected instant below was worked out by hand from the zone's offset on that date.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SLOT_CONFIG,
  SlotConfigError,
  eventDue,
  isEnded,
  isSlot,
  isTimeZone,
  localText,
  nextSlotAfter,
  parseSlotConfig,
  slotsBetween,
  type SlotConfig,
} from "./slot-calendar";

const LONDON = "Europe/London";
const NEW_YORK = "America/New_York";

const at = (iso: string) => new Date(iso);
const isos = (dates: Date[]) => dates.map((d) => d.toISOString());

function config(changes: { times?: string[]; capacity?: number; latestDaysBeforeStart?: number } = {}): SlotConfig {
  return {
    news: { times: changes.times ?? ["08:00", "12:00", "17:00"], capacity: changes.capacity ?? 1 },
    events: { latestDaysBeforeStart: changes.latestDaysBeforeStart ?? 0 },
  };
}

function thrown(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a throw");
}

describe("the default configuration (C1)", () => {
  it("has news at 08:00, 12:00 and 17:00 with one item each, and events due with no days before", () => {
    expect(DEFAULT_SLOT_CONFIG).toEqual({
      news: { times: ["08:00", "12:00", "17:00"], capacity: 1 },
      events: { latestDaysBeforeStart: 0 },
    });
  });
});

describe("parseSlotConfig (C2)", () => {
  it("answers a valid configuration", () => {
    const input = { news: { times: ["07:30", "19:00"], capacity: 2 }, events: { latestDaysBeforeStart: 3 } };
    expect(parseSlotConfig(input)).toEqual(input);
  });

  it.each([
    ["a time without two-digit hours", { news: { times: ["8:00"], capacity: 1 }, events: { latestDaysBeforeStart: 0 } }, "news.times"],
    ["an hour of 24", { news: { times: ["24:00"], capacity: 1 }, events: { latestDaysBeforeStart: 0 } }, "news.times"],
    ["a minute of 60", { news: { times: ["12:60"], capacity: 1 }, events: { latestDaysBeforeStart: 0 } }, "news.times"],
    ["times out of order", { news: { times: ["12:00", "08:00"], capacity: 1 }, events: { latestDaysBeforeStart: 0 } }, "news.times"],
    ["a repeated time", { news: { times: ["08:00", "08:00"], capacity: 1 }, events: { latestDaysBeforeStart: 0 } }, "news.times"],
    ["no times", { news: { times: [], capacity: 1 }, events: { latestDaysBeforeStart: 0 } }, "news.times"],
    ["a capacity of 0", { news: { times: ["08:00"], capacity: 0 }, events: { latestDaysBeforeStart: 0 } }, "news.capacity"],
    ["a fractional capacity", { news: { times: ["08:00"], capacity: 1.5 }, events: { latestDaysBeforeStart: 0 } }, "news.capacity"],
    ["negative days", { news: { times: ["08:00"], capacity: 1 }, events: { latestDaysBeforeStart: -1 } }, "events.latestDaysBeforeStart"],
    ["days as text", { news: { times: ["08:00"], capacity: 1 }, events: { latestDaysBeforeStart: "2" } }, "events.latestDaysBeforeStart"],
  ])("refuses %s and names the field", (_name, input, field) => {
    const error = thrown(() => parseSlotConfig(input));
    expect(error).toBeInstanceOf(SlotConfigError);
    expect(error.message).toContain(field);
  });

  it("names every wrong field in one message", () => {
    const error = thrown(() =>
      parseSlotConfig({ news: { times: ["8"], capacity: 0 }, events: { latestDaysBeforeStart: -2 } }),
    );
    expect(error).toBeInstanceOf(SlotConfigError);
    for (const field of ["news.times", "news.capacity", "events.latestDaysBeforeStart"]) {
      expect(error.message).toContain(field);
    }
  });

  it("refuses something that is not an object", () => {
    expect(thrown(() => parseSlotConfig("08:00"))).toBeInstanceOf(SlotConfigError);
  });
});

describe("isTimeZone (C3)", () => {
  it.each([
    [LONDON, true],
    [NEW_YORK, true],
    ["UTC", true],
    ["Mars/Olympus_Mons", false],
    ["", false],
  ])("%s is a time zone: %s", (zone, expected) => {
    expect(isTimeZone(zone)).toBe(expected);
  });
});

describe("slotsBetween (C4)", () => {
  it.each([
    ["London in summer", LONDON, "2030-05-02T00:00:00Z", ["2030-05-02T07:00:00.000Z", "2030-05-02T11:00:00.000Z", "2030-05-02T16:00:00.000Z"]],
    ["London in winter", LONDON, "2030-01-15T00:00:00Z", ["2030-01-15T08:00:00.000Z", "2030-01-15T12:00:00.000Z", "2030-01-15T17:00:00.000Z"]],
    ["New York in summer", NEW_YORK, "2030-05-02T04:00:00Z", ["2030-05-02T12:00:00.000Z", "2030-05-02T16:00:00.000Z", "2030-05-02T21:00:00.000Z"]],
    ["New York in winter", NEW_YORK, "2030-01-15T05:00:00Z", ["2030-01-15T13:00:00.000Z", "2030-01-15T17:00:00.000Z", "2030-01-15T22:00:00.000Z"]],
  ])("gives the three news slots of a local day in %s", (_name, zone, fromIso, expected) => {
    const from = at(fromIso);
    const to = new Date(from.getTime() + 24 * 3600 * 1000);
    expect(isos(slotsBetween(DEFAULT_SLOT_CONFIG, zone, from, to))).toEqual(expected);
  });

  it.each([
    ["London, the day before summer time", LONDON, "2030-03-30T08:00:00.000Z"],
    ["London, the day summer time starts", LONDON, "2030-03-31T07:00:00.000Z"],
    ["London, the day before summer time ends", LONDON, "2030-10-26T07:00:00.000Z"],
    ["London, the day summer time ends", LONDON, "2030-10-27T08:00:00.000Z"],
    ["New York, the day before daylight time", NEW_YORK, "2030-03-09T13:00:00.000Z"],
    ["New York, the day daylight time starts", NEW_YORK, "2030-03-10T12:00:00.000Z"],
    ["New York, the day before daylight time ends", NEW_YORK, "2030-11-02T12:00:00.000Z"],
    ["New York, the day daylight time ends", NEW_YORK, "2030-11-03T13:00:00.000Z"],
  ])("puts 08:00 local at the right instant: %s", (_name, zone, expected) => {
    const day = expected.slice(0, 10);
    const from = at(`${day}T00:00:00Z`);
    const to = at(`${day}T23:59:59Z`);
    const config8 = config({ times: ["08:00"] });
    expect(isos(slotsBetween(config8, zone, from, to))).toEqual([expected]);
  });

  it("includes from and excludes to", () => {
    const slots = slotsBetween(DEFAULT_SLOT_CONFIG, LONDON, at("2030-05-02T07:00:00Z"), at("2030-05-02T16:00:00Z"));
    expect(isos(slots)).toEqual(["2030-05-02T07:00:00.000Z", "2030-05-02T11:00:00.000Z"]);
  });

  it("answers ascending slots across several days", () => {
    const slots = slotsBetween(config({ times: ["08:00"] }), LONDON, at("2030-05-01T12:00:00Z"), at("2030-05-04T12:00:00Z"));
    expect(isos(slots)).toEqual(["2030-05-02T07:00:00.000Z", "2030-05-03T07:00:00.000Z", "2030-05-04T07:00:00.000Z"]);
  });

  it("gives a time in the spring gap once, at or after the end of the gap", () => {
    // 01:30 does not exist in London on 31 March 2030: clocks go from 01:00 GMT to 02:00 BST (01:00Z).
    const slots = slotsBetween(config({ times: ["01:30"] }), LONDON, at("2030-03-30T23:00:00Z"), at("2030-03-31T22:59:59Z"));
    expect(slots).toHaveLength(1);
    const only = (slots[0] as Date).getTime();
    expect(only).toBeGreaterThanOrEqual(Date.parse("2030-03-31T01:00:00Z"));
    expect(only).toBeLessThanOrEqual(Date.parse("2030-03-31T01:30:00Z"));
  });

  it("gives a time that happens twice once, at the earlier instant", () => {
    // 01:30 happens at 00:30Z (BST) and again at 01:30Z (GMT) in London on 27 October 2030.
    const slots = slotsBetween(config({ times: ["01:30"] }), LONDON, at("2030-10-26T23:00:00Z"), at("2030-10-27T23:59:59Z"));
    expect(isos(slots)).toEqual(["2030-10-27T00:30:00.000Z"]);
  });
});

describe("nextSlotAfter (C5)", () => {
  it.each([
    ["between two slots", LONDON, "2030-05-02T09:00:00Z", "2030-05-02T11:00:00.000Z"],
    ["exactly at a slot (strictly later)", LONDON, "2030-05-02T07:00:00Z", "2030-05-02T11:00:00.000Z"],
    ["after the last slot of the day", LONDON, "2030-05-02T16:30:00Z", "2030-05-03T07:00:00.000Z"],
    ["after local midnight, still the day before in UTC", LONDON, "2030-05-02T23:30:00Z", "2030-05-03T07:00:00.000Z"],
    ["New York, after the last slot", NEW_YORK, "2030-05-02T21:30:00Z", "2030-05-03T12:00:00.000Z"],
    ["New York, before local midnight, the next day in UTC", NEW_YORK, "2030-05-03T02:00:00Z", "2030-05-03T12:00:00.000Z"],
    ["across the London clock change", LONDON, "2030-03-30T17:30:00Z", "2030-03-31T07:00:00.000Z"],
  ])("%s", (_name, zone, afterIso, expected) => {
    expect(nextSlotAfter(DEFAULT_SLOT_CONFIG, zone, at(afterIso)).toISOString()).toBe(expected);
  });
});

describe("isSlot (C5)", () => {
  it.each([
    ["2030-05-02T07:00:00Z", LONDON, true],
    ["2030-05-02T11:00:00Z", LONDON, true],
    ["2030-05-02T07:00:01Z", LONDON, false],
    ["2030-05-02T08:00:00Z", LONDON, false],
    ["2030-01-15T08:00:00Z", LONDON, true],
    ["2030-05-02T12:00:00Z", NEW_YORK, true],
    ["2030-05-02T07:00:00Z", NEW_YORK, false],
  ])("%s in %s is a slot: %s", (iso, zone, expected) => {
    expect(isSlot(DEFAULT_SLOT_CONFIG, zone, at(iso))).toBe(expected);
  });
});

describe("eventDue (C6)", () => {
  const event = { startsAt: "2030-05-10T18:00:00+01:00" };

  it("is due at the staging time and not late before the deadline", () => {
    const due = eventDue(config({ latestDaysBeforeStart: 3 }), event, at("2030-05-02T09:00:00Z"));
    expect(due.due.toISOString()).toBe("2030-05-02T09:00:00.000Z");
    expect(due.deadline.toISOString()).toBe("2030-05-07T17:00:00.000Z");
    expect(due.late).toBe(false);
  });

  it("is late when staged after the deadline, and still due at the staging time", () => {
    const due = eventDue(config({ latestDaysBeforeStart: 3 }), event, at("2030-05-08T09:00:00Z"));
    expect(due.due.toISOString()).toBe("2030-05-08T09:00:00.000Z");
    expect(due.deadline.toISOString()).toBe("2030-05-07T17:00:00.000Z");
    expect(due.late).toBe(true);
  });

  it("has the start as the deadline with the default of no days", () => {
    const due = eventDue(DEFAULT_SLOT_CONFIG, event, at("2030-05-10T16:00:00Z"));
    expect(due.deadline.toISOString()).toBe("2030-05-10T17:00:00.000Z");
    expect(due.late).toBe(false);
  });
});

describe("isEnded, the site's rule (C7)", () => {
  const timed = { startsAt: "2030-05-10T18:00:00+01:00", endsAt: "2030-05-10T23:00:00+01:00", allDay: false };
  const noEnd = { startsAt: "2030-05-15T19:30:00+01:00", allDay: false };
  const allDay = { startsAt: "2030-05-18T00:00:00+01:00", endsAt: "2030-05-19T00:00:00+01:00", allDay: true };
  const allDayNoEnd = { startsAt: "2030-05-18T00:00:00+01:00", allDay: true };

  it.each([
    ["a timed event one second before its end", timed, "2030-05-10T21:59:59Z", false],
    ["a timed event at its end", timed, "2030-05-10T22:00:00Z", true],
    ["an event with no end on its local day at 23:59", noEnd, "2030-05-15T22:59:00Z", false],
    ["an event with no end at local midnight after", noEnd, "2030-05-15T23:00:00Z", true],
    ["an all-day event at 23:30 local on its last day", allDay, "2030-05-19T22:30:00Z", false],
    ["an all-day event at 00:00 local the day after its last day", allDay, "2030-05-19T23:00:00Z", true],
    ["an all-day event with no end, during its day", allDayNoEnd, "2030-05-18T12:00:00Z", false],
    ["an all-day event with no end, the next local day", allDayNoEnd, "2030-05-18T23:00:00Z", true],
  ])("%s: %s", (_name, event, nowIso, expected) => {
    expect(isEnded(event, LONDON, at(nowIso))).toBe(expected);
  });

  it("uses the region's local date, not UTC's", () => {
    // The end, 2030-05-18T23:00Z, falls on the 18th in New York and on the 19th in London.
    expect(isEnded(allDay, NEW_YORK, at("2030-05-19T03:30:00Z"))).toBe(false);
    expect(isEnded(allDay, NEW_YORK, at("2030-05-19T04:00:00Z"))).toBe(true);
    expect(isEnded(allDay, LONDON, at("2030-05-19T04:00:00Z"))).toBe(false);
  });
});

describe("localText (C4)", () => {
  it.each([
    ["2030-05-02T07:00:00Z", LONDON, "2030-05-02T08:00+01:00"],
    ["2030-01-15T08:00:00Z", LONDON, "2030-01-15T08:00+00:00"],
    ["2030-05-02T12:00:00Z", NEW_YORK, "2030-05-02T08:00-04:00"],
    ["2030-01-15T13:00:00Z", NEW_YORK, "2030-01-15T08:00-05:00"],
    ["2030-05-02T23:30:00Z", LONDON, "2030-05-03T00:30+01:00"],
  ])("writes %s in %s as %s", (iso, zone, expected) => {
    expect(localText(at(iso), zone)).toBe(expected);
  });
});
