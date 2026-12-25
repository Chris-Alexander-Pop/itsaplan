# Bidirectional Sync Contract (`packages/beads-bridge`)

The canonical source for these requirements is [spec.md](spec.md). Verified upstream names are in [upstream-facts.md](upstream-facts.md). The mapping rules below are locked for v1.

## Field and graph mapping

| Beads (`bd`) concept | Flightdeck concept | Sync direction and notes |
| --- | --- | --- |
| `bead.id` (`bd-a3f8`) | `beads_issue_links.bead_id` plus UI badge | Beads-generated on local create. Auto-assigned by `bd create` when pulled from remote. |
| `bead.title` and `description` | `issue.title` and `issue.description` | Bidirectional. Last-write-wins plus a conflict comment on simultaneous edit. |
| `bead.status` | Project column via `state_mapping` plus `raw_bead_status` | Bidirectional. See the status rules below. |
| `bead.priority` (`0..4`) | `issue.priority` (`urgent`, `high`, `medium`, `low`, or unset) | Lossless 1:1 bijection. Remote wins on a tie. |
| `bead.type` | Project issue type via `type_mapping` plus `raw_bead_type` | Hybrid seeded map plus fallback. |
| `bead.parent` (`parent-child`) | Subtasks clamped at depth 8, plus `raw_parent_bead_id` | Bidirectional. Depth greater than 8 is clamped. |
| `bead.dependencies` | Native issue links (`blocks`, `relates`, `duplicates`) plus `raw_edges` | Bidirectional with lossless edge preservation. Synced after all issues exist so foreign IDs resolve. |
| `bead.labels` | issue labels | Union merge by normalized label name. Bridge system labels prefixed `beads:` are one-way. |
| `bead.assignee` | `issue.assignee_user_id` or `issue.delegate_user_id` | Routed by identity kind. Agent identities never go in the human assignee column. |
| `bd remember "..."` insights | Dedicated project doc `Agent Memory (Auto-Synced)` | One-way from Beads to Flightdeck Docs, so accumulated agent learnings can be browsed per project in the UI. |

## Priority map

| Beads | Flightdeck |
| --- | --- |
| `0` | `urgent` |
| `1` | `high` |
| `2` | `medium` |
| `3` | `low` |
| `4` | unset (`null`) |

Pull safeguard: when an Flightdeck issue has unset or null priority, write Beads priority `4`. Do not leave Beads on its default `2`, or the next push would promote the issue to `medium`.

## Edge projection

Preserve every original `(source_bead_id, target_bead_id, beads_edge_type)` in `raw_edges`. Project into native Flightdeck links as follows:

| Beads edge | Flightdeck target |
| --- | --- |
| `blocks`, `conditional-blocks`, `waits-for` | `issue_link.kind = blocks` |
| `duplicates` | `issue_link.kind = duplicates` |
| `relates-to`, `related`, `supersedes`, `discovered-from`, `tracks`, `caused-by`, `validates` | `issue_link.kind = relates` |
| `replies-to`, `until` | metadata only in `raw_edges` |
| `parent-child` / hierarchical ID | `issue.parent_id` subtask, with depth clamping |

Flightdeck allows at most one link of a given kind between an unordered issue pair. Several Beads edges that project to the same kind collapse to one native link. `raw_edges` still keeps every original edge.

Pull rule: write back only link additions or deletions that are a net change in Flightdeck compared with the projected `raw_edges` snapshot.

## Status map

Store the exact Beads string in `raw_bead_status`. If the remote Flightdeck state has not changed since last sync, pulls do not overwrite `raw_bead_status`.

Default upstream columns are `Backlog`, `Todo`, `In Progress`, `Done`, and `Canceled`. There is no default `Blocked` column.

| Beads status | Flightdeck mapping |
| --- | --- |
| `open` | default Todo (`unstarted`) |
| `in_progress` | In Progress (`started`) |
| `hooked` | In Progress (`started`) plus label `beads:hooked` |
| `blocked` | Blocked if that column exists, otherwise Todo plus label `beads:blocked` |
| `deferred` | Backlog / Icebox (`backlog`) if distinct from `open`, otherwise Todo plus label `beads:deferred`. Excluded from Ready Queue and Stall Detection. |
| `pinned` | Backlog plus label `beads:pinned`. Excluded from Ready Queue, Cycle Time, and Stall Detection. |
| `closed` | Done (`completed`), or Canceled if `close_reason` matches cancelled, wontfix, or duplicate |

Custom Beads statuses resolve in this order:

1. Explicit `repo_bindings.state_mapping[status]`.
2. Case-insensitive match against existing project state names.
3. Fallback to the project's default `unstarted` state plus label `beads:status:<name>`, keeping the exact string in `raw_bead_status`.

## Assignee and delegate

Never store AI agent identities in `issue.assignee_user_id`.

Push from Beads to Flightdeck:

1. Check `assignee_mapping`, then match case-insensitively against workspace AI agent names and slugs such as `claude-code`, `codex`, and `opencode`. On a match, write `delegate_user_id` to the agent's bot `user.id` and leave the human assignee untouched.
2. Else match workspace human users by handle, email, or override, and write `assignee_user_id`.
3. Else leave both columns unchanged, store the string in `raw_bead_assignee`, and warn in `beads-bridge status`.
4. Mutations with `X-Sync-Origin: beads-bridge` must pass `suppressAgentTrigger: true` when setting the delegate column, so a locally claimed bead does not spawn a duplicate runner session.

Pull from Flightdeck to Beads: prefer agent delegate over human assignee, because Beads has a single `assignee` field.

