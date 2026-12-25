# Upstream Facts From The Current Forks

These facts were read from the repository root at `4c983129` and `forks/beads` at `d021f43ba`. They correct earlier spec assumptions. Locked product maps live in [spec.md](spec.md) and [sync.md](sync.md). Settled follow-up decisions live in [open-questions.md](open-questions.md).

## Flightdeck

- Current release in `CHANGELOG.md` is `2.0.0` (2026-12-17). The earlier "pre-v1.0" risk note is stale.
- Runtime pin: Bun `1.4.4`. Local development docs also accept Bun `1.3+`.
- Design tokens live in `DESIGN.md`. CSS variables in `apps/web/src/app/globals.css` are the source of truth.
- Project and issue primary keys are `serial` integers on tables `public.project` and `public.issue`. They are not UUIDs, and the table names are singular.
- `public.project_column.id` and `public.issue_type.id` are also `serial` integers.
- `public.user.id` is `text`. Agent delegation uses the agent's bot `user.id` from `ai_agent.user_id`.
- Issues also have `public_id` UUID, `sequence_number`, and a project `key`. Human keys look like `KEY-42`.
- Issue `priority` is nullable text. UI values are `urgent`, `high`, `medium`, `low`. Unset priority is `null` / empty string, labeled "none".
- Issue links are stored in `issue_link.kind` as `blocks`, `relates`, or `duplicates`. A pair of issues carries a given kind at most once, in either order.
- Subtasks use `issue.parent_id`. Nesting stops at `MAX_SUBTASK_DEPTH = 8`.
- Human assignment is `issue.assignee_user_id`. Agent delegation is `issue.delegate_user_id`.
- Setting a delegate on an agent with `ai_agent.trigger_on_assign` enqueues a run. Current upstream has no `suppressAgentTrigger` flag and no `X-Sync-Origin` header.
- Project states are per-project columns. State types are `backlog`, `unstarted`, `started`, `completed`, `canceled`. Default columns are `Backlog`, `Todo`, `In Progress`, `Done`, and `Canceled`. There is no default `Blocked` column.
- Issue types are per-project rows, not a fixed global enum. A `general` project currently seeds only `Task`.
- Live refresh polls `GET /sync/rev`. Scope helpers live in `apps/web/src/utils/revScopes.ts`. `board:<projectId>` uses the integer project id.
- The Elysia app is assembled in `apps/api/src/app.ts`. `apps/api/src/index.ts` only listens. CORS currently allows `x-api-key`.
- Revision Engine code lives under `apps/api/src/modules/sync/`. The old path `apps/api/src/sync/store.ts` is not in this tree. `docs/dev/revision-engine.md` requires triggers to call `bump_rev`. Application code does not write counters. `GET /sync/rev` accepts `kind:<positive integer>` plus personal scopes such as `inbox:all`. Workspace Docs use a null-`project_id` read path.
- REST clients authenticate with `x-api-key`. Better-Auth API keys have a maximum lifetime of 365 days. An expired key returns HTTP 401. Current upstream does not use the error code `INVALID_API_KEY`.
- Root `package.json` workspaces already include `packages/*`.
- Home nav places live at `/<workspace>/-/<slug>` and are extended in `apps/web/src/ce/useHomeSections.ts`. Project work sections from PR #1104 live at `/<workspace>/<projectKey>/<section>`.
- The issue identifier header is `apps/web/src/components/layout/IssueBreadcrumb.tsx`, used by `IssueDetail.tsx` and `ShellHeaderTitle.tsx`. Board cards render the identifier in `IssueCardBody.tsx`. List rows render it in `TableRowBody.tsx`. The Development panel is `IssueDevelopmentPanel.tsx`, mounted from `IssueDetailSections.tsx`.
- `@flightdeck/runner` is Apache-2.0. The rest of the app is AGPL-3.0-only.
- Setup from the fork root: `bun install`, then `bun run setup`. "Try it" starts the Docker stack. "Develop" starts Postgres and RustFS for host-side `bun run dev`. This project uses Develop. Boot itself is deferred.

## Beads

- Priorities: `0` Critical, `1` High, `2` Medium (default), `3` Low, `4` Backlog.
- Built-in statuses: `open`, `in_progress`, `blocked`, `deferred`, `closed`, `pinned`, `hooked`. Custom statuses can be added through `status.custom`.
- Built-in types: `bug`, `feature`, `task`, `epic`, `chore`. Beads also has other types such as message issues.
- Blocking dependency types: `blocks`, `parent-child`, `conditional-blocks`, `waits-for`.
- Non-blocking types include `related`, `relates-to`, `duplicates`, `supersedes`, `discovered-from`, `tracks`, `caused-by`, `validates`, `replies-to`, and `until`.
- Hierarchical IDs such as `bd-a3f8.1` come from `--parent` / `parent-child`.
- `close_reason` is a Beads field. The bridge uses it when mapping `closed` onto Done versus Canceled.
- External tracker sync already exists for Linear, Jira, GitHub, GitLab, Azure DevOps, and others. The Flightdeck bridge is still custom work.
- From-source install in this fork is `make install` from `forks/beads/`, which builds `bd` and installs it to `~/.local/bin`. This project installs from the personal fork.
- The README documents Beads `1.4.0` as the latest stable release. `cmd/bd/version.go` on `d021f43ba` is `1.3.4`, and the binary built from that commit reports `bd version 1.3.4 (d021f43ba)`.

## Locked maps

These maps are confirmed for v1.

| Beads priority | Flightdeck priority |
| --- | --- |
| `0` Critical | `urgent` |
| `1` High | `high` |
| `2` Medium | `medium` |
| `3` Low | `low` |
| `4` Backlog | unset (`null`) |

Pulling unset Flightdeck priority writes Beads `4`, never the Beads default `2`.

| Beads edge | Flightdeck target |
| --- | --- |
| `blocks`, `conditional-blocks`, `waits-for` | `issue_link.kind = blocks` |
| `duplicates` | `issue_link.kind = duplicates` |
| `relates-to`, `related`, `supersedes`, `discovered-from`, `tracks`, `caused-by`, `validates` | `issue_link.kind = relates` |
| `replies-to`, `until` | `raw_edges` only |
| `parent-child` / hierarchical ID | `issue.parent_id` subtask, clamped at depth 8 |
