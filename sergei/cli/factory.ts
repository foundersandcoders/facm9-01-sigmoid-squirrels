/**
 * The `factory` CLI: a thin client of the factory API, built for agents first (docs/AUTONOMOUS-OPERATION.md §3).
 *
 * - `--json` prints exactly one JSON document on stdout, also for errors (`{"error": "..."}`).
 * - Exit codes: 0 ok, 1 other/unreachable, 2 invalid input, 3 not found, 4 conflict or not allowed now, 5 refused by policy.
 * - Every request sends the actor (`FACTORY_ACTOR` or `--actor`, default "human"), which the API records and checks.
 *
 * Pure: all I/O goes through `CliIo`, so tests run it against the in-process app.
 */
import { parseArgs } from "node:util";
import { ACTOR_HEADER, ActorSchema } from "../shared/actor";
import type { Learning, RunDetail, Task, TaskDetail, TaskSummary, TestRun } from "../shared/api";
import { AUTONOMY_MODES, AWAITING_HUMAN, TASK_STATUSES, type TaskStatus } from "../shared/lifecycle";

export interface CliIo {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  env: Record<string, string | undefined>;
  out: (text: string) => void;
  err: (text: string) => void;
}

export const EXIT = { ok: 0, failed: 1, invalid: 2, notFound: 3, conflict: 4, refused: 5 } as const;

export const DEFAULT_URL = "http://127.0.0.1:8787";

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

type Flags = {
  json: boolean;
  waiting: boolean;
  help: boolean;
  url?: string;
  actor?: string;
  title?: string;
  description?: string;
  autonomy?: string;
  comment?: string;
  status?: string;
};

type Api = <T>(method: string, path: string, body?: unknown) => Promise<T>;

interface Command {
  usage: string;
  summary: string;
  /** Number of positional arguments after the command name. */
  args: number;
  run: (ctx: { api: Api; args: string[]; flags: Flags }) => Promise<{ data: unknown; text: string }>;
}

const enc = encodeURIComponent;

function need(value: string | undefined, flag: string): string {
  if (!value?.trim()) throw usageError(`--${flag} is required`);
  return value;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], what: string): T {
  if (!(allowed as readonly string[]).includes(value)) throw usageError(`Unknown ${what} "${value}". Use one of: ${allowed.join(", ")}`);
  return value as T;
}

function table(rows: string[][]): string {
  if (rows.length === 0) return "";
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows.map((r) => r.map((cell, i) => (i === r.length - 1 ? cell : cell.padEnd(widths[i]!))).join("  ")).join("\n");
}

const taskLine = (t: Task | TaskSummary) => `${t.id}  ${t.status}  ${t.autonomy}  ${t.title}`;

function decision(name: "approve" | "request_changes" | "comment", commentRequired: boolean): Command["run"] {
  return async ({ api, args, flags }) => {
    const comment = commentRequired ? need(flags.comment, "comment") : (flags.comment ?? "");
    const res = await api<{ task: Task }>("POST", `/api/tasks/${enc(args[0]!)}/feedback`, { decision: name, comment });
    return { data: res, text: `${name.replace("_", " ")}: ${taskLine(res.task)}` };
  };
}

