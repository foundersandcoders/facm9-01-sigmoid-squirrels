// The content server process: the app over a store, bound to loopback only, with the cycle timer.
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { ACTOR_HEADER, SCHEDULER_ACTOR } from "./api";
import { createApp } from "./app";
import { createEmdashPublisher } from "./emdash-publisher";
import type { Publisher } from "./publisher";
import type { SlotConfig } from "./slot-calendar";
import { ContentStore } from "./store";
import { createUrlChecker, DEFAULT_URL_TIMEOUT_MS, type UrlChecker } from "./url-checker";

export { DEFAULT_PORT } from "./config";
export const DEFAULT_DB = "data/content.duckdb";
export const DEFAULT_CYCLE_INTERVAL_MS = 60_000;
const HOSTNAME = "127.0.0.1";

/** Calls `fn` every `ms`; the answer stops it. */
export type Every = (fn: () => Promise<void>, ms: number) => () => void;

const everyInterval: Every = (fn, ms) => {
  const timer = setInterval(() => void fn(), ms);
  timer.unref();
  return () => clearInterval(timer);
};

export async function startServer(options: {
  port: number;
  dbPath: string;
  urlTimeoutMs?: number;
  /** Where draft runs and the cycle write. Without it (and without `publisher`), those routes answer 503. */
  emdash?: { url: string; token: string };
  /** Used instead of `emdash` when given (tests pass the fake). */
  publisher?: Publisher;
  slots?: SlotConfig;
  timeZone?: string;
  now?: () => Date;
  /** Used instead of the real URL checker when given (a test over invented hosts). */
  checkUrl?: UrlChecker;
  /** The cycle timer: a cycle run every `intervalMs` (0: no timer). No timer without a publisher. */
  cycle?: { intervalMs: number; every?: Every; log?: (text: string) => void };
}): Promise<{ port: number; address: string; close: () => Promise<void> }> {
  const store = await ContentStore.open(options.dbPath);
  const checkUrl =
    options.checkUrl ??
    createUrlChecker({
      fetch: globalThis.fetch,
      timeoutMs: options.urlTimeoutMs ?? DEFAULT_URL_TIMEOUT_MS,
    });
  const publisher =
    options.publisher ??
    (options.emdash
      ? createEmdashPublisher({ fetch: globalThis.fetch, baseUrl: options.emdash.url, token: options.emdash.token })
      : undefined);
  const app = createApp(store, {
    checkUrl,
    ...(publisher ? { publisher } : {}),
    ...(options.slots ? { slots: options.slots } : {}),
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    ...(options.now ? { now: options.now } : {}),
  });

  const intervalMs = options.cycle?.intervalMs ?? DEFAULT_CYCLE_INTERVAL_MS;
  const log = options.cycle?.log ?? ((text: string) => console.error(text));
  let stopTimer: (() => void) | undefined;
  if (publisher && intervalMs > 0) {
    let running = false;
    // A client of the HTTP interface: the same route an operator calls, under the actor scheduler.
    const tick = async (): Promise<void> => {
      if (running) return;
      running = true;
      try {
        const res = await app.fetch(
          new Request("http://content/api/cycle", { method: "POST", headers: { [ACTOR_HEADER]: SCHEDULER_ACTOR } }),
        );
        if (res.status !== 200) log(`cycle run answered ${res.status}: ${await res.text()}`);
      } catch (error) {
        log(`cycle run failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        running = false;
      }
    };
    stopTimer = (options.cycle?.every ?? everyInterval)(tick, intervalMs);
  }

  try {
    const { server, info } = await new Promise<{ server: ReturnType<typeof serve>; info: AddressInfo }>((resolve, reject) => {
      const listening = serve({ fetch: app.fetch, port: options.port, hostname: HOSTNAME }, (bound) =>
        resolve({ server: listening, info: bound }),
      );
      listening.once("error", reject);
    });
    return {
      port: info.port,
      address: info.address,
      close: () =>
        new Promise<void>((resolve, reject) => {
          stopTimer?.();
          server.close((error) => {
            store.close();
            if (error) reject(error);
            else resolve();
          });
        }),
    };
  } catch (error) {
    stopTimer?.();
    store.close();
    throw error;
  }
}
