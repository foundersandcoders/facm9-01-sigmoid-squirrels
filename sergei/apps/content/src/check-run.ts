/**
 * A check run: one pass of every editorial check over every item at received. URLs are asked
 * outside any transaction; each result is written only if the item has not changed meanwhile.
 */
import type { CheckResult, CheckRunDoc } from "./api";
import { checkItem, type UrlAnswer } from "./checks";
import type { ContentStore } from "./store";
import type { UrlChecker } from "./url-checker";

export interface CheckRunDeps {
  now: () => Date;
  checkUrl: UrlChecker;
  actor: string;
}

const URL_CONCURRENCY = 4;

async function askSafely(checkUrl: UrlChecker, url: string): Promise<UrlAnswer> {
  try {
    return await checkUrl(url);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Asks each URL once, at most URL_CONCURRENCY at a time. */
async function askAll(urls: string[], checkUrl: UrlChecker): Promise<Map<string, UrlAnswer>> {
  const answers = new Map<string, UrlAnswer>();
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++] as string;
      answers.set(url, await askSafely(checkUrl, url));
    }
  };
  await Promise.all(Array.from({ length: Math.min(URL_CONCURRENCY, urls.length) }, worker));
  return answers;
}

export async function runChecks(store: ContentStore, deps: CheckRunDeps): Promise<CheckRunDoc> {
  const { items, publishedKeys } = await store.checkWork();
  if (items.length === 0) return { results: [], checked: 0, rejected: 0 };

  const at = deps.now();
  const urls = [...new Set(items.flatMap((item) => item.research.sources.map((s) => s.url)))];
  const urlAnswers = await askAll(urls, deps.checkUrl);
  const keys = new Set(publishedKeys);

  const results: CheckResult[] = [];
  for (const item of items) {
    const failures = checkItem({
      item: item.research,
      briefId: item.briefId,
      brief: item.brief,
      now: at,
      urlAnswers,
      publishedKeys: keys,
    });
    const stage = failures.length ? "rejected" : "checked";
    const reason = failures.length
      ? `Failed the editorial checks: ${failures.map((f) => `${f.check}: ${f.message}`).join("; ")}`
      : "Passed the editorial checks";
    const written = await store.moveItem(item.id, {
      to: stage,
      actor: deps.actor,
      at: at.toISOString(),
      reason,
      failures,
      ifUnchangedSince: item.updatedAt,
    });
    if (written.ok) results.push({ itemId: item.id, externalId: item.externalId, stage, failures });
  }

  return {
    results,
    checked: results.filter((r) => r.stage === "checked").length,
    rejected: results.filter((r) => r.stage === "rejected").length,
  };
}
