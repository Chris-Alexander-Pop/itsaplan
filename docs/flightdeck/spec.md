# Technical Specification: Personal Dev Intelligence Hub (`flightdeck` Fork + Beads)

**Status:** Draft v1.2, sync, setup, and fork-integration decisions locked\
**Upstream Base:** [`croffasia/itsaplan`](https://github.com/croffasia/itsaplan) (AGPL-3.0; `@flightdeck/runner` is Apache-2.0). Personal fork: [`Chris-Alexander-Pop/itsaplan`](https://github.com/Chris-Alexander-Pop/itsaplan), checked out at the repository root.\
**Local Execution Engine:** [`gastownhall/beads`](https://github.com/gastownhall/beads) (`bd` CLI, embedded Dolt). Personal fork: [`Chris-Alexander-Pop/beads`](https://github.com/Chris-Alexander-Pop/beads), checked out at `forks/beads/`. Install `bd` from that fork.\
**Primary Goal:** Turn a maintainable fork of **It's a Plan**, now named **Flightdeck**, into a cross-project **Developer Intelligence & Agent Control Plane**, backed by **Beads** for fast, conflict-free local agent execution inside every Git repository.

Verified upstream names, integer ids, hook paths, and Beads enums are in [upstream-facts.md](upstream-facts.md). Settled follow-up decisions are in [open-questions.md](open-questions.md). Topic docs break this specification down by area.

---

## 1. Architectural Decision: Why Beads Beats Backlog.md Here

Before designing the integration, we need to lock in the local execution layer. Between **Beads (`bd`)** and **Backlog.md**, **Beads is the decisive winner** whenever you already have a central tracker like Flightdeck.

| Criterion | **Beads (`bd`)** | **Backlog.md** | Impact on This Architecture |
| --- | --- | --- | --- |
| **Storage Engine** | Embedded **Dolt** (version-controlled SQL with cell-level merge) | Flat Markdown files with YAML frontmatter in `backlog/` | Dolt gives deterministic SQL queries, atomic writes, and automatic cell-level merges across parallel agents. |
| **ID Generation** | Hash-based & hierarchical (`bd-a3f8`, `bd-a3f8.1.1`) | Sequential integers (`TASK-1`, `TASK-2`) | Parallel agents running in Git worktrees (`concurrency > 1`) **never collide** on IDs in Beads; sequential Markdown IDs collide frequently across branches. |
| **Dependency Graph** | First-class typed DAG (`blocks`, `parent-child`, `relates-to`, `duplicates`, `supersedes`) + atomic `bd update --claim` | Basic prerequisite lists parsed from Markdown + `task flow` | Beads' typed edges project onto Flightdeck's native issue links (`blocks`, `relates`, `duplicates`) and subtasks. The exact 3-tier map is in Section 5.6. |
| **External Sync Readiness** | Purpose-built for bidirectional tracker sync (`external_ref`, watermarks, JSONL export, stable hash IDs) | No built-in bidirectional tracker sync; requires scraping Markdown sections | Syncing structured SQL/JSON from `bd` is dramatically less brittle than round-tripping YAML + Markdown prose. |
| **Repo Cleanliness** | Supports `--stealth` and `--contributor` modes (zero pollution on shared/OSS repos) | Commits a `backlog/` directory into the repo | You can track private agent tasks on forked/shared repos without leaking task files into PRs. |
| **Agent Context Efficiency** | Semantic compaction of closed tasks + `bd remember` / `bd prime` persistent memory | Full Markdown files read into context | Keeps agent prompts lean while giving us a clean `bd remember` feed to mirror into Flightdeck Docs. |

**Verdict:** Backlog.md shines when you want human-readable Markdown in Git *instead* of a web app. Because **Flightdeck** already provides your rich UI, Kanban, Timeline, and Docs, adding Backlog.md duplicates the UI layer poorly. **Beads** complements Flightdeck cleanly: **Beads is the machine-speed local execution graph; Flightdeck is the human command center and portfolio brain.**

---

## 2. System Architecture

The system cleanly separates **repo-local execution** from **centralized planning and portfolio intelligence**:

```text
+===========================================================================+
|                         LOCAL DEV MACHINE(S)                              |
|                                                                           |
|  [ Repo A (.beads/) ]   [ Repo B (.beads/) ]   [ Repo C (.beads/) ]       |
|         ^  |                   ^  |                   ^  |                |
|         |  | bd CLI            |  | bd CLI            |  | bd CLI         |
|         |  v (zero-latency)    |  v (zero-latency)    |  v (zero-latency) |
|  [ Coding Agents: Claude Code / Codex / opencode / Copilot CLI ]          |
|         ^                                                                 |
|         | spawns/resumes (optional delegated runs)                        |
|  +------+---------------------------------------------------------+       |
|  |  @flightdeck/beads-bridge  +  @flightdeck/runner (forked packages) |       |
|  |  - Watches registered repos' .beads/ Dolt HEAD commits         |       |
|  |  - Pushes local deltas via REST API (X-Sync-Origin header)     |       |
|  |  - Receives remote updates via Webhooks / GET /sync/rev        |       |
|  |  - Syncs local Git metadata (branch, worktree, recent commits) |       |
|  +----------------------------+-----------------------------------+       |
+===============================|===========================================+
                                | HTTPS (REST API + Signed Webhooks / Rev Poll)
                                v
+===========================================================================+
|               SELF-HOSTED FORK: croffasia/itsaplan (Docker)               |
|                                                                           |
|  +-------------------------+   +---------------------------------------+  |
|  | apps/api (Elysia / Bun) |   | apps/web (Next.js)                    |  |
|  | - Upstream core routes  |   | - Upstream Boards, Cycles, Docs, AI   |  |
|  | - /api/beads/* (NEW)    |   | - /dev-intel/* Command Center (NEW)   |  |
|  | - /api/dev-intel/* (NEW)|   | - Bead ID badges & DAG widgets (NEW)  |  |
|  | - Revision Engine hook  |   | - useLiveRefresh on dev-intel scope   |  |
|  +------------+------------+   +-------------------+-------------------+  |
|               |                                    |                      |
|               +-----------------+------------------+                      |
|                                 v                                         |
|  +---------------------------------------------------------------------+  |
|  | PostgreSQL (packages/db via Drizzle ORM)                            |  |
|  | - public.*     (Upstream Flightdeck tables -- UNTOUCHED)           |  |
|  | - dev_intel.*  (Fork-only schema: repo_bindings, beads_issue_links, |  |
|  |                 repo_telemetry_events; watermarks on repo_bindings) |  |
|  +---------------------------------------------------------------------+  |
+===========================================================================+
```

### Two Seamless Workflows

1. **Local-First Flow (Ad-hoc Coding):** You open a terminal in `repo-a` and kick off Claude Code or Codex. The agent runs `bd ready`, `bd update <id> --claim`, creates sub-beads with `bd dep add`, and closes tasks with `bd close`. Within seconds, `beads-bridge` mirrors the tasks, dependency edges, and commit links into Flightdeck—zero manual ticket bookkeeping.
2. **Dashboard-First Flow (Portfolio Planning & Delegation):** You triage bugs, set priorities, or assign an issue to an External Agent in Flightdeck. `beads-bridge` pulls the new/updated issue into the target repo's `.beads/` store, and (if assigned to an agent) `@flightdeck/runner` claims the bead, runs the coding CLI in an isolated worktree, streams tool calls back to the issue, and closes both the bead and the ticket on completion.

---

## 3. Fork Strategy & Upstream Merge Hygiene

`croffasia/itsaplan` moves fast (800+ commits in 5 months). The single biggest risk of maintaining a personal fork is **Drizzle migration collisions and noisy merge conflicts**. Design the fork to be **strictly additive**:

### 3.1 Repository & Branch Topology

This repository is the Flightdeck application fork. The Beads source fork is `forks/beads/`. Those two checkouts keep the GitHub remotes.

* **Remotes:** `origin` (your fork) and `upstream` (`https://github.com/croffasia/itsaplan.git`).
* **Branches:**
  * `upstream-main`: clean mirror of `upstream/main` (never commit here).
  * `main`: your production fork branch. Merge `upstream-main` into `main` biweekly with `git fetch upstream && git merge upstream/main` (avoid rebasing `main` once deployed so Docker tags and DB history stay linear).

### 3.2 Strict Isolation Rules (Near-Zero Merge Conflicts)

1. **Separate Postgres Schema (`dev_intel`):** Never edit upstream Drizzle migration files in `packages/db/drizzle/`. Put all fork tables in a dedicated Postgres schema (`dev_intel`) managed by a separate Drizzle config (`packages/db/drizzle.dev-intel.config.ts`) and run its migration script immediately after upstream's `packages/db/src/migrate.ts`. Foreign keys in `dev_intel.*` can safely reference `public.project(id)` and `public.issue(id)` with `ON DELETE CASCADE`. Those upstream keys are integer `serial` values.
2. **Isolated Code Directories:**
   * `packages/beads-bridge/` — Bun workspace package and local daemon. Root `package.json` already includes `packages/*`. Expose namespaced scripts `beads:init`, `beads:sync`, and `beads:daemon`, declare `"bin": { "beads-bridge": "./src/cli.ts" }`, and `bun link` it so `beads-bridge init|sync|daemon` works inside any project repo.
   * `apps/api/src/dev-intel/` — all Beads sync endpoints and Dev Intelligence aggregation queries.
   * `apps/web/src/app/(dev-intel)/` and `apps/web/src/components/dev-intel/` — all custom portfolio dashboard UI, including `BeadsBadge.tsx`.
3. **Minimal Upstream Touchpoints:**
   * `apps/api/src/app.ts` (main Elysia router): mount `devIntelRoutes` and `beadsSyncRoutes`. `apps/api/src/index.ts` only starts the listener. Also allow the `X-Sync-Origin` request header in CORS.
   * Revision Engine: Postgres triggers in the isolated `dev_intel` migration call `bump_rev`. Register the scope in `apps/api/src/modules/sync/service.ts` (`setScopeKinds` or a workspace-level read path) and `apps/api/src/modules/sync/index.ts`. Mirror it on the client. Application handlers never call `bump_rev`. The old path `apps/api/src/sync/store.ts` is not in this tree.
   * Command Center nav: register a Home section through `apps/web/src/ce/useHomeSections.ts`. Home places live at `/<workspace>/-/<slug>`, so the Command Center URL is `/<workspace>/-/dev-intel`. PR #1104's work-section hook is project-scoped (`/<workspace>/<projectKey>/<section>`) and is the wrong surface for a portfolio Command Center.
   * Bead badge: mount `apps/web/src/components/dev-intel/BeadsBadge.tsx` next to the issue identifier in `apps/web/src/components/layout/IssueBreadcrumb.tsx`, which is the header used by both the issue panel (`IssueDetail.tsx`) and the issue page (`ShellHeaderTitle.tsx`). Optional v1 secondary mounts: `IssueCardBody.tsx` and `TableRowBody.tsx`, beside `IssueIdentifier`.
4. **License Note (AGPL-3.0):** For personal self-hosted use, AGPL-3.0 imposes no publication requirement. If you later open your hosted fork to external users over a network, AGPL-3.0 requires making your modified source code available to those users.

---

## 4. Data Model (`dev_intel` Postgres Schema)

All tables live in `packages/db/src/schema/dev-intel.ts` under the `dev_intel` PostgreSQL schema. Fork tables keep UUID primary keys. Foreign keys into Flightdeck use integer `public.project.id` and `public.issue.id`. Mapping values that point at Flightdeck rows use the real upstream key types: `project_column.id` and `issue_type.id` are integer `serial`; `user.id` is `text`.

### 4.1 `dev_intel.repo_bindings`

Links an Flightdeck project 1:1 with a Git repository and its `.beads/` store.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `uuid` PK | Binding identifier |
| `project_id` | `integer` FK -> `public.project.id` (UNIQUE) | Target Flightdeck project |
| `repo_slug` | `text` NOT NULL | Canonical slug (e.g., `github.com/user/my-app`) |
| `beads_prefix` | `text` NOT NULL | Prefix used in `.beads/` (e.g., `bd`, `api`) |
| `sync_mode` | `text` DEFAULT `'bidirectional'` | `bidirectional` \| `push_only` \| `pull_only` \| `paused` |
| `machine_paths` | `jsonb` DEFAULT `'{}'` | Map of `{ hostname: "/abs/path/to/repo" }` for multi-machine dev |
| `last_dolt_commit` | `text` | Last synced Dolt commit hash from `.beads/` |
| `last_git_sha` | `text` | Last Git commit SHA ingested by the daemon's `git log` scan |
| `last_remote_rev` | `bigint` DEFAULT `0` | Last seen Flightdeck Revision Engine sequence for `board:<projectId>` |
| `state_mapping` | `jsonb` NOT NULL | Maps Beads statuses (`open`, `in_progress`, `hooked`, `blocked`, `deferred`, `pinned`, `closed`, plus custom keys) to project `project_column.id` integers |
| `type_mapping` | `jsonb` NOT NULL DEFAULT `'{}'` | Maps Beads types (`task`, `bug`, `feature`, `chore`, `epic`, and later custom types) to project `issue_type.id` integers |
| `assignee_mapping` | `jsonb` NOT NULL DEFAULT `'{}'` | Maps Beads assignee strings to `{ kind: "agent" \| "user", id: <user.id text> }`. Agent ids are the bot `user.id` stored on `ai_agent.user_id`. |
| `last_synced_at` | `timestamptz` | Watermark for health/staleness monitoring |

### 4.2 `dev_intel.beads_issue_links`

Authoritative bridge table connecting each local bead to its remote Flightdeck issue, including lossless preservation columns so round-trip pulls never corrupt Beads-only fields.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `uuid` PK | Link ID |
| `repo_binding_id` | `uuid` FK -> `repo_bindings.id` | Owning repo binding |
| `issue_id` | `integer` FK -> `public.issue.id` (UNIQUE) | Flightdeck issue id |
| `bead_id` | `text` NOT NULL | Stable Beads hash ID (e.g., `bd-a3f8`, `bd-a3f8.1`) |
| `last_synced_hash` | `text` NOT NULL | SHA-256 of canonical synced fields (loop prevention & 3-way diffing) |
| `raw_bead_status` | `text` | Exact Beads status string (`hooked`, `deferred`, `pinned`, custom) for lossless round-trip |
| `raw_bead_type` | `text` | Exact Beads type string (`decision`, custom) for lossless round-trip |
| `raw_bead_assignee` | `text` | Unresolved Beads assignee string if not matched to a user/agent |
| `raw_parent_bead_id` | `text` | True parent bead ID (critical when hierarchy depth $> 8$ is clamped in Flightdeck) |
| `raw_edges` | `jsonb` DEFAULT `'[]'` | Preserves exact Beads edge types (`discovered-from`, `conditional-blocks`, `until`, etc.) as `(source_bead_id, target_bead_id, beads_edge_type)` |
| `last_local_updated_at` | `timestamptz` | Timestamp from Beads at last sync |
| `last_remote_updated_at` | `timestamptz` | Timestamp from Flightdeck at last sync |
| `sync_status` | `text` DEFAULT `'synced'` | `synced` \| `conflict` \| `orphaned` |
| `conflict_snapshot` | `jsonb` | Stores competing payloads if a description conflict occurs |

*Unique constraint:* `(repo_binding_id, bead_id)`.

### 4.3 `dev_intel.repo_telemetry_events`

Lightweight append-only log for ground-truth Git and local agent execution signals that don't belong as noisy issue comments.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | `uuid` PK | Event ID |
| `repo_binding_id` | `uuid` FK -> `repo_bindings.id` | Owning repo binding |
| `project_id` | `integer` FK -> `public.project.id` | Associated project |
| `issue_id` | `integer` FK -> `public.issue.id` (nullable) | Linked issue if bead/key matched |
| `event_type` | `text` NOT NULL | `git_commit` \| `worktree_active` \| `agent_session_start` \| `agent_session_end` \| `bead_memory_added` |
| `commit_sha` | `text` | Git commit SHA for `git_commit` events; unique with `repo_binding_id` |
| `source_agent` | `text` | `human` \| `claude` \| `codex` \| `opencode` \| etc. |
| `payload` | `jsonb` NOT NULL | Commit SHA, files changed, insertions/deletions, branch name, duration, exit status |
| `occurred_at` | `timestamptz` NOT NULL | Event timestamp |

Watermarks stay as columns on `repo_bindings`. There is no separate `sync_watermarks` or `git_telemetry` table.

---

## 5. Bidirectional Sync Contract (`packages/beads-bridge`)

### 5.1 Field & Graph Mapping Summary

| Beads (`bd`) Concept | Flightdeck Concept | Sync Direction & Notes |
| --- | --- | --- |
| `bead.id` (`bd-a3f8`) | `beads_issue_links.bead_id` + UI badge | Beads-generated on local create; auto-assigned by `bd create` when pulled from remote |
| `bead.title` & `description` | `issue.title` & `issue.description` | Bidirectional (LWW + conflict comment on simultaneous edit) |
| `bead.status` | Project column via `state_mapping` + `raw_bead_status` | Bidirectional; see Section 5.6 for `deferred`, `pinned`, `hooked`, and custom statuses |
| `bead.priority` (`0..4`) | `issue.priority` (`urgent`, `high`, `medium`, `low`, `unset`) | Lossless 1:1 bijection; see Section 5.6; **remote wins** on tie |
| `bead.type` | Project Issue Type via `type_mapping` + `raw_bead_type` | Hybrid seeded map + fallback; see Section 5.6 |
| `bead.parent` (`parent-child`) | Subtasks (clamped at depth 8) + `raw_parent_bead_id` | Bidirectional; see Section 5.6 for depth $> 8$ |
| `bead.dependencies` | Native Issue Links (`blocks`, `relates`, `duplicates`) + `raw_edges` | Bidirectional with lossless edge preservation; see Section 5.6 |
| `bead.labels` | `issue.labels` | Union merge by normalized label name. Bridge system labels prefixed `beads:` are one-way. |
| `bead.assignee` | Human `assignee_user_id` **or** agent `delegate_user_id` | Routed by identity kind; see Section 5.6 |
| `bd remember "..."` insights | Dedicated Project Doc: `Agent Memory (Auto-Synced)` | **One-way (Beads -> Flightdeck Docs)** so you can browse accumulated agent learnings per project |

### 5.2 Interfacing with Beads Safely

Never mutate `.beads/embeddeddolt/` tables directly from TypeScript—Beads enforces ID generation, Dolt commit hygiene, and compaction inside the `bd` binary.

* **Reads:** Invoke `bd list --json --all`, `bd dep list --json`, and `bd ready --json` (fast sub-50ms local calls), using `bd dolt status` / Dolt HEAD hash to skip unchanged repos completely.
* **Writes:** Invoke `bd create`, `bd update`, `bd dep add/remove`, and `bd close` with explicit flags and capture JSON output.
* **Multi-machine:** Run `bd dolt pull` before a sync and `bd dolt push` after it. Machine-to-machine Beads state moves through Dolt. Flightdeck stays the visual and analytics projection.
* **External Ref:** Store the Flightdeck issue key and integer id in Beads' `external_ref` field (e.g., `flightdeck:PROJ-42:123`) so even if local cache is wiped, the bridge can re-link deterministically without creating duplicates. Issues also have a `public_id` UUID if a public identifier is needed later.

### 5.3 Loop Prevention & Conflict Resolution

1. **Auth, origin tagging, and content hashing:** `beads-bridge` authenticates with a personal or dedicated bot API key in the `x-api-key` header. Store the key in `FLIGHTDECK_API_KEY` or a `0600` config file. Every API mutation also attaches `X-Sync-Origin: beads-bridge`. On HTTP 401, log a rotation prompt: Better-Auth keys expire, and the maximum lifetime is 365 days. When the bridge polls `GET /sync/rev` or receives an outgoing webhook, it computes the canonical SHA-256 hash of the remote issue's mapped fields. If `remote_hash === last_synced_hash`, the event is an echo and is ignored immediately.
2. **Field-Level Conflict Policy (Split Ownership):** Instead of blunt last-write-wins across the entire ticket, resolve conflicts by **domain authority**:
   * **Execution fields** (`status` transitions to `in_progress`/`hooked`/`closed`, discovered subtasks, commit links) **prefer Beads (local)**.
   * **Planning fields** (`priority`, `cycle_id`, `initiative_id`, human triage labels) **prefer Flightdeck (remote)**.
   * **Prose fields** (`title`, `description`): if both sides changed since `last_synced_hash`, apply the newer timestamp, set `sync_status = 'conflict'`, and append the overwritten version as a collapsible comment on the Flightdeck issue (`[Sync Conflict Backup]`) so zero context is ever lost.

### 5.4 Sync API Endpoints (`apps/api/src/dev-intel/beads-routes.ts`)

* `POST /api/beads/bindings` — register/update a repo binding and validate `state_mapping`, `type_mapping`, and `assignee_mapping`.
* `POST /api/beads/sync/:bindingId/push` — batch upsert local beads, dependency edges, and memories (idempotent, suppresses auto-delegation agent triggers, returns resolved `{ beadId, issueId, issueKey, remoteHash }[]`).
* `GET /api/beads/sync/:bindingId/pull?sinceRev=<n>` — returns all issues, links, and deletions changed in the project since `sinceRev`, plus the new `currentRev`.
* `POST /api/beads/telemetry/:bindingId` — batch ingest local Git commit stats and active worktree/agent heartbeats.

`X-Sync-Origin` and `suppressAgentTrigger` are fork additions. Current upstream has neither. Upstream already enqueues an agent run when an issue is delegated to an agent whose `ai_agent.trigger_on_assign` is set, so the bridge must suppress that trigger on local-claim pushes.

### 5.5 Tight Integration with `@flightdeck/runner`

Because `@flightdeck/runner` (`packages/runner`) already runs in the same monorepo and wraps Claude Code, Codex, opencode, and Copilot CLI, add a lightweight **`beadsMode: true`** option to `flightdeck-runner.json`:

1. When the runner picks up a delegated task for a project bound to `.beads/`, it runs `beads-bridge pull --repo <cwd>` first so the issue is guaranteed to exist as a local bead.
2. It runs `bd update <bead-id> --claim` and injects `bd prime` output into `FLIGHTDECK_SYSTEM_PROMPT`.
3. It passes the bead ID to the coding CLI (`Work on bead bd-a3f8...`).
4. When the CLI exits cleanly, the runner triggers `beads-bridge push --repo <cwd>` so all newly created sub-beads, `bd remember` notes, and `bd close` state changes appear immediately alongside the runner's streamed transcript.

### 5.6 Resolved Sync & Edge-Case Decisions

These rules are finalized for v1 implementation and apply across `packages/beads-bridge` and `apps/api/src/dev-intel/`.

#### 1. Priority Map — Lossless 1:1 Bijection

* `0` $\leftrightarrow$ `urgent`
* `1` $\leftrightarrow$ `high`
* `2` $\leftrightarrow$ `medium`
* `3` $\leftrightarrow$ `low`
* `4` $\leftrightarrow$ `unset` (`null`)
* **Pull safeguard:** When pulling an Flightdeck issue with `priority = unset/null`, explicitly write `priority = 4` in Beads (never Beads' default `2`), preventing unprioritized remote issues from silently promoting to `medium` on the next push.

#### 2. Unmapped Beads Edges — 3-Tier Projection + Lossless `raw_edges` Preservation

Preserve every original `(source_bead_id, target_bead_id, beads_edge_type)` in `beads_issue_links.raw_edges` so remote pulls **never overwrite** specific Beads edge types. Project into Flightdeck native issue links as follows:

* **Project to native `blocks`** (gating dependencies that affect the Ready Queue & Leverage Score $S$):
  * `blocks`, `conditional-blocks`, `waits-for`
* **Project to native `duplicates`:**
  * `duplicates`
* **Project to native `relates`** (clickable cross-reference in UI without inflating blocking math):
  * `relates-to`, `related`, `supersedes`, `discovered-from`, `tracks`, `caused-by`, `validates`
* **Metadata-only (do NOT create an Flightdeck issue link):**
  * `replies-to` (messaging/thread edge) and `until` (temporal gate). Store in `raw_edges` only.
* **Pull rule:** Only write back link additions/deletions that represent an explicit net change in Flightdeck compared to the projected `raw_edges` snapshot.

Flightdeck stores at most one link of a given kind between an unordered issue pair. When several Beads edges project to the same native kind, the UI keeps one native link and `raw_edges` keeps every original edge.

#### 3. Unmapped Beads Statuses — Semantic State Mapping + System Labels + `raw_bead_status`

Store the exact Beads string in `beads_issue_links.raw_bead_status`. If the remote Flightdeck state has not changed since last sync, pulls **do not** overwrite `raw_bead_status` back to a generic status.

Default project columns in current upstream are `Backlog`, `Todo`, `In Progress`, `Done`, and `Canceled`. There is no default `Blocked` column.

* `open` -> Project's default **Todo** (`unstarted`) state.
* `in_progress` -> Project's **In Progress** (`started`) state.
* `hooked` -> Project's **In Progress** (`started`) state + system label `beads:hooked` (signals active agent hook ownership).
* `blocked` -> Project's **Blocked** state if configured; otherwise **Todo** + system label `beads:blocked`.
* `deferred` -> Project's **Backlog / Icebox** (`backlog`) state if distinct from `open`, otherwise **Todo** + system label `beads:deferred`. **Excluded from Ready Queue and Stall Detection.**
* `pinned` -> Project's **Backlog** state + system label `beads:pinned`. **Excluded from Ready Queue, Cycle Time, and Stall Detection** (standing reference/context beads should never trip aging alerts).
* `closed` -> Project's **Done** (`completed`) state (or **Canceled** if `close_reason` matches cancelled/wontfix/duplicate). Upstream spells the canceled column `Canceled`.
* **Custom Beads statuses:**
  1. Check explicit `repo_bindings.state_mapping[status]`.
  2. Else case-insensitive match against existing project state names.
  3. Else fallback to project's default `unstarted` state + label `beads:status:<name>`, preserving the exact string in `raw_bead_status`.

#### 4. Assignee vs. Delegate — Split Column Routing + Auto-Trigger Suppression

Never store AI agent identities in Flightdeck's human `assignee_user_id` column.

* **Push (Beads -> Flightdeck):**
  1. Check `repo_bindings.assignee_mapping[bead.assignee]`, then match case-insensitively against workspace **AI Agent** names/slugs (e.g., `claude-code`, `codex`, `opencode`). If matched, write to Flightdeck's **agent delegate** column (`delegate_user_id`, the agent's bot `user.id`) and leave the human `assignee` column untouched (so you remain human owner/reviewer).
  2. Else match against workspace **Human Users** (by handle/email/override) and write to the **human assignee** column.
  3. Else leave both columns unchanged, store the string in `beads_issue_links.raw_bead_assignee`, and surface a non-blocking warning in `beads-bridge status`.
  4. **Critical Guardrail:** Sync mutations with `X-Sync-Origin: beads-bridge` MUST pass `suppressAgentTrigger: true` when setting the agent delegate column so pushing a locally claimed `claude-code` bead does **not** cause Flightdeck to spawn a duplicate `@flightdeck/runner` session.
* **Pull (Flightdeck -> Beads):** Because Beads has a single `assignee` field, prefer **agent delegate** (if set) over **human assignee** so local coding agents immediately see active delegation ownership.

#### 5. Issue Types — Hybrid: Seed on `init` + Explicit Map + Safe Fallback

Avoid both silent drops (pure name match) and project pollution from agent typos (auto-creating on every sync):

* **On `beads-bridge init`:** Seed the five standard Beads types (`Task`, `Bug`, `Feature`, `Chore`, `Epic`) in the target Flightdeck project if not already present (opt-out via `--no-seed-types`), and persist their integer `issue_type.id` values in `repo_bindings.type_mapping`. A default `general` project currently seeds only `Task`, so init will usually add the other four.
* **During sync (Beads -> Flightdeck):**
  1. Resolve via `repo_bindings.type_mapping[bead.type]`.
  2. Else case-insensitive match against existing project issue types.
  3. Else fallback to the project's default type (`Task`), attach label `beads:type:<bead.type>` (e.g., `beads:type:decision`), and store the exact string in `raw_bead_type` for lossless round-trips.

#### 6. Subtask Depth Limit (Max 8 Levels in Flightdeck) — Clamp at Depth 8 + `relates` Link

Never fail the sync batch or drop deep beads:

* Compute depth $d$ along the `parent-child` chain (root issue has $d = 1$).
* If $d \le 8$: link normally as an Flightdeck subtask under its direct parent.
* If $d > 8$:
  1. Attach the issue in Flightdeck as a subtask of its **depth-7 ancestor** (placing it at legal depth 8).
  2. Create a native `relates` link to its true depth-8+ parent issue so the real relationship stays navigable in the UI.
  3. Attach system label `beads:depth-clamped` (useful signal in `/dev-intel` that an agent is over-decomposing).
  4. Store the true parent in `beads_issue_links.raw_parent_bead_id` so pulls from Flightdeck **never reparent** the local Beads tree.

---

## 6. Developer Intelligence Layer (`/dev-intel`)

Maintaining a fork lets you build the exact cross-project intelligence views that are gated in Flightdeck's commercial tiers—and make them **stronger** by fusing Postgres issue state, Beads dependency graphs, Git telemetry, and agent run logs.

### 6.1 Global "What's Next?" Ready Queue

Aggregates unblocked, non-closed tasks across **every project** (combining Beads `blocks`/`conditional-blocks`/`waits-for` edges with Flightdeck's issue links, while excluding `deferred` and `pinned` beads) and ranks them by a transparent **Leverage Score** $S$:

$$
S = w_p \cdot P + w_u \cdot \log_2(1 + U_{\text{total}}) + w_d \cdot D_{\text{urgency}} + w_s \cdot A_{\text{staleness}}
$$

Where:

* $P \in [0, 4]$ is normalized priority (`unset` to `urgent`).
* $U_{\text{total}}$ is the total number of downstream tasks recursively unblocked by completing this task in the dependency DAG.
* $D_{\text{urgency}} \in [0, 3]$ increases as an associated cycle or initiative target date approaches.
* $A_{\text{staleness}} \in [0, 2]$ gently boosts tasks sitting ready in an active cycle without attention.
* Default weights $(w_p, w_u, w_d, w_s) = (3.0, 2.5, 2.0, 0.75)$ are user-tunable right in the UI.

Each row offers one-click actions: **Copy `bd` claim command**, **Delegate to External Agent**, or **Jump to Issue**.

### 6.2 Portfolio Command Center Views (`apps/web/src/app/(dev-intel)/`)

1. **Project Momentum Matrix (Home Overview):**
   * One card/row per project showing: active branch/worktree indicator, 14-day shipping sparkline (closed issues + commits + merged PRs), current WIP count, active cycle/initiative burnup %, and a **Health Pill** (`Active`, `Blocked`, `Stalled`).
   * **Stall Detection Rule:** Flag any non-pinned, non-deferred project or task where status is `in_progress` / `hooked` for more than $48\text{h}$ with zero Git commits, PR updates, or agent runs.
2. **Flow & Bottleneck Analytics (`/dev-intel/flow`):**
   * **Cycle Time & Lead Time** (median and $p_{90}$ from `open` $\rightarrow$ `in_progress` $\rightarrow$ `done`), filterable by project, issue type, and executor (Human vs. Agent). Pinned beads are excluded from Cycle Time.
   * **Critical Path / Blocker Leaderboard:** Highlights the top 5 open tasks currently blocking the most downstream work across all repos.
   * **Cumulative Flow & Throughput Chart:** Weekly completed items + commits stacked by project so you can literally answer *"How much work did I ship across everything this week?"*
3. **Agent Telemetry & ROI (`/dev-intel/agents`):**
   * Queries Flightdeck's existing agent run tables joined with `dev_intel.repo_telemetry_events`.
   * Displays live running sessions (from runner heartbeats), total token/cost spend by model and project, run success vs. failure rates, and **cost per closed issue**.

### 6.3 Live Refresh Integration

`docs/dev/revision-engine.md` requires triggers, not application calls. The isolated `dev_intel` migration adds `AFTER INSERT OR UPDATE OR DELETE` triggers on `dev_intel.repo_bindings`, `dev_intel.beads_issue_links`, and `dev_intel.repo_telemetry_events`. Those triggers call `bump_rev` after any `board` / `issue` / `initiative` locks, in that order.

The product scope is `dev-intel:<workspaceId>`. Current `GET /sync/rev` accepts `kind:<positive integer>` plus a few personal scopes, so the draft name `dev-intel:workspace` cannot be parsed as-is. Workspace Docs already use a null-`project_id` read path; the fork adds the same kind of workspace-level authorization for `dev-intel`. `/<workspace>/-/dev-intel` then watches that scope through `useLiveRefresh`.

---

## 7. Standard `AGENTS.md` Contract (Per Repo)

Every repo registered with `beads-bridge` gets this minimal contract in its `AGENTS.md`. Notice your coding agents **never** need to know Flightdeck exists during normal coding loops:

```markdown
## Task & Memory Workflow (Beads)
This repository tracks all work in Beads (`bd`), synced automatically to our central dashboard.
- Start every session with `bd prime` and check `bd ready --json` for unblocked work.
- Claim your task before editing code: `bd update <id> --claim`.
- If you discover bugs, follow-ups, or prerequisites, log them immediately:
  `bd create "<title>" -t task -p 2` and link with `bd dep add <blocker> <blocked>`.
- Record durable architectural decisions or gotchas with `bd remember "<insight>"`.
- Reference the bead ID in commit messages (e.g., `feat(auth): refresh tokens [bd-a3f8]`).
- When tests pass, close with a concise summary: `bd close <id> --reason "<summary + commit SHA>"`.
- Never maintain separate Markdown TODO lists.
```

---

## 8. Phased Implementation Roadmap

### Phase 1 — Fork Baseline & Isolated Schema (Days 1–3)

* Forks and remotes already exist under `forks/`. Setup mode is **Develop** (`just setup` -> Postgres/RustFS in Docker, API/Web hot-reloading on host). Boot is deferred until asked.
* Build and install `bd` onto `PATH` from the personal Beads fork at `forks/beads/` with `just install`.
* Add `packages/db/src/schema/dev-intel.ts` (`repo_bindings`, `beads_issue_links`, `repo_telemetry_events`) and the isolated `dev_intel` migration runner.
* Verify a clean dry-run merge from `upstream/main` with `just merge-check` to confirm zero schema or config friction.

### Phase 2 — `packages/beads-bridge` Bidirectional Sync (Days 4–9)

* Add `packages/beads-bridge` to the existing Bun workspace, with root scripts `beads:init`, `beads:sync`, and `beads:daemon`, a `beads-bridge` bin, and `bun link`. Authenticate with `x-api-key`. Scaffold CLI commands:
  * `beads-bridge init` (links current Git repo to an Flightdeck project, seeds default types, writes `state_mapping`, `type_mapping`, `assignee_mapping`, and `AGENTS.md` snippet).
  * `beads-bridge sync` (one-shot bidirectional sync for debugging & CI/git hooks).
  * `beads-bridge daemon` (runs `bd dolt pull`, watches all bound repos on the machine, syncs on Dolt HEAD change + remote revision bumps, scans `git log` for commit telemetry, then runs `bd dolt push`).
* Implement `apps/api/src/dev-intel/beads-routes.ts` with batch push/pull, `X-Sync-Origin` echo suppression, `suppressAgentTrigger: true`, and split-ownership conflict handling.
* Write integration tests covering: local create -> remote appear, remote triage -> local pull, dependency edge projection + `raw_edges` preservation, depth $> 8$ clamping, simultaneous edit conflict backup, and offline reconnect.

### Phase 3 — Portfolio Dev Intelligence Dashboard (Days 10–15)

* Build SQL rollup queries & Elysia endpoints under `apps/api/src/dev-intel/metrics-routes.ts` (Ready Queue with Leverage Score $S$, Project Momentum Matrix, Flow/Cycle Time, Agent ROI).
* Register the `dev-intel:<workspaceId>` scope in the Revision Engine.
* Build Command Center pages and register them as the Home section `/<workspace>/-/dev-intel`, reusing Flightdeck's existing design system and Tailwind tokens (`DESIGN.md`).
* Add the `bd-xxxx` badge pill on issue detail screens, and optionally on board cards and list rows.

### Phase 4 — Runner & Memory Polish (Days 16–20)

* Add `beadsMode: true` to `packages/runner` so delegated external runs automatically claim/close beads and sync sub-tasks.
* Enable one-way `bd remember` -> Project Doc (`Agent Memory`) mirroring.
* Have `beads-bridge daemon` scan `git log <last_git_sha>..HEAD` (or `--all` across local branches, on a lightweight poll or by watching `.git/logs/HEAD`) and feed commit SHAs and diff stats into `repo_telemetry_events`. Deduplicate by `(repo_binding_id, commit_sha)`. `beads-bridge init` backfills history. Do not install post-commit hooks.

---

## 9. Key Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| **Upstream breaking changes in `flightdeck`** (current upstream is `2.0.0` and still moving fast) | Keep custom code in `dev_intel` DB schema + isolated folders; pin upstream merges to tagged releases (`CHANGELOG.md`) and run `bun run test` on a staging branch before deploying. |
| **Sync loops / duplicate tickets** | Enforce unique `(repo_binding_id, bead_id)`, store `external_ref` inside Beads, attach `X-Sync-Origin` header, and gate every write with canonical content-hash comparison. |
| **Duplicate agent runs on local claim** | Pass `suppressAgentTrigger: true` whenever `beads-bridge` sets the agent delegate column during a local push. |
| **Multi-machine drift (laptop + desktop)** | Use `bd dolt pull` before sync and `bd dolt push` after sync so Dolt merges Beads state across machines. Flightdeck stays the visual and analytics projection. `machine_paths` maps repo folders per hostname. |
| **Sensitive/OSS repos polluted by task files** | Initialize shared repos with `bd init --stealth` or `bd init --contributor`; `beads-bridge` still syncs them into private projects in your Flightdeck instance without touching the repo's Git history. |
