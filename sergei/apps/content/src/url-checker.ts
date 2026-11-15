/**
 * The real URL checker: asks a source URL with `HEAD` (then `GET` when `HEAD` is not allowed),
 * follows no redirect and gives up after a timeout. The only code in the content server that calls
 * the network. The returned function never rejects.
 */
import type { UrlAnswer } from "./checks";

export type UrlChecker = (url: string) => Promise<UrlAnswer>;

export const DEFAULT_URL_TIMEOUT_MS = 10_000;

function isHttp(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function createUrlChecker(options: { fetch: typeof fetch; timeoutMs: number }): UrlChecker {
  const { fetch: doFetch, timeoutMs } = options;
  const ask = (url: string, method: "HEAD" | "GET") =>
    doFetch(url, { method, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });

  return async (url) => {
    if (!isHttp(url)) return { error: "Not an http or https URL" };
    try {
      let res = await ask(url, "HEAD");
      if (res.status === 405 || res.status === 501) {
        res = await ask(url, "GET");
        await res.body?.cancel().catch(() => undefined);
      }
      return { status: res.status };
    } catch (error) {
      const name = (error as { name?: unknown } | null)?.name;
      if (name === "TimeoutError" || name === "AbortError") return { error: `Timed out after ${timeoutMs} ms` };
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };
}
