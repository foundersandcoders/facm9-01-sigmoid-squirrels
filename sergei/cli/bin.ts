/** Entry point: `pnpm factory <command>` (or `tsx cli/bin.ts`). */
import { runCli } from "./factory";

const code = await runCli(process.argv.slice(2), {
  fetch: (url, init) => fetch(url, init),
  env: process.env,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
});
process.exitCode = code;
