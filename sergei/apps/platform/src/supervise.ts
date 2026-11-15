// The start command's supervisor: starts the children in order, forwards a stop signal to each,
// stops the others when one ends by itself, and escalates to SIGKILL after a grace period.
// It logs one line per child end and never a value of the environment.
import { spawn } from "node:child_process";
import type { ChildSpec } from "./platform-env";

/** A started child. `exited` answers the exit code; 1 when it was ended by a signal or never started. */
export interface Child {
  kill(signal: NodeJS.Signals): void;
  exited: Promise<number>;
}

export type StartChild = (spec: ChildSpec) => Child;

type StopSignal = "SIGINT" | "SIGTERM";

export const STOP_GRACE_MS = 5000;

const defaultAfter = (ms: number, fn: () => void): (() => void) => {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
};

/**
 * Runs the children until they have all ended and answers the command's exit code: 0 after a stop
 * signal; otherwise the code of the child that ended first by itself, or 1 when that code was 0.
 */
export function supervise(
  specs: readonly ChildSpec[],
  deps: {
    start: StartChild;
    onSignal: (handler: (signal: StopSignal) => void) => void;
    after?: (ms: number, fn: () => void) => () => void;
    log?: (text: string) => void;
  },
): Promise<number> {
  const after = deps.after ?? defaultAfter;
  const log = deps.log ?? ((text: string) => console.error(text));

  let result: number | undefined;
  const running = specs.map((spec) => ({ spec, child: deps.start(spec), alive: true, cancelKill: undefined as (() => void) | undefined }));

  const stopOthers = (): void => {
    for (const entry of running) {
      if (!entry.alive || entry.cancelKill) continue;
      entry.child.kill("SIGTERM");
      entry.cancelKill = after(STOP_GRACE_MS, () => {
        if (entry.alive) entry.child.kill("SIGKILL");
      });
    }
  };

  deps.onSignal(() => {
    if (result === undefined) result = 0;
    stopOthers();
  });

  return Promise.all(
    running.map(async (entry) => {
      const code = await entry.child.exited;
      entry.alive = false;
      entry.cancelKill?.();
      log(`${entry.spec.name} ended with code ${code}`);
      if (result === undefined) result = code === 0 ? 1 : code;
      stopOthers();
    }),
  ).then(() => result ?? 1);
}

/** Spawns the child in its own process group (stdio inherited); `kill` signals the whole group. */
export const realStart: StartChild = (spec) => {
  const child = spawn(spec.command, spec.args, { env: spec.env, stdio: "inherit", detached: true });
  const exited = new Promise<number>((resolve) => {
    child.once("error", () => resolve(1));
    child.once("exit", (code) => resolve(code ?? 1));
  });
  return {
    kill: (signal) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The group has already gone.
      }
    },
    exited,
  };
};
