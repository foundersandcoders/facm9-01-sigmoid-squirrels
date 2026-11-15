/**
 * The `content` CLI: a thin client of the content server, for operators and agents.
 *
 * - `--json` prints exactly one JSON document on stdout, also for errors (`{"error": "..."}`).
 * - Exit codes: 0 ok, 1 failed or unreachable, 2 invalid input (or any invalid item), 3 not found,
 *   4 conflict, 5 refused.
 * - Every request sends the actor (`--actor`, `CONTENT_ACTOR`, default "human") as `x-content-actor`.
 *
 * Pure: all I/O goes through `ContentIo`, so tests run it against the in-process app.
 */
import { parseArgs } from "node:util";
import type { IngestResponse, IngestResult, Issue } from "../../../packages/research-contract/src/index";
import {
  ACTOR_HEADER,
  type BriefDoc,
  type CalendarDoc,
  type CalendarItem,
  type CheckRunDoc,
  type CycleResult,
  type CycleRunDoc,
  type DraftResult,
  type DraftRunDoc,
  type ErrorDoc,
  type MoveSlotDoc,
  type PublishNowDoc,
  type StatusDoc,
} from "./api";
import type { CheckFailure } from "./checks";
import { STAGES } from "./lifecycle";

export interface ContentIo {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readFile: (path: string) => Promise<string>;
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
}

export const EXIT = { ok: 0, failed: 1, invalid: 2, notFound: 3, conflict: 4, refused: 5 } as const;

export const DEFAULT_URL = "http://127.0.0.1:8788";

class CliError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const usageError = (message: string) => new CliError(EXIT.invalid, message);

function exitFor(status: number): number {
  if (status === 400) return EXIT.invalid;
  if (status === 403) return EXIT.refused;
  if (status === 404) return EXIT.notFound;
  if (status === 409) return EXIT.conflict;
  return EXIT.failed;
}

type Flags = { json: boolean; help: boolean; url?: string; actor?: string; from?: string; to?: string };
type Api = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** Per-command string flags; a command refuses one it does not list. */
const COMMAND_OPTIONS = ["from", "to"] as const;
type CommandOption = (typeof COMMAND_OPTIONS)[number];

interface Command {
  usage: string;
  summary: string;
  args: number;
  options?: CommandOption[];
  run: (ctx: {
    api: Api;
    args: string[];
    io: ContentIo;
    options: Partial<Record<CommandOption, string>>;
  }) => Promise<{ data: unknown; text: string; code: number }>;
}

const issuesText = (issues: Issue[]) => issues.map((i) => `${i.path || "(item)"}: ${i.message}`).join("; ");

function resultLine(r: IngestResult): string {
  const index = String(r.index).padEnd(2);
  if (r.status === "accepted") return `${index} accepted   ${r.outcome.padEnd(7)}  ${r.externalId}  ${r.itemId}`;
  if (r.status === "duplicate") return `${index} duplicate  ${r.externalId}  of ${r.duplicateOf}`;
  return `${index} invalid    ${r.externalId ?? "-"}  ${issuesText(r.issues)}`;
}

function ingestText(response: IngestResponse): string {
  const { results } = response;
  const count = (status: IngestResult["status"]) => results.filter((r) => r.status === status).length;
  const outcome = (o: "created" | "updated") => results.filter((r) => r.status === "accepted" && r.outcome === o).length;
  const total = `${results.length} items: ${count("accepted")} accepted (${outcome("created")} created, ${outcome("updated")} updated), ${count("duplicate")} duplicate, ${count("invalid")} invalid`;
  return [...results.map(resultLine), total].join("\n");
}