export const COMMANDS: Record<string, Command> = {
  status: {
    usage: "status",
    summary: "Is the API up, how many tasks, how many wait for a decision",
    args: 0,
    run: async ({ api }) => {
      await api("GET", "/api/health");
      const tasks = await api<TaskSummary[]>("GET", "/api/tasks");
      const byStatus: Partial<Record<TaskStatus, number>> = {};
      for (const t of tasks) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
      const waiting = tasks.filter((t) => AWAITING_HUMAN.has(t.status)).length;
      const data = { ok: true, tasks: tasks.length, waiting, byStatus };
      const counts = Object.entries(byStatus).map(([s, n]) => `${s}: ${n}`).join(", ");
      return { data, text: `factory API up. ${tasks.length} task(s), ${waiting} waiting for a decision.${counts ? `\n${counts}` : ""}` };
    },
  },
  list: {
    usage: "list [--status <status>] [--waiting]",
    summary: "List tasks, newest first",
    args: 0,
    run: async ({ api, flags }) => {
      const status = flags.status ? oneOf(flags.status, TASK_STATUSES, "status") : undefined;
      let tasks = await api<TaskSummary[]>("GET", "/api/tasks");
      if (status) tasks = tasks.filter((t) => t.status === status);
      if (flags.waiting) tasks = tasks.filter((t) => AWAITING_HUMAN.has(t.status));
      const text = tasks.length
        ? table([["ID", "STATUS", "AUTONOMY", "UPDATED", "TITLE"], ...tasks.map((t) => [t.id, t.status, t.autonomy, t.updatedAt, t.title])])
        : "No tasks.";
      return { data: tasks, text };
    },
  },
  show: {
    usage: "show <task>",
    summary: "One task with its history, feedback and artifacts",
    args: 1,
    run: async ({ api, args }) => {
      const d = await api<TaskDetail>("GET", `/api/tasks/${enc(args[0]!)}`);
      const lines = [
        taskLine(d.task),
        ...(d.task.description ? ["", d.task.description] : []),
        "",
        "History:",
        ...d.events.map((e) => `  ${e.ts}  ${e.type}  ${JSON.stringify(e.payload)}`),
        ...(d.feedback.length ? ["", "Feedback:", ...d.feedback.map((f) => `  ${f.createdAt}  ${f.decision}  ${f.comment}`)] : []),
        ...(d.artifacts.length ? ["", "Artifacts:", ...d.artifacts.map((a) => `  ${a.kind}  ${a.label || a.path}  ${a.url}`)] : []),
      ];
      return { data: d, text: lines.join("\n") };
    },
  },
  add: {
    usage: "add --title <title> [--description <text>] [--autonomy supervised|signoff|autonomous]",
    summary: "Create a task in backlog",
    args: 0,
    run: async ({ api, flags }) => {
      const body = {
        title: need(flags.title, "title"),
        ...(flags.description ? { description: flags.description } : {}),
        ...(flags.autonomy ? { autonomy: oneOf(flags.autonomy, AUTONOMY_MODES, "autonomy mode") } : {}),
      };
      const task = await api<Task>("POST", "/api/tasks", body);
      return { data: task, text: `created ${taskLine(task)}` };
    },
  },
  approve: { usage: "approve <task> [--comment <text>]", summary: "Approve at a gate, or retry an escalated task", args: 1, run: decision("approve", false) },
  changes: { usage: "changes <task> --comment <text>", summary: "Request changes (comment required)", args: 1, run: decision("request_changes", true) },
  comment: { usage: "comment <task> --comment <text>", summary: "Add a comment without moving the task", args: 1, run: decision("comment", true) },
  autonomy: {
    usage: "autonomy <task> <supervised|signoff|autonomous>",
    summary: "Change a task's autonomy mode (agents may only tighten it)",
    args: 2,
    run: async ({ api, args }) => {
      const task = await api<Task>("PUT", `/api/tasks/${enc(args[0]!)}/autonomy`, { autonomy: oneOf(args[1]!, AUTONOMY_MODES, "autonomy mode") });
      return { data: task, text: taskLine(task) };
    },
  },
  runs: {
    usage: "runs",
    summary: "Recent runs, newest first",
    args: 0,
    run: async ({ api }) => {
      const runs = await api<TestRun[]>("GET", "/api/runs");
      const text = runs.length
        ? table([["ID", "STATUS", "TASK", "STARTED"], ...runs.map((r) => [r.id, r.status, r.taskId ?? "-", r.startedAt])])
        : "No runs.";
      return { data: runs, text };
    },
  },
  run: {
    usage: "run <run>",
    summary: "One run with its results and log tail",
    args: 1,
    run: async ({ api, args }) => {
      const d = await api<RunDetail>("GET", `/api/runs/${enc(args[0]!)}`);
      const lines = [
        `${d.run.id}  ${d.run.status}  task ${d.run.taskId ?? "-"}`,
        ...d.results.map((r) => `  ${r.status.padEnd(7)}  ${r.title}${r.error ? `\n           ${r.error.split("\n")[0]}` : ""}`),
        ...(d.log ? ["", d.log] : []),
      ];
      return { data: d, text: lines.join("\n") };
    },
  },
  learnings: {
    usage: "learnings",
    summary: "Proposed and approved learnings",
    args: 0,
    run: async ({ api }) => {
      const learnings = await api<Learning[]>("GET", "/api/learnings");
      const text = learnings.length ? learnings.map((l) => `${l.id}  ${l.status}  ${l.summary}`).join("\n") : "No learnings.";
      return { data: learnings, text };
    },
  },
  policy: {
    usage: "policy",
    summary: "The risk policy: what always needs a person",
    args: 0,
    run: async ({ api }) => {
      const policy = await api<unknown>("GET", "/api/policy");
      return { data: policy, text: JSON.stringify(policy, null, 2) };
    },
  },
};

