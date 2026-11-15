// @vitest-environment node
// The EmDash publisher (C31, C32) over an injected fetch that records each request and answers from
// a queue. No socket is opened.
import { describe, expect, it } from "vitest";
import { createEmdashPublisher } from "./emdash-publisher";
import type { CreateDraftInput, UpdateDraftInput } from "./publisher";

const TOKEN = "ec_pat_test_secret";
const BASE = "http://emdash.test";

type Obj = Record<string, unknown>;

interface Request {
  url: string;
  method: string;
  headers: Headers;
  body: Obj | undefined;
}

type Answer = Response | Error;

function reply(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(answers: Answer[]): { fetch: typeof fetch; requests: Request[] } {
  const requests: Request[] = [];
  const queue = [...answers];
  const fetchFn = async (input: string | URL | globalThis.Request, init?: RequestInit) => {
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
  return { fetch: fetchFn as typeof fetch, requests };
}

function publisherWith(answers: Answer[], baseUrl = BASE) {
  const fake = fakeFetch(answers);
  return { publisher: createEmdashPublisher({ fetch: fake.fetch, baseUrl, token: TOKEN }), requests: fake.requests };
}

const DATA = { title: "Lantern evening on the quay", summary: "Lanterns on the quay.", all_day: false };

function createInput(changes: Partial<CreateDraftInput> = {}): CreateDraftInput {
  return {
    collection: "events",
    slug: "lantern-evening-on-the-quay-item1",
    data: DATA,
    categories: [],
    tags: [],
    ...changes,
  };
}

function updateInput(changes: Partial<UpdateDraftInput> = {}): UpdateDraftInput {
  return { collection: "events", entryId: "e1", data: DATA, expectedRev: "r1", ...changes };
}

const CREATED = () => reply(201, { data: { item: { id: "e1", slug: "lantern-evening-on-the-quay-item1" }, _rev: "r1" } });

function term(id: string, slug: string, label: string, children: unknown[] = []) {
  return { id, name: slug, slug, label, parentId: null, count: 0, children };
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

describe("createDraft", () => {
  it("posts a draft with the token and answers the entry id and rev", async () => {
    const { publisher, requests } = publisherWith([CREATED()]);
    const created = await publisher.createDraft(createInput());
    expect(created).toEqual({ entryId: "e1", rev: "r1", unassigned: [] });
    expect(requests).toHaveLength(1);
    const [post] = requests as [Request];
    expect(post.method).toBe("POST");
    expect(post.url).toBe(`${BASE}/_emdash/api/content/events`);
    expect(post.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(post.headers.get("content-type")).toContain("application/json");
    expect(post.body).toMatchObject({ status: "draft", slug: "lantern-evening-on-the-quay-item1", data: DATA });
  });

  it("posts to the news collection for a news draft", async () => {
    const { publisher, requests } = publisherWith([CREATED()]);
    await publisher.createDraft(createInput({ collection: "news" }));
    expect(requests[0]?.url).toBe(`${BASE}/_emdash/api/content/news`);
  });

  it("assigns the names that match existing terms and answers the others as unassigned", async () => {
    const { publisher, requests } = publisherWith([
      CREATED(),
      reply(200, {
        data: {
          terms: [term("t-music", "music", "Music", [term("t-jazz", "jazz", "Jazz")]), term("t-com", "community", "Community")],
        },
      }),
      reply(200, { data: {} }),
    ]);
    const created = await publisher.createDraft(createInput({ categories: ["Music", " jazz ", "festival"] }));
    expect(created).toEqual({ entryId: "e1", rev: "r1", unassigned: ["festival"] });

    expect(requests).toHaveLength(3);
    const [, list, set] = requests as [Request, Request, Request];
    expect(list.method).toBe("GET");
    expect(list.url).toBe(`${BASE}/_emdash/api/taxonomies/category/terms`);
    expect(list.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(set.method).toBe("POST");
    expect(set.url).toBe(`${BASE}/_emdash/api/content/events/e1/terms/category`);
    expect(set.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect([...((set.body?.termIds as string[]) ?? [])].sort()).toEqual(["t-jazz", "t-music"]);
  });

  it("matches a term by its label as well as its slug", async () => {
    const { publisher, requests } = publisherWith([
      CREATED(),
      reply(200, { data: { terms: [term("t-out", "outdoors", "Out of doors")] } }),
      reply(200, { data: {} }),
    ]);
    const created = await publisher.createDraft(createInput({ tags: ["out of doors"] }));
    expect(created.unassigned).toEqual([]);
    expect(requests[1]?.url).toBe(`${BASE}/_emdash/api/taxonomies/tag/terms`);
    expect(requests[2]?.url).toBe(`${BASE}/_emdash/api/content/events/e1/terms/tag`);
    expect(requests[2]?.body).toEqual({ termIds: ["t-out"] });
  });

  it("sends no set request when no name matches", async () => {
    const { publisher, requests } = publisherWith([CREATED(), reply(200, { data: { terms: [term("t-music", "music", "Music")] } })]);
    const created = await publisher.createDraft(createInput({ tags: ["lanterns"] }));
    expect(created).toEqual({ entryId: "e1", rev: "r1", unassigned: ["lanterns"] });
    expect(requests).toHaveLength(2);
  });

  it("still resolves when the terms list fails, with that taxonomy's names unassigned", async () => {
    const { publisher } = publisherWith([CREATED(), reply(500, { error: { code: "TERM_LIST_ERROR", message: "x" } })]);
    const created = await publisher.createDraft(createInput({ categories: ["Music", "festival"] }));
    expect(created.entryId).toBe("e1");
    expect(created.rev).toBe("r1");
    expect([...created.unassigned].sort()).toEqual(["Music", "festival"]);
  });

  it("still resolves when the set request fails, with that taxonomy's names unassigned", async () => {
    const { publisher } = publisherWith([
      CREATED(),
      reply(200, { data: { terms: [term("t-music", "music", "Music")] } }),
      reply(500, { error: { code: "INTERNAL", message: "x" } }),
    ]);
    const created = await publisher.createDraft(createInput({ categories: ["Music"] }));
    expect(created).toEqual({ entryId: "e1", rev: "r1", unassigned: ["Music"] });
  });

  it("rejects a 2xx answer without a rev", async () => {
    const { publisher } = publisherWith([reply(201, { data: { item: { id: "e1" } } })]);
    expect(await rejection(publisher.createDraft(createInput()))).toBeInstanceOf(Error);
  });

  it("rejects a 2xx answer without an id", async () => {
    const { publisher } = publisherWith([reply(201, { data: { item: {}, _rev: "r1" } })]);
    expect(await rejection(publisher.createDraft(createInput()))).toBeInstanceOf(Error);
  });
});

describe("updateDraft", () => {
  it("puts a draft with the expected rev and no slug, and answers the new rev", async () => {
    const { publisher, requests } = publisherWith([reply(200, { data: { item: { id: "e1" }, _rev: "r2" } })]);
    expect(await publisher.updateDraft(updateInput())).toEqual({ outcome: "updated", rev: "r2" });
    expect(requests).toHaveLength(1);
    const [put] = requests as [Request];
    expect(put.method).toBe("PUT");
    expect(put.url).toBe(`${BASE}/_emdash/api/content/events/e1`);
    expect(put.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(put.body).toMatchObject({ status: "draft", _rev: "r1", data: DATA });
    expect(put.body).not.toHaveProperty("slug");
  });

  it("answers conflict for a 409", async () => {
    const { publisher } = publisherWith([reply(409, { error: { code: "CONFLICT", message: "stale" } })]);
    expect(await publisher.updateDraft(updateInput())).toEqual({ outcome: "conflict" });
  });

  it("answers not_found for a 404", async () => {
    const { publisher } = publisherWith([reply(404, { error: { code: "NOT_FOUND", message: "gone" } })]);
    expect(await publisher.updateDraft(updateInput())).toEqual({ outcome: "not_found" });
  });

  it("encodes the entry id in the path", async () => {
    const { publisher, requests } = publisherWith([reply(200, { data: { item: { id: "a/b" }, _rev: "r2" } })]);
    await publisher.updateDraft(updateInput({ entryId: "a/b" }));
    expect(requests[0]?.url).toBe(`${BASE}/_emdash/api/content/events/a%2Fb`);
  });
});

describe("refusals and errors", () => {
  it.each([401, 403, 500])("rejects a %i on create without the token in the message", async (status) => {
    const { publisher } = publisherWith([reply(status, { error: { code: "REFUSED", message: "No" } })]);
    const error = await rejection(publisher.createDraft(createInput()));
    expect(error.message).toContain(String(status));
    expect(error.message).toContain("POST");
    expect(error.message).toContain("/_emdash/api/content/events");
    expect(error.message).not.toContain(TOKEN);
  });

  it.each([401, 403, 500])("rejects a %i on update without the token in the message", async (status) => {
    const { publisher } = publisherWith([reply(status, { error: { code: "REFUSED", message: "No" } })]);
    const error = await rejection(publisher.updateDraft(updateInput()));
    expect(error.message).toContain(String(status));
    expect(error.message).toContain("PUT");
    expect(error.message).not.toContain(TOKEN);
  });

  it("names the answer's error code", async () => {
    const { publisher } = publisherWith([reply(403, { error: { code: "FORBIDDEN", message: "No" } })]);
    const error = await rejection(publisher.createDraft(createInput()));
    expect(error.message).toContain("FORBIDDEN");
  });

  it("rejects when fetch rejects, with its text and without the token", async () => {
    const { publisher } = publisherWith([new TypeError("connect ECONNREFUSED 127.0.0.1:4321")]);
    const error = await rejection(publisher.createDraft(createInput()));
    expect(error.message).toContain("connect ECONNREFUSED 127.0.0.1:4321");
    expect(error.message).not.toContain(TOKEN);
  });

  it("rejects an update when fetch rejects", async () => {
    const { publisher } = publisherWith([new TypeError("fetch failed")]);
    const error = await rejection(publisher.updateDraft(updateInput()));
    expect(error.message).toContain("fetch failed");
    expect(error.message).not.toContain(TOKEN);
  });
});

describe("the base URL", () => {
  it("gives the same request URLs with a trailing slash", async () => {
    const { publisher, requests } = publisherWith(
      [CREATED(), reply(200, { data: { item: { id: "e1" }, _rev: "r2" } })],
      `${BASE}/`,
    );
    await publisher.createDraft(createInput());
    await publisher.updateDraft(updateInput());
    expect(requests.map((r) => r.url)).toEqual([
      `${BASE}/_emdash/api/content/events`,
      `${BASE}/_emdash/api/content/events/e1`,
    ]);
  });
});