/** Reads a file and parses it as JSON; a read error or text that is not JSON is invalid input. */
async function readJsonFile(io: ContentIo, path: string): Promise<unknown> {
  let text: string;
  try {
    text = await io.readFile(path);
  } catch (error) {
    throw usageError(`Cannot read ${path}: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw usageError(`${path} is not JSON`);
  }
}

/** One failure, indented under its item: `  check: message (path)`. */
const failureLine = (f: CheckFailure) => `  ${f.check}: ${f.message}${f.path ? ` (${f.path})` : ""}`;

function checkText(doc: CheckRunDoc): string {
  const lines = doc.results.flatMap((r) => [`${r.externalId}  ${r.stage}`, ...r.failures.map(failureLine)]);
  const total = `${doc.results.length} items: ${doc.checked} checked, ${doc.rejected} rejected`;
  return [...lines, total].join("\n");
}

function draftLine(r: DraftResult): string {
  const outcome = r.outcome.padEnd(8);
  if (r.outcome === "failed") return `${r.externalId}  ${outcome}  ${r.error ?? ""}`;
  return `${r.externalId}  ${outcome}  ${(r.collection ?? "").padEnd(6)}  ${r.entryId ?? ""}`;
}

function draftText(doc: DraftRunDoc): string {
  const total = `${doc.results.length} items: ${doc.created} created, ${doc.updated} updated, ${doc.conflicts} conflict, ${doc.failed} failed, ${doc.skipped} skipped`;
  return [...doc.results.map(draftLine), total].join("\n");
}

function cycleLine(r: CycleResult): string {
  const action = r.action.padEnd(9);
  const late = r.late ? "  late" : "";
  const mirror = r.mirror ? `  mirror failed: ${r.error ?? ""}` : "";
  if (r.action === "failed") return `${r.externalId}  ${action}  ${r.error ?? ""}`;
  if (r.action === "assigned" || r.action === "published") return `${r.externalId}  ${action}  ${r.slot ?? ""}${late}${mirror}`;
  return `${r.externalId}  ${action}  ${r.reason ?? ""}`;
}

function cycleText(doc: CycleRunDoc): string {
  const total = `${doc.results.length} actions: ${doc.assigned} assigned, ${doc.published} published, ${doc.archived} archived, ${doc.withdrawn} withdrawn, ${doc.failed} failed`;
  return [...doc.results.map(cycleLine), total].join("\n");
}

const calendarItemLine = (i: CalendarItem) => `    ${i.externalId}  ${i.stage}  ${i.title}${i.late ? "  late" : ""}`;

function calendarText(doc: CalendarDoc): string {
  const lines = [`Calendar ${doc.from} to ${doc.to} (${doc.timeZone})`];
  let day = "";
  for (const slot of doc.slots) {
    const date = slot.local.slice(0, 10);
    if (date !== day) {
      day = date;
      lines.push("", date);
    }
    const capacity = slot.capacity === null ? `${slot.items.length}` : `${slot.items.length}/${slot.capacity}`;
    lines.push(`  ${slot.local.slice(11, 16)}  ${slot.kind.padEnd(5)}  ${capacity}`, ...slot.items.map(calendarItemLine));
  }
  lines.push("", "Unscheduled", ...doc.unscheduled.map(calendarItemLine));
  return lines.join("\n");
}

function statusText(status: StatusDoc): string {
  const width = Math.max(...[...STAGES, "total"].map((s) => s.length)) + 3;
  const rows = [...STAGES.map((s) => `${s.padEnd(width)}${status.stages[s]}`), `${"total".padEnd(width)}${status.total}`];
  if (status.rejections.length === 0) return rows.join("\n");
  const rejections = status.rejections.flatMap((r) => [
    `${r.id}  ${r.externalId}  ${r.title}  ${r.rejectedAt}`,
    ...r.failures.map(failureLine),
  ]);
  return [...rows, "", "Latest rejections", ...rejections].join("\n");
}

const COMMANDS: Record<string, Command> = {
  ingest: {
    usage: "ingest <file>",
    summary: "Send a research batch file to the content server",
    args: 1,
    run: async ({ api, args, io }) => {
      const batch = await readJsonFile(io, args[0] as string);
      const response = await api<IngestResponse>("POST", "/api/batches", batch);
      const invalid = response.results.some((r) => r.status === "invalid");
      return { data: response, text: ingestText(response), code: invalid ? EXIT.invalid : EXIT.ok };
    },
  },
  brief: {
    usage: "brief <file>",
    summary: "Register a research brief file, so events are checked against its window",
    args: 1,
    run: async ({ api, args, io }) => {
      const brief = await readJsonFile(io, args[0] as string);
      const doc = await api<BriefDoc>("POST", "/api/briefs", brief);
      return { data: doc, text: `Registered brief ${doc.briefId}`, code: EXIT.ok };
    },
  },
  check: {
    usage: "check",
    summary: "Run the editorial checks on every received item",
    args: 0,
    run: async ({ api }) => {
      const doc = await api<CheckRunDoc>("POST", "/api/checks");
      return { data: doc, text: checkText(doc), code: EXIT.ok };
    },
  },
  draft: {
    usage: "draft",
    summary: "Send every checked item to EmDash as a draft (exit 1 when any item failed)",
    args: 0,
    run: async ({ api }) => {
      const doc = await api<DraftRunDoc>("POST", "/api/drafts");
      return { data: doc, text: draftText(doc), code: doc.failed > 0 ? EXIT.failed : EXIT.ok };
    },
  },
  cycle: {
    usage: "cycle",
    summary: "Run the publication cycle: archive, assign slots, publish due items (exit 1 when any failed)",
    args: 0,
    run: async ({ api }) => {
      const doc = await api<CycleRunDoc>("POST", "/api/cycle");
      return { data: doc, text: cycleText(doc), code: doc.failed > 0 ? EXIT.failed : EXIT.ok };
    },
  },
  calendar: {
    usage: "calendar [--from <t>] [--to <t>]",
    summary: "Show the slots and their items (default: the next seven days), then the unscheduled items",
    args: 0,
    options: ["from", "to"],
    run: async ({ api, options }) => {
      const query = new URLSearchParams();
      if (options.from !== undefined) query.set("from", options.from);
      if (options.to !== undefined) query.set("to", options.to);
      const search = query.toString();
      const doc = await api<CalendarDoc>("GET", `/api/calendar${search ? `?${search}` : ""}`);
      return { data: doc, text: calendarText(doc), code: EXIT.ok };
    },
  },
  publish: {
    usage: "publish <id>",
    summary: "Publish a staged or scheduled item now",
    args: 1,
    run: async ({ api, args }) => {
      const doc = await api<PublishNowDoc>("POST", `/api/items/${encodeURIComponent(args[0] as string)}/publish`);
      return { data: doc, text: `${doc.externalId}  published  ${doc.collection}  ${doc.entryId}`, code: EXIT.ok };
    },
  },
  move: {
    usage: "move <id> <at>",
    summary: "Move a staged or scheduled item to a slot (ISO 8601 with seconds and Z or an offset)",
    args: 2,
    run: async ({ api, args }) => {
      const doc = await api<MoveSlotDoc>("POST", `/api/items/${encodeURIComponent(args[0] as string)}/slot`, {
        at: args[1],
      });
      return { data: doc, text: `${doc.externalId}  scheduled  ${doc.local}`, code: EXIT.ok };
    },
  },
  status: {
    usage: "status",
    summary: "Count the stored items in each stage and list the latest rejections",
    args: 0,
    run: async ({ api }) => {
      const status = await api<StatusDoc>("GET", "/api/status");
      return { data: status, text: statusText(status), code: EXIT.ok };
    },
  },
};

export function helpText(): string {
  const width = Math.max(...Object.values(COMMANDS).map((c) => c.usage.length)) + 2;
  return [
    "Usage: content <command> [options]",
    "",
    ...Object.values(COMMANDS).map((c) => `  content ${c.usage.padEnd(width)}${c.summary}`),
    "",
    "Options for every command:",
    "  --json            print one JSON document (also for errors)",
    `  --url <url>       content server (env CONTENT_URL, default ${DEFAULT_URL})`,
    "  --actor <actor>   who is acting (env CONTENT_ACTOR, default human)",
    "",
    "Exit codes: 0 ok, 1 failed or unreachable, 2 invalid input or an invalid item, 3 not found, 4 conflict, 5 refused.",
  ].join("\n");
}

function parse(argv: string[]): { positionals: string[]; flags: Flags } {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        url: { type: "string" },
        actor: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
      },
    });
    return { positionals, flags: values as Flags };
  } catch (error) {
    throw usageError((error as Error).message);
  }
}

export async function runCli(argv: string[], io: ContentIo): Promise<number> {
  const json = argv.includes("--json");
  const fail = (code: number, message: string): number => {
    if (json) io.out(JSON.stringify({ error: message }));
    else io.err(`content: ${message}`);
    return code;
  };

  try {
    const { positionals, flags } = parse(argv);
    const [name, ...args] = positionals;
    if (!name || name === "help" || flags.help) {
      io.out(helpText());
      return name || flags.help ? EXIT.ok : EXIT.invalid;
    }
    const command = COMMANDS[name];
    if (!command) throw usageError(`Unknown command "${name}". Run "content --help".`);
    if (args.length !== command.args) throw usageError(`Usage: content ${command.usage}`);
    const options: Partial<Record<CommandOption, string>> = {};
    for (const option of COMMAND_OPTIONS) {
      const value = flags[option];
      if (value === undefined) continue;
      if (!command.options?.includes(option)) throw usageError(`content ${name} does not take --${option}`);
      options[option] = value;
    }

    const actor = flags.actor ?? io.env.CONTENT_ACTOR ?? "human";
    const base = (flags.url ?? io.env.CONTENT_URL ?? DEFAULT_URL).replace(/\/+$/, "");

    const api: Api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      let res: Response;
      try {
        res = await io.fetch(`${base}${path}`, {
          method,
          headers: { [ACTOR_HEADER]: actor, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        throw new CliError(EXIT.failed, `Cannot reach the content server at ${base}: ${(error as Error).message}`);
      }
      const payload = (await res.json().catch(() => null)) as ErrorDoc | null;
      if (!res.ok) {
        const message = payload?.error ?? `HTTP ${res.status}`;
        const detail = payload?.issues?.length ? `: ${issuesText(payload.issues)}` : "";
        throw new CliError(exitFor(res.status), `${message}${detail}`);
      }
      return payload as T;
    };

    const result = await command.run({ api, args, io, options });
    io.out(json ? JSON.stringify(result.data) : result.text);
    return result.code;
  } catch (error) {
    if (error instanceof CliError) return fail(error.code, error.message);
    return fail(EXIT.failed, (error as Error).message);
  }
}
