# facm9-team-2

Shared workspace for FACM9 team 2 on the team box.

123

## Software factory

`software-factory/` turns GitHub issues into tested draft pull requests with no person in the loop. Each stage (scope, design, tests, implement, review, browser check, PR) is a headless Claude Code agent; plain code checks every result. It never merges. It's a copy of [s-palmer/software-factory](https://github.com/s-palmer/software-factory) at 0.3.0 (MIT), plus two switches for machines without unprivileged user namespaces (like the team box): `FACTORY_SANDBOX=0` (agents' shell commands run outside Claude Code's sandbox) and `FACTORY_BROWSER_SANDBOX=0` (the browser check launches Chromium with `--no-sandbox`). It also has five fixes of ours: a passing GitHub or network outage is retried instead of escalating the task, new tests are linted and checked for escape hatches before they are locked, installed packages (`node_modules`) are never staged, a PR waits for CI to register its checks before it is marked ready, and only code files are checked for escape hatches. Its own README has the details; [docs/INTERFACE.md](software-factory/docs/INTERFACE.md) is the contract for agents that drive it.

`factory.config.json` at the root is this repository's setup: tasks branch from and target `factory/main`, the app lives in `sergei/`, tickets are GitHub issues.

```sh
cd software-factory && pnpm install && pnpm exec playwright install chromium
export PATH="$PWD/bin:$PATH"
export FACTORY_REPO=/path/to/this/repo
export API_PORT=8788 FACTORY_URL=http://127.0.0.1:8788   # pick a free port; the CLI and server must agree
export FACTORY_SANDBOX=0        # only on a box without unprivileged user namespaces (the team box): agent shell commands then run unsandboxed
export FACTORY_BROWSER_SANDBOX=0   # same boxes: Chromium can't use its own sandbox either
pnpm factory:server             # the loop starts paused
factory add --ticket "#5" && factory start
factory status | list | show <task> | events --since 0
```

Agent runs cost real money. Each stage has a budget; `factory status` shows the total.
