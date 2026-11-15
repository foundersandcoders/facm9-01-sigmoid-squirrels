// The content server process: the app over a store, bound to loopback only.
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { createEmdashPublisher } from "./emdash-publisher";
import { ContentStore } from "./store";
import { createUrlChecker, DEFAULT_URL_TIMEOUT_MS } from "./url-checker";

export const DEFAULT_PORT = 8788;
export const DEFAULT_DB = "data/content.duckdb";
const HOSTNAME = "127.0.0.1";

export async function startServer(options: {
  port: number;
  dbPath: string;
  urlTimeoutMs?: number;
  /** Where draft runs write. Without it, draft runs answer 503. */
  emdash?: { url: string; token: string };
}): Promise<{ port: number; address: string; close: () => Promise<void> }> {
  const store = await ContentStore.open(options.dbPath);
  const checkUrl = createUrlChecker({
    fetch: globalThis.fetch,
    timeoutMs: options.urlTimeoutMs ?? DEFAULT_URL_TIMEOUT_MS,
  });
  const app = createApp(store, {
    checkUrl,
    ...(options.emdash
      ? {
          publisher: createEmdashPublisher({
            fetch: globalThis.fetch,
            baseUrl: options.emdash.url,
            token: options.emdash.token,
          }),
        }
      : {}),
  });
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
          server.close((error) => {
            store.close();
            if (error) reject(error);
            else resolve();
          });
        }),
    };
  } catch (error) {
    store.close();
    throw error;
  }
}
