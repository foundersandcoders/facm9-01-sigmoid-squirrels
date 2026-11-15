/**
 * The start command: `pnpm platform:dev`. Starts the site and the content server together, every
 * port from configuration (SITE_PORT, CONTENT_PORT); the content server writes to this site unless
 * EMDASH_URL is set. EMDASH_TOKEN is passed through only when set; this command never makes one.
 * All decisions live in platform-env.ts and supervise.ts; this file only wires them together.
 */
import { assertPortFree } from "../../site/src/lib/site-env";
import { planPlatform, type PlatformPlan } from "./platform-env";
import { realStart, supervise } from "./supervise";

// Both parts listen on IPv4 loopback only.
const HOST = "127.0.0.1";

let plan: PlatformPlan;
try {
  plan = planPlatform(process.env);
  await assertPortFree(plan.sitePort, HOST, "SITE_PORT");
  await assertPortFree(plan.contentPort, HOST, "CONTENT_PORT");
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

console.log(`site on http://${HOST}:${plan.sitePort}`);
console.log(`content server on http://${HOST}:${plan.contentPort}`);

const code = await supervise(plan.children, {
  start: realStart,
  onSignal: (handler) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => handler(signal));
  },
});
process.exit(code);
