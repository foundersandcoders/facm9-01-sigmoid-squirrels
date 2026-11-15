/** Entry point: `pnpm content <command>` (or `tsx apps/content/src/bin.ts`). */
import { readFile } from "node:fs/promises";
import { runCli } from "./cli";

const code = await runCli(process.argv.slice(2), {
  fetch: (url, init) => fetch(url, init),
  readFile: (path) => readFile(path, "utf8"),
  env: process.env,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
});
process.exitCode = code;
