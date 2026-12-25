# System Architecture

The canonical source for these requirements is [spec.md](spec.md).

The system separates repo-local execution from centralized planning and portfolio intelligence.

## Local machines

Each Git repository keeps a `.beads/` store. Coding agents such as Claude Code, Codex, opencode, and Copilot CLI talk to the `bd` CLI with zero-latency local calls. `bd` itself is built and installed from the personal Beads fork at `forks/beads/`.

`@flightdeck/beads-bridge` and `@flightdeck/runner` are forked packages inside the repository root. The bridge:

- Authenticates with `x-api-key` and `X-Sync-Origin: beads-bridge`.
- Runs `bd dolt pull` before sync and `bd dolt push` after sync.
- Watches registered repos' `.beads/` Dolt HEAD commits.
- Pushes local deltas via the REST API.
- Receives remote updates via webhooks or `GET /sync/rev`.
- Scans `git log` for commit telemetry. It does not install post-commit hooks.
- Passes `suppressAgentTrigger: true` when a local push sets an agent delegate, so a claimed bead does not spawn a duplicate runner session.

Flightdeck may optionally spawn or resume delegated runs.

## Self-hosted fork

The fork of `croffasia/itsaplan` runs from the repository root. The reachable instance is the production stack on the deploy VM at `https://flightdeck.personal-cloud.ts.net`, updated with `just ship`. Local Develop mode remains available for host-side work: Postgres and RustFS in Docker, API and web app on the host.

- `apps/api` uses Elysia and Bun. The app is assembled in `apps/api/src/app.ts`. It keeps upstream core routes and adds `/api/beads/*` and `/api/dev-intel/*`, plus a Revision Engine hook under `apps/api/src/modules/sync/`.
- `apps/web` uses Next.js. It keeps upstream Boards, Cycles, Docs, and AI, and adds a Home section Command Center at `/<workspace>/-/dev-intel`, Bead ID badges, DAG widgets, and `useLiveRefresh` on `dev-intel:<workspaceId>`.
- PostgreSQL is accessed through `packages/db` via Drizzle ORM. Upstream tables stay untouched. Current upstream project and issue tables are `public.project` and `public.issue`, with integer primary keys. Fork-only tables live in `dev_intel.*`: `repo_bindings`, `beads_issue_links`, and `repo_telemetry_events`. Watermarks live as columns on `repo_bindings`.

Transport between the local bridge and the hosted fork is HTTPS with a REST API plus signed webhooks or revision polling.

## Two workflows

1. **Local-first flow for ad-hoc coding.** Open a terminal in `repo-a` and start Claude Code or Codex. The agent runs `bd ready`, `bd update <id> --claim`, creates sub-beads with `bd dep add`, and closes tasks with `bd close`. Within seconds, `beads-bridge` mirrors the tasks, dependency edges, and commit links into Flightdeck with no manual ticket bookkeeping.
2. **Dashboard-first flow for portfolio planning and delegation.** Triage bugs, set priorities, or assign an issue to an External Agent in Flightdeck. `beads-bridge` pulls the new or updated issue into the target repo's `.beads/` store. If the issue is assigned to an agent, `@flightdeck/runner` claims the bead, runs the coding CLI in an isolated worktree, streams tool calls back to the issue, and closes both the bead and the ticket on completion.