## Issue types

On `beads-bridge init`, seed `Task`, `Bug`, `Feature`, `Chore`, and `Epic` in the target project if they are missing, unless `--no-seed-types` is passed. Persist their integer `issue_type.id` values in `type_mapping`. A default `general` project currently seeds only `Task`.

During sync:

1. Resolve via `type_mapping[bead.type]`.
2. Else case-insensitive match against existing project issue types.
3. Else fall back to the project's default type `Task`, attach label `beads:type:<bead.type>`, and store the exact string in `raw_bead_type`.

## Subtask depth

Root issues have depth `d = 1`. Flightdeck stops at `MAX_SUBTASK_DEPTH = 8`.

- If `d <= 8`, attach as a normal subtask of the direct parent.
- If `d > 8`, attach under the depth-7 ancestor, create a native `relates` link to the true parent, add label `beads:depth-clamped`, and store the true parent in `raw_parent_bead_id`. Pulls never reparent the Beads tree from the clamped Flightdeck parent.

## Interfacing with Beads safely

Never mutate `.beads/embeddeddolt/` tables directly from TypeScript. Beads enforces ID generation, Dolt commit hygiene, and compaction inside the `bd` binary.

- **Reads.** Invoke `bd list --json --all`, `bd dep list --json`, and `bd ready --json`. These are fast local calls under 50 ms. Use `bd dolt status` or the Dolt HEAD hash to skip unchanged repos completely.
- **Writes.** Invoke `bd create`, `bd update`, `bd dep add` or `bd dep remove`, and `bd close` with explicit flags, and capture JSON output.
- **External ref.** Store the Flightdeck issue key and integer id in Beads' `external_ref` field, for example `flightdeck:PROJ-42:123`, so even if the local cache is wiped, the bridge can re-link deterministically without creating duplicates.
- **Multi-machine.** Run `bd dolt pull` before a sync and `bd dolt push` after it. Dolt is the machine-to-machine Beads store. Flightdeck is the visual and analytics projection.

## Authentication

`beads-bridge` sends a personal API key, or a dedicated bot user's API key, in the `x-api-key` header. Store the key in `FLIGHTDECK_API_KEY` or a `0600` config file. Also send `X-Sync-Origin: beads-bridge`. Current CORS allows `x-api-key`; the fork must also allow `X-Sync-Origin`. Better-Auth keys expire, with a maximum lifetime of 365 days. An expired or unknown key returns HTTP 401. On that response, log a rotation prompt. Current upstream does not use the error code `INVALID_API_KEY`.

## Loop prevention and conflict resolution

1. **Origin tagging and content hashing.** Every API mutation sent by the bridge attaches `X-Sync-Origin: beads-bridge` alongside `x-api-key`. When the bridge polls `GET /sync/rev` or receives an outgoing webhook, it computes the canonical SHA-256 hash of the remote issue's mapped fields. If `remote_hash === last_synced_hash`, the event is an echo and is ignored immediately.
2. **Field-level conflict policy with split ownership.** Instead of blunt last-write-wins across the entire ticket, resolve conflicts by domain authority:
   - Execution fields, meaning `status` transitions to `in_progress`, `hooked`, or `closed`, discovered subtasks, and commit links, prefer Beads (local).
   - Planning fields, meaning `priority`, `cycle_id`, `initiative_id`, and human triage labels, prefer Flightdeck (remote).
   - Prose fields, meaning `title` and `description`: if both sides changed since `last_synced_hash`, apply the newer timestamp, set `sync_status = 'conflict'`, and append the overwritten version as a collapsible comment on the Flightdeck issue (`[Sync Conflict Backup]`) so zero context is lost.

## Sync API endpoints (`apps/api/src/dev-intel/beads-routes.ts`)

- `POST /api/beads/bindings` registers or updates a repo binding and validates `state_mapping`, `type_mapping`, and `assignee_mapping`.
- `POST /api/beads/sync/:bindingId/push` batch-upserts local beads, dependency edges, and memories. It is idempotent, suppresses auto-delegation agent triggers, and returns resolved `{ beadId, issueId, issueKey, remoteHash }[]`.
- `GET /api/beads/sync/:bindingId/pull?sinceRev=<n>` returns all issues, links, and deletions changed in the project since `sinceRev`, plus the new `currentRev`.
- `POST /api/beads/telemetry/:bindingId` batch-ingests local Git commit stats and active worktree or agent heartbeats.

`X-Sync-Origin` and `suppressAgentTrigger` do not exist in current upstream. The fork must add them. Upstream already queues an agent run when an issue is delegated to an agent with `trigger_on_assign` set.

## Tight integration with `@flightdeck/runner`

Because `@flightdeck/runner` (`packages/runner`) already runs in the same monorepo and wraps Claude Code, Codex, opencode, Copilot CLI, and other coding CLIs, add a lightweight `beadsMode: true` option to `flightdeck-runner.json`:

1. When the runner picks up a delegated task for a project bound to `.beads/`, it runs `beads-bridge pull --repo <cwd>` first so the issue is guaranteed to exist as a local bead.
2. It runs `bd update <bead-id> --claim` and injects `bd prime` output into `FLIGHTDECK_SYSTEM_PROMPT`.
3. It passes the bead ID to the coding CLI (`Work on bead bd-a3f8...`).
4. When the CLI exits cleanly, the runner triggers `beads-bridge push --repo <cwd>` so all newly created sub-beads, `bd remember` notes, and `bd close` state changes appear immediately alongside the runner's streamed transcript.
