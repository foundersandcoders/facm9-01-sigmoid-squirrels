// @vitest-environment node
// The EmDash publisher's cycle operations (C45): read, schedule, clear the schedule, publish and
// unpublish, over an injected fetch that records each request and answers from a queue.
import { describe, expect, it } from "vitest";
import { createEmdashPublisher } from "./emdash-publisher";
import type { EntryRef } from "./publisher";

const TOKEN = "ec_pat_test_secret";
const BASE = "http://emdash.test";
const REF: EntryRef = { collection: "news", entryId: "e1" };
const ENTRY_URL = `${BASE}/_emdash/api/content/news/e1`;
const AT = "2030-05-02T11:00:00.000Z";

type Obj = Record<string, unknown>;

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: Obj | undefined;
}

function reply(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function publisherWith(answers: (Response | Error)[]) {
  const requests: Sent[] = [];
  const queue = [...answers];
  const fetchFn = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const raw = init?.body;
    requests.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers),
      body: typeof raw === "string" && raw !== "" ? (JSON.parse(raw) as Obj) : undefined,
    });
    const next = queue.shift();
    if (!next) throw new Error(`no answer queued for ${url}`);
    if (next instanceof Error) throw next;
    return next;
  };
  return {
    publisher: createEmdashPublisher({ fetch: fetchFn as typeof fetch, baseUrl: BASE, token: TOKEN }),
    requests,
  };
}

const item = (status: string, scheduledAt: string | null = null) => ({ id: "e1", status, scheduledAt });
const got = (status: string, rev: string, scheduledAt: string | null = null) =>
  reply(200, { data: { item: item(status, scheduledAt), _rev: rev } });
const written = (status: string, scheduledAt: string | null = null) => reply(200, { data: { item: item(status, scheduledAt) } });

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

describe("readEntry", () => {
  it("gets the entry with the token and answers its status, scheduled time and rev", async () => {
    const { publisher, requests } = publisherWith([got("scheduled", "r5", AT)]);
    expect(await publisher.readEntry(REF)).toEqual({ found: true, status: "scheduled", scheduledAt: AT, rev: "r5" });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe(ENTRY_URL);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]?.headers.get("content-type")).toBeNull();
    expect(requests[0]?.body).toBeUndefined();
  });

  it.each([
    ["published", "published"],
    ["draft", "draft"],
    ["archived", "draft"],
  ])("reads the status %s as %s", async (status, expected) => {
    const { publisher } = publisherWith([got(status, "r1")]);
    expect(await publisher.readEntry(REF)).toEqual({ found: true, status: expected, scheduledAt: null, rev: "r1" });
  });

  it("answers not found for a 404", async () => {
    const { publisher } = publisherWith([reply(404, { error: { code: "NOT_FOUND", message: "gone" } })]);
    expect(await publisher.readEntry(REF)).toEqual({ found: false });
  });
});

