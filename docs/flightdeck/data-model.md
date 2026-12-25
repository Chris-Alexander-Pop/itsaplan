# Data Model (`dev_intel` Postgres Schema)

The canonical source for these requirements is [spec.md](spec.md). Upstream key types are recorded in [upstream-facts.md](upstream-facts.md).

All tables live in `packages/db/src/schema/dev-intel.ts` under the `dev_intel` PostgreSQL schema, inside the repository root.

Upstream Flightdeck uses integer `serial` primary keys on `public.project`, `public.issue`, `public.project_column`, and `public.issue_type`. `public.user.id` is `text`. Fork tables keep UUID primary keys of their own, and integer foreign keys into `public.project` and `public.issue`.

## `dev_intel.repo_bindings`

This table links an Flightdeck project 1:1 with a Git repository and its `.beads/` store.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `uuid` PK | Binding identifier |
| `project_id` | `integer` FK -> `public.project.id` (UNIQUE) | Target Flightdeck project |
| `repo_slug` | `text` NOT NULL | Canonical slug, for example `github.com/user/my-app` |
| `beads_prefix` | `text` NOT NULL | Prefix used in `.beads/`, for example `bd` or `api` |
| `sync_mode` | `text` DEFAULT `'bidirectional'` | `bidirectional`, `push_only`, `pull_only`, or `paused` |
| `machine_paths` | `jsonb` DEFAULT `'{}'` | Map of `{ hostname: "/abs/path/to/repo" }` for multi-machine development |
| `last_dolt_commit` | `text` | Last synced Dolt commit hash from `.beads/` |
| `last_git_sha` | `text` | Last Git commit SHA ingested by the daemon `git log` scan |
| `last_remote_rev` | `bigint` DEFAULT `0` | Last seen Flightdeck Revision Engine sequence for `board:<projectId>` |
| `state_mapping` | `jsonb` NOT NULL | Maps Beads statuses, including custom keys, to project `project_column.id` integers |
| `type_mapping` | `jsonb` NOT NULL DEFAULT `'{}'` | Maps Beads types to project `issue_type.id` integers |
| `assignee_mapping` | `jsonb` NOT NULL DEFAULT `'{}'` | Maps Beads assignee strings to `{ kind: "agent" \| "user", id: <user.id text> }` |
| `last_synced_at` | `timestamptz` | Watermark for health and staleness monitoring |

Beads built-in statuses are `open`, `in_progress`, `blocked`, `deferred`, `closed`, `pinned`, and `hooked`. Custom statuses are allowed. Agent ids in `assignee_mapping` are the bot `user.id` stored on `ai_agent.user_id`, because that is the value `issue.delegate_user_id` holds.

`POST /api/beads/bindings` validates `state_mapping`, `type_mapping`, and `assignee_mapping`.

## `dev_intel.beads_issue_links`

This is the authoritative bridge table connecting each local bead to its remote Flightdeck issue. Lossless columns keep Beads-only fields intact across round-trip pulls.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `uuid` PK | Link ID |
| `repo_binding_id` | `uuid` FK -> `repo_bindings.id` | Owning repo binding |
| `issue_id` | `integer` FK -> `public.issue.id` (UNIQUE) | Flightdeck issue id |
| `bead_id` | `text` NOT NULL | Stable Beads hash ID, for example `bd-a3f8` or `bd-a3f8.1` |
| `last_synced_hash` | `text` NOT NULL | SHA-256 of canonical synced fields, used for loop prevention and 3-way diffing |
| `raw_bead_status` | `text` | Exact Beads status string for lossless round-trip |
| `raw_bead_type` | `text` | Exact Beads type string for lossless round-trip |
| `raw_bead_assignee` | `text` | Unresolved Beads assignee string if it matched neither a user nor an agent |
| `raw_parent_bead_id` | `text` | True parent bead ID when hierarchy depth greater than 8 is clamped in Flightdeck |
| `raw_edges` | `jsonb` DEFAULT `'[]'` | Exact Beads edges as `(source_bead_id, target_bead_id, beads_edge_type)` |
| `last_local_updated_at` | `timestamptz` | Timestamp from Beads at last sync |
| `last_remote_updated_at` | `timestamptz` | Timestamp from Flightdeck at last sync |
| `sync_status` | `text` DEFAULT `'synced'` | `synced`, `conflict`, or `orphaned` |
| `conflict_snapshot` | `jsonb` | Stores competing payloads if a description conflict occurs |

Unique constraint: `(repo_binding_id, bead_id)`.

Flightdeck issues also have `public.issue.public_id` UUID and a project-local `sequence_number`. The bridge stores the human key and integer id in Beads `external_ref`, for example `flightdeck:PROJ-42:123`. The integer `issue.id` is the foreign key.

If the remote Flightdeck state has not changed since last sync, pulls do not overwrite `raw_bead_status`. Pulls never reparent Beads from a clamped Flightdeck tree; they use `raw_parent_bead_id`. Pulls write back only net Flightdeck link changes versus the projected `raw_edges` snapshot.

## `dev_intel.repo_telemetry_events`

This is a lightweight append-only log for ground-truth Git and local agent execution signals that do not belong as noisy issue comments.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `uuid` PK | Event ID |
| `repo_binding_id` | `uuid` FK -> `repo_bindings.id` | Owning repo binding |
| `project_id` | `integer` FK -> `public.project.id` | Associated project |
| `issue_id` | `integer` FK -> `public.issue.id` (nullable) | Linked issue if a bead or key matched |
| `event_type` | `text` NOT NULL | `git_commit`, `worktree_active`, `agent_session_start`, `agent_session_end`, or `bead_memory_added` |
| `commit_sha` | `text` | Git commit SHA for `git_commit` events |
| `source_agent` | `text` | `human`, `claude`, `codex`, `opencode`, and similar values |
| `payload` | `jsonb` NOT NULL | Commit SHA, files changed, insertions and deletions, branch name, duration, exit status |
| `occurred_at` | `timestamptz` NOT NULL | Event timestamp |

Unique constraint for commit telemetry: `(repo_binding_id, commit_sha)` where `commit_sha` is present.

Watermarks live as columns on `repo_bindings`. The telemetry table is `repo_telemetry_events`.

The isolated `dev_intel` migration also installs `AFTER INSERT OR UPDATE OR DELETE` triggers on `repo_bindings`, `beads_issue_links`, and `repo_telemetry_events`. Those triggers call `bump_rev('dev-intel:<workspaceId>', NULL)` after any `board` / `issue` / `initiative` locks.