export function helpText(): string {
  const rows = Object.values(COMMANDS).map((c) => [`  factory ${c.usage}`, c.summary]);
  return [
    "Usage: factory <command> [options]",
    "",
    table(rows),
    "",
    "Options for every command:",
    "  --json            print one JSON document (also for errors)",
    `  --url <url>       factory API (env FACTORY_URL, default ${DEFAULT_URL})`,
    '  --actor <actor>   "human" or "agent:<name>" (env FACTORY_ACTOR, default human)',
    "",
    "Exit codes: 0 ok, 1 failed or unreachable, 2 invalid input, 3 not found, 4 conflict or not allowed now, 5 refused by policy.",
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
        waiting: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        url: { type: "string" },
        actor: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        autonomy: { type: "string" },
        comment: { type: "string" },
        status: { type: "string" },
      },
    });
    return { positionals, flags: values as Flags };
  } catch (error) {
    throw usageError((error as Error).message);
  }
}

export async function runCli(argv: string[], io: CliIo): Promise<number> {
  const json = argv.includes("--json");
  const fail = (code: number, message: string): number => {
    if (json) io.out(JSON.stringify({ error: message }));
    else io.err(`factory: ${message}`);
    return code;
  };

  try {
    const { positionals, flags } = parse(argv);
    const [name, ...args] = positionals;
    if (!name || name === "help" || flags.help) {
      if (json) io.out(JSON.stringify({ commands: Object.values(COMMANDS).map(({ usage, summary }) => ({ usage, summary })) }));
      else io.out(helpText());
      return name || flags.help ? EXIT.ok : EXIT.invalid;
    }
    const command = COMMANDS[name];
    if (!command) throw usageError(`Unknown command "${name}". Run "factory help".`);
    if (args.length !== command.args) throw usageError(`Usage: factory ${command.usage}`);

    const actor = ActorSchema.safeParse(flags.actor ?? io.env.FACTORY_ACTOR ?? "human");
    if (!actor.success) throw usageError(actor.error.issues[0]?.message ?? "Invalid actor");
    const base = (flags.url ?? io.env.FACTORY_URL ?? DEFAULT_URL).replace(/\/+$/, "");

    const api: Api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      let res: Response;
      try {
        res = await io.fetch(`${base}${path}`, {
          method,
          headers: { [ACTOR_HEADER]: actor.data, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch (error) {
        throw new CliError(EXIT.failed, `Could not reach the factory API at ${base}: ${(error as Error).message}`);
      }
      const payload = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new CliError(exitFor(res.status), payload?.error ?? `HTTP ${res.status}`);
      return payload as T;
    };

    const result = await command.run({ api, args, flags });
    io.out(json ? JSON.stringify(result.data) : result.text);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof CliError) return fail(error.code, error.message);
    return fail(EXIT.failed, (error as Error).message);
  }
}
