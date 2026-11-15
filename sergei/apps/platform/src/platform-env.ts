// The start command's decisions, pure: an environment in, the two children to start out.
// Port defaults stay with their owners (the site's sitePort, the content server's contentPort).
import { contentPort } from "../../content/src/config";
import { sitePort } from "../../site/src/lib/site-env";

export type Env = Record<string, string | undefined>;

export interface ChildSpec {
  name: "site" | "content";
  command: string;
  args: string[];
  env: Env;
}

/** The ports and the children to start, site first. */
export interface PlatformPlan {
  sitePort: number;
  contentPort: number;
  children: [ChildSpec, ChildSpec];
}

/** A setting the start command refuses; the message names the variable(s). */
export class PlatformConfigError extends Error {
  override name = "PlatformConfigError";
}

function port(read: (env: Env) => number, env: Env): number {
  try {
    return read(env);
  } catch (error) {
    throw new PlatformConfigError((error as Error).message, { cause: error });
  }
}

/** Throws PlatformConfigError naming the variable(s) when a port is wrong or both ports are equal. */
export function planPlatform(env: Env): PlatformPlan {
  const site = port(sitePort, env);
  const content = port(contentPort, env);
  if (content === 0) {
    throw new PlatformConfigError(`CONTENT_PORT must be a whole number from 1 to 65535 (got "${env.CONTENT_PORT ?? ""}")`);
  }
  if (site === content) {
    throw new PlatformConfigError(`SITE_PORT and CONTENT_PORT must differ (both are ${site})`);
  }
  const emdashUrl = env.EMDASH_URL || `http://127.0.0.1:${site}`;
  return {
    sitePort: site,
    contentPort: content,
    children: [
      { name: "site", command: "pnpm", args: ["run", "site:dev"], env: { ...env, SITE_PORT: String(site) } },
      {
        name: "content",
        command: "pnpm",
        args: ["run", "content:server"],
        env: { ...env, CONTENT_PORT: String(content), EMDASH_URL: emdashUrl },
      },
    ],
  };
}
