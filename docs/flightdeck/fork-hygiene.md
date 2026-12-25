# Fork Strategy and Upstream Merge Hygiene

The canonical source for these requirements is [spec.md](spec.md). Current checkout paths are in [layout.md](layout.md).

`croffasia/itsaplan` moves fast. The single biggest risk of maintaining a personal fork is Drizzle migration collisions and noisy merge conflicts. The fork must stay strictly additive.

This repository is the Flightdeck application fork. The Beads source fork lives in `forks/beads/`. Those two checkouts keep the GitHub remotes.

## Repository and branch topology

For the repository root:

- Remotes are `origin` (`Chris-Alexander-Pop/itsaplan`) and `upstream` (`https://github.com/croffasia/itsaplan.git`).
- `upstream-main` is a clean mirror of `upstream/main`. Never commit on that branch.
- `main` is the production fork branch. Merge `upstream/main` into `main` biweekly. `just merge-check` dry-runs that merge on both forks. `just merge-upstream` fast-forwards `upstream-main` and merges `upstream/main` into both fork mains. Avoid rebasing `main` once deployed so Docker tags and database history stay linear.

`forks/beads/` uses the same `origin` / `upstream` / `upstream-main` pattern against `gastownhall/beads`. Beads is consumed as the `bd` CLI built from this personal fork. The source fork is also the place for inspection and any later Beads patches.

## Strict isolation rules

1. **Separate Postgres schema (`dev_intel`).** Never edit upstream Drizzle migration files in `packages/db/drizzle/`. Put all fork tables in a dedicated Postgres schema (`dev_intel`) managed by a separate Drizzle config (`packages/db/drizzle.dev-intel.config.ts`). Run its migration script immediately after upstream's `packages/db/src/migrate.ts`. Foreign keys in `dev_intel.*` can safely reference `public.project(id)` and `public.issue(id)` with `ON DELETE CASCADE`. Those upstream keys are integer `serial` values.
2. **Isolated code directories** inside the repository root:
   - `packages/beads-bridge/` is a standalone Bun/TypeScript CLI and local daemon with zero overlap with upstream.
   - `apps/api/src/dev-intel/` holds all Beads sync endpoints and Dev Intelligence aggregation queries.
   - `apps/web/src/app/(dev-intel)/` and `apps/web/src/components/dev-intel/` hold all custom portfolio dashboard UI.
3. **Minimal upstream touchpoints.**
   - `apps/api/src/app.ts`, the main Elysia router: mount `devIntelRoutes` and `beadsSyncRoutes`. `apps/api/src/index.ts` only starts the listener. Also allow the `X-Sync-Origin` request header in CORS.
   - `apps/api/src/modules/sync/service.ts` and `index.ts`: register `dev-intel:<workspaceId>`. Triggers in the isolated `dev_intel` migration call `bump_rev`. Application handlers do not.
   - `apps/web/src/ce/useHomeSections.ts`: register the Home section for `/<workspace>/-/dev-intel`.
   - `apps/web/src/components/layout/IssueBreadcrumb.tsx`: mount `BeadsBadge` next to the issue identifier. Optional secondary mounts are `IssueCardBody.tsx` and `TableRowBody.tsx`.
4. **License note (AGPL-3.0).** For personal self-hosted use, AGPL-3.0 imposes no publication requirement. If the hosted fork is later opened to external users over a network, AGPL-3.0 requires making the modified source code available to those users. `@flightdeck/runner` is Apache-2.0.
