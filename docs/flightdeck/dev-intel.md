# Developer Intelligence Layer (`/<workspace>/-/dev-intel`)

The canonical source for these requirements is [spec.md](spec.md). Sync exclusions for deferred and pinned beads are in [sync.md](sync.md).

Maintaining a fork makes it possible to build the cross-project intelligence views that are gated in Flightdeck's commercial tiers, and to make them stronger by fusing Postgres issue state, Beads dependency graphs, Git telemetry, and agent run logs.

UI work reuses tokens from `DESIGN.md`. Live refresh continues to poll `GET /sync/rev` through `apps/web/src/hooks/useLiveRefresh.ts` and `apps/web/src/utils/revScopes.ts`.

## Global What's Next ready queue

The queue aggregates unblocked, non-closed tasks across every project. It combines Beads `blocks`, `conditional-blocks`, and `waits-for` edges with Flightdeck's issue links, and it excludes `deferred` and `pinned` beads. Ranking uses a transparent Leverage Score `S`:

```text
S = w_p * P + w_u * log2(1 + U_total) + w_d * D_urgency + w_s * A_staleness
```

Where:

- `P` is in `[0, 4]` and is normalized priority from `unset` to `urgent`.
- `U_total` is the total number of downstream tasks recursively unblocked by completing this task in the dependency DAG.
- `D_urgency` is in `[0, 3]` and increases as an associated cycle or initiative target date approaches.
- `A_staleness` is in `[0, 2]` and gently boosts tasks sitting ready in an active cycle without attention.
- Default weights `(w_p, w_u, w_d, w_s) = (3.0, 2.5, 2.0, 0.75)` are user-tunable in the UI.

Each row offers one-click actions: copy the `bd` claim command, delegate to an External Agent, or jump to the issue.

## Portfolio Command Center views (`apps/web/src/app/(dev-intel)/`)

1. **Project Momentum Matrix (home overview).**
   - One card or row per project showing: active branch or worktree indicator, 14-day shipping sparkline of closed issues plus commits plus merged PRs, current WIP count, active cycle or initiative burnup percent, and a Health Pill of `Active`, `Blocked`, or `Stalled`.
   - Stall detection rule: flag any non-pinned, non-deferred project or task where status is `in_progress` or `hooked` for more than 48 hours with zero Git commits, PR updates, or agent runs.
2. **Flow and bottleneck analytics (`/dev-intel/flow`).**
   - Cycle time and lead time, median and p90 from `open` to `in_progress` to `done`, filterable by project, issue type, and executor (human versus agent). Pinned beads are excluded from cycle time.
   - Critical path and blocker leaderboard: the top 5 open tasks currently blocking the most downstream work across all repos.
   - Cumulative flow and throughput chart: weekly completed items plus commits stacked by project, so it is possible to answer how much work shipped across everything this week.
3. **Agent telemetry and ROI (`/dev-intel/agents`).**
   - Queries Flightdeck's existing agent run tables joined with `dev_intel.repo_telemetry_events`.
   - Displays live running sessions from runner heartbeats, total token and cost spend by model and project, run success versus failure rates, and cost per closed issue.

The `beads:depth-clamped` label is a useful `/dev-intel` signal that an agent is over-decomposing.

## Navigation and badge

Register Command Center as a Home section in `apps/web/src/ce/useHomeSections.ts`. Home places live at `/<workspace>/-/<slug>`, so the Command Center URL is `/<workspace>/-/dev-intel`. The work-section hook from PR #1104 mounts project pages at `/<workspace>/<projectKey>/<section>` and is the wrong surface for this portfolio view.

Mount `apps/web/src/components/dev-intel/BeadsBadge.tsx` next to the issue identifier in `apps/web/src/components/layout/IssueBreadcrumb.tsx`. That breadcrumb is the issue header in both the side panel and the issue page. Optional v1 secondary mounts are `IssueCardBody.tsx` and `TableRowBody.tsx`, beside `IssueIdentifier`.

## Live refresh integration

Upstream `docs/dev/revision-engine.md` requires triggers, not application calls. The isolated `dev_intel` migration adds triggers on `repo_bindings`, `beads_issue_links`, and `repo_telemetry_events`. Those triggers call `bump_rev` after any `board` / `issue` / `initiative` locks.

The scope is `dev-intel:<workspaceId>`. Current `GET /sync/rev` parses `kind:<positive integer>` plus a few personal scopes, so the draft name `dev-intel:workspace` cannot be used as-is. Register the kind in `apps/api/src/modules/sync/service.ts` and teach `index.ts` / `readRevs` the workspace-level authorization path already used by workspace Docs. `/<workspace>/-/dev-intel` watches that scope through `useLiveRefresh`. The old path `apps/api/src/sync/store.ts` is not in this tree.
