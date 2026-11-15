// @vitest-environment node
// The real URL checker with a fake fetch: no socket is opened (C35).
import { describe, expect, it } from "vitest";
import { createUrlChecker, DEFAULT_URL_TIMEOUT_MS } from "./url-checker";

type Call = { url: string; init: RequestInit | undefined };
type Step = number | Error;

function fakeFetch(steps: Step[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...steps];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    const step = queue.shift();
    if (step === undefined) throw new Error("fake fetch called too often");
    if (step instanceof Error) throw step;
    return new Response(null, { status: step });
  };
  return { fetch: fn as typeof fetch, calls };
}

const URL_A = "https://news.example/quay/lantern-evening";

describe("createUrlChecker", () => {
  it("defaults to a ten second timeout", () => {
    expect(DEFAULT_URL_TIMEOUT_MS).toBe(10_000);
  });

  it.each([200, 301, 404])("answers a %i with one HEAD request that follows no redirect", async (status) => {
    const fake = fakeFetch([status]);
    const check = createUrlChecker({ fetch: fake.fetch, timeoutMs: 5000 });
    await expect(check(URL_A)).resolves.toEqual({ status });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe(URL_A);
    expect(fake.calls[0]?.init).toMatchObject({ method: "HEAD", redirect: "manual" });
    expect(fake.calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([405, 501])("asks again with GET after a %i", async (first) => {
    const fake = fakeFetch([first, 200]);
    const check = createUrlChecker({ fetch: fake.fetch, timeoutMs: 5000 });
    await expect(check(URL_A)).resolves.toEqual({ status: 200 });
    expect(fake.calls.map((c) => c.init?.method)).toEqual(["HEAD", "GET"]);
    expect(fake.calls[1]?.init).toMatchObject({ redirect: "manual" });
  });

  it("takes the GET answer even when it is 405 again", async () => {
    const fake = fakeFetch([405, 405]);
    const check = createUrlChecker({ fetch: fake.fetch, timeoutMs: 5000 });
    await expect(check(URL_A)).resolves.toEqual({ status: 405 });
    expect(fake.calls).toHaveLength(2);
  });

  it("answers an error for a failed request", async () => {
    const fake = fakeFetch([new TypeError("fetch failed")]);
    const check = createUrlChecker({ fetch: fake.fetch, timeoutMs: 5000 });
    const answer = await check(URL_A);
    expect(answer).toEqual({ error: expect.stringContaining("fetch failed") });
  });

  it("answers a timeout with the configured time", async () => {
    const fake = fakeFetch([new DOMException("The operation timed out.", "TimeoutError")]);
    const check = createUrlChecker({ fetch: fake.fetch, timeoutMs: 2500 });
    const answer = await check(URL_A);
    expect(answer).toHaveProperty("error");
    const error = (answer as { error: string }).error;
    expect(error).toContain("Timed out");
    expect(error).toContain("2500");
  });

  it.each(["ftp://files.example/a", "not a url"])("refuses %s without a request", async (url) => {
    const fake = fakeFetch([200]);
    const check = createUrlChecker({ fetch: fake.fetch, timeoutMs: 5000 });
    const answer = await check(url);
    expect(answer).toEqual({ error: expect.any(String) });
    expect(fake.calls).toEqual([]);
  });
});