describe("the four writes", () => {
  it("schedule posts the time to the schedule route, then reads the new rev", async () => {
    const { publisher, requests } = publisherWith([written("scheduled", AT), got("scheduled", "r6", AT)]);
    expect(await publisher.schedule(REF, AT)).toEqual({ outcome: "done", rev: "r6" });
    expect(requests).toHaveLength(2);
    const [post, read] = requests as [Sent, Sent];
    expect(post.method).toBe("POST");
    expect(post.url).toBe(`${ENTRY_URL}/schedule`);
    expect(post.body).toEqual({ scheduledAt: AT });
    expect(post.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(post.headers.get("content-type")).toContain("application/json");
    expect(read.method).toBe("GET");
    expect(read.url).toBe(ENTRY_URL);
    expect(read.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(read.headers.get("content-type")).toBeNull();
    expect(read.body).toBeUndefined();
  });

  it("clearSchedule deletes the schedule with an empty JSON object, then reads the new rev", async () => {
    const { publisher, requests } = publisherWith([written("draft"), got("draft", "r7")]);
    expect(await publisher.clearSchedule(REF)).toEqual({ outcome: "done", rev: "r7" });
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["DELETE", `${ENTRY_URL}/schedule`],
      ["GET", ENTRY_URL],
    ]);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]?.body).toEqual({});
    expect(requests[0]?.headers.get("content-type")).toContain("application/json");
    expect(requests[1]?.headers.get("content-type")).toBeNull();
    expect(requests[1]?.body).toBeUndefined();
  });

  it("publish posts to the publish route with an empty JSON object, then reads the new rev", async () => {
    const { publisher, requests } = publisherWith([written("published"), got("published", "r8")]);
    expect(await publisher.publish(REF)).toEqual({ outcome: "done", rev: "r8" });
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["POST", `${ENTRY_URL}/publish`],
      ["GET", ENTRY_URL],
    ]);
    expect(requests[0]?.body).toEqual({});
    expect(requests[0]?.headers.get("content-type")).toContain("application/json");
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(requests[1]?.headers.get("content-type")).toBeNull();
    expect(requests[1]?.body).toBeUndefined();
  });

  it("unpublish posts to the unpublish route with an empty JSON object, then reads the new rev", async () => {
    const { publisher, requests } = publisherWith([written("draft"), got("draft", "r9")]);
    expect(await publisher.unpublish(REF)).toEqual({ outcome: "done", rev: "r9" });
    expect(requests.map((r) => [r.method, r.url])).toEqual([
      ["POST", `${ENTRY_URL}/unpublish`],
      ["GET", ENTRY_URL],
    ]);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]?.body).toEqual({});
    expect(requests[0]?.headers.get("content-type")).toContain("application/json");
    expect(requests[1]?.headers.get("content-type")).toBeNull();
    expect(requests[1]?.body).toBeUndefined();
  });

  it("uses the events collection and encodes the entry id", async () => {
    const { publisher, requests } = publisherWith([written("published"), got("published", "r2")]);
    await publisher.publish({ collection: "events", entryId: "a/b" });
    expect(requests[0]?.url).toBe(`${BASE}/_emdash/api/content/events/a%2Fb/publish`);
  });

  it.each([
    ["schedule", (p: ReturnType<typeof createEmdashPublisher>) => p.schedule(REF, AT)],
    ["clearSchedule", (p: ReturnType<typeof createEmdashPublisher>) => p.clearSchedule(REF)],
    ["publish", (p: ReturnType<typeof createEmdashPublisher>) => p.publish(REF)],
    ["unpublish", (p: ReturnType<typeof createEmdashPublisher>) => p.unpublish(REF)],
  ])("%s answers not found for a 404 and sends nothing more", async (_name, call) => {
    const { publisher, requests } = publisherWith([reply(404, { error: { code: "NOT_FOUND", message: "gone" } })]);
    expect(await call(publisher)).toEqual({ outcome: "not_found" });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["schedule", "POST", (p: ReturnType<typeof createEmdashPublisher>) => p.schedule(REF, AT)],
    ["clearSchedule", "DELETE", (p: ReturnType<typeof createEmdashPublisher>) => p.clearSchedule(REF)],
    ["publish", "POST", (p: ReturnType<typeof createEmdashPublisher>) => p.publish(REF)],
    ["unpublish", "POST", (p: ReturnType<typeof createEmdashPublisher>) => p.unpublish(REF)],
    ["readEntry", "GET", (p: ReturnType<typeof createEmdashPublisher>) => p.readEntry(REF)],
  ])("%s rejects a 500 with the status and method, without the token", async (_name, method, call) => {
    const { publisher } = publisherWith([reply(500, { error: { code: "INTERNAL", message: "boom" } })]);
    const error = await rejection(call(publisher));
    expect(error.message).toContain("500");
    expect(error.message).toContain(method);
    expect(error.message).toContain("/_emdash/api/content/news/e1");
    expect(error.message).not.toContain(TOKEN);
  });

  it("rejects when fetch rejects, without the token", async () => {
    const { publisher } = publisherWith([new TypeError("connect ECONNREFUSED 127.0.0.1:4321")]);
    const error = await rejection(publisher.publish(REF));
    expect(error.message).toContain("connect ECONNREFUSED 127.0.0.1:4321");
    expect(error.message).not.toContain(TOKEN);
  });
});
