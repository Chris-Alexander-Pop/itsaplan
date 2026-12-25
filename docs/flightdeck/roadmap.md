# Implementation Roadmap

This repository is the Flightdeck application fork. The Beads GitHub fork is cloned at `forks/beads/`. The canonical requirements are in [spec.md](spec.md). Current checkout facts are in [layout.md](layout.md) and [upstream-facts.md](upstream-facts.md). Settled follow-up decisions are in [open-questions.md](open-questions.md).

The production stack is on the deploy VM at `https://100.85.88.36:8443`. Update it with `just ship`. Install local dependencies with `just install`, which builds `bd` from the personal Beads fork. Local Develop mode is optional.

## Sibling dependencies

- Personal Flightdeck fork: the repository root, origin `https://github.com/Chris-Alexander-Pop/itsaplan`, upstream `https://github.com/croffasia/itsaplan` (AGPL-3.0; `@flightdeck/runner` is Apache-2.0). Current upstream version is `2.0.0`.
- Personal Beads fork: `forks/beads/`, origin `https://github.com/Chris-Alexander-Pop/beads`, upstream `https://github.com/gastownhall/beads` (`bd` CLI, embedded Dolt). The README documents Beads `1.4.0`. The binary built from `d021f43ba` reports `1.3.4`. `bd` is installed from this fork with `make install`.
- Coding agents that will use Beads locally: Claude Code, Codex, opencode, and Copilot CLI.
- This workstation has Docker, Bun `1.4.4`, and `bd` `1.3.4` (`d021f43ba`) at `~/.local/bin/bd`.
- The application fork uses GitHub `origin` and `upstream`. `forks/beads/` uses the same remotes pattern.

## Phase 1: fork baseline and isolated schema (Days 1–3)

Scope: the forks and remotes now exist. The production instance runs on the deploy VM. Local Develop mode can still bring up Postgres and RustFS in Docker and hot-reload the API and web app on the host. Build and install `bd` from `forks/beads/` onto `PATH`. Add `packages/db/src/schema/dev-intel.ts` with `repo_bindings`, `beads_issue_links`, and `repo_telemetry_events`, plus the isolated `dev_intel` migration runner. Foreign keys must use integer `public.project(id)` and `public.issue(id)`. Mapping columns must use integer `project_column.id` and `issue_type.id`, and text `user.id`. Verify a clean dry-run merge from `upstream/main` to confirm zero schema or config friction.

First commands:

```bash
just doctor
just status
just install
just setup    # choose Develop
just dev
just merge-check
```

`just install` runs `bun install` in the Flightdeck fork and `CO=cache make install` in the Beads fork, which builds `bd` on this machine and copies it into `~/.local/bin`. `just ship` updates the production stack on the deploy VM. `just setup` is the interactive Develop setup. `just dev` starts Postgres and RustFS, then the host apps.

Acceptance gate: the production instance answers on the deploy VM, `bd` on `PATH` is the binary built from `forks/beads/`, the `dev_intel` schema migrates after upstream migrations, and a dry-run merge from `upstream/main` stays conflict-free on the isolated paths.

## Phase 2: `packages/beads-bridge` bidirectional sync (Days 4–9)

Scope: add `packages/beads-bridge` to the existing Bun workspace inside the repository root, with root scripts `beads:init`, `beads:sync`, and `beads:daemon`, a `beads-bridge` bin, `bun link`, and `x-api-key` auth. Scaffold:

- `beads-bridge init`, which links the current Git repo to an Flightdeck project, seeds default types unless `--no-seed-types` is passed, writes `state_mapping`, `type_mapping`, and `assignee_mapping`, and writes the `AGENTS.md` snippet.
- `beads-bridge sync`, a one-shot bidirectional sync for debugging and CI or git hooks.
- `beads-bridge daemon`, which runs `bd dolt pull`, watches all bound repos on the machine, syncs on Dolt HEAD change plus remote revision bumps, scans `git log` for commit telemetry, and runs `bd dolt push`.

Also implement `apps/api/src/dev-intel/beads-routes.ts` with batch push and pull, `X-Sync-Origin` echo suppression, `suppressAgentTrigger: true`, and split-ownership conflict handling. Write integration tests covering local create to remote appear, remote triage to local pull, dependency edge projection plus `raw_edges` preservation, depth greater than 8 clamping, simultaneous edit conflict backup, and offline reconnect.

First commands, once `bd` is installed:

```bash
bd --version
beads-bridge init
beads-bridge sync
```

Acceptance gate: the six integration cases above pass, and an echo from the bridge's own write is ignored.

## Phase 3: portfolio Dev Intelligence dashboard (Days 10–15)

Scope: build SQL rollup queries and Elysia endpoints under `apps/api/src/dev-intel/metrics-routes.ts` for the Ready Queue with Leverage Score `S`, Project Momentum Matrix, Flow and Cycle Time, and Agent ROI. Register `dev-intel:<workspaceId>` in the Revision Engine under `apps/api/src/modules/sync/`, with triggers calling `bump_rev`. Build Command Center pages and register them as the Home section `/<workspace>/-/dev-intel`, reusing Flightdeck's existing design system and Tailwind tokens from `DESIGN.md`. Add the `bd-xxxx` badge pill on issue detail screens.

Acceptance gate: `/<workspace>/-/dev-intel` shows the ready queue, momentum matrix, flow analytics, and agent ROI, live-refreshes through the existing Revision Engine, and issue detail shows the bead badge when a link exists.

## Phase 4: runner and memory polish (Days 16–20)

Scope: add `beadsMode: true` to `packages/runner` so delegated external runs automatically claim and close beads and sync sub-tasks. Enable one-way `bd remember` to the Project Doc `Agent Memory`. Have `beads-bridge daemon` scan `git log` to feed commit SHAs and diff stats into `repo_telemetry_events`.

Acceptance gate: a delegated runner job claims a bead, injects `bd prime`, closes the bead and ticket, pushes sub-beads and memories, and commit telemetry appears in `repo_telemetry_events`.

## Spec gaps still open

The mapping decisions, Beads install source, Develop setup mode, and follow-up decisions 1–10 are locked. Boot stays deferred until asked.
