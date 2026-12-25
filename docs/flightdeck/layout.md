# Local layout

See [spec.md](spec.md) for canonical requirements. `/home/chris/Engineering/flightdeck` is the primary Flightdeck application repository.

| Path | Purpose |
| --- | --- |
| `apps/` | Application services: `api`, `web`, `worker`, and `bot` |
| `packages/` | Shared workspace packages: `@repo/db`, `@flightdeck/runner`, `@flightdeck/beads-bridge`, and `@flightdeck/laptop-dispatch` |
| `packages/laptop-dispatch/` | Laptop agent dispatcher (`packages/laptop-dispatch/src/index.ts`) |
| `deploy/` | Production Docker Compose, Caddy, and environment templates for the deploy VM |
| `scripts/` | Deploy (`ship.sh`), setup (`setup.ts`), and systemd unit (`flightdeck-dispatch.service`) |
| `docs/flightdeck/` | Specifications, architecture, and operational docs |
| `forks/beads/` | Git submodule for the Beads fork |

## Remotes and branches

| Checkout | Remote | URL |
| --- | --- | --- |
| Root | `origin` | `git@github.com:Chris-Alexander-Pop/itsaplan.git` |
| Root | `forgejo` | `git@private-git:chris-alexander-pop/itsaplan-fork.git` |
| Root | `upstream` | `https://github.com/croffasia/itsaplan.git` |
| Root | `spec-forgejo` | `git@private-git:chris-alexander-pop/itsaplan.git` |
| `forks/beads/` | `origin` | `git@github.com:Chris-Alexander-Pop/beads.git` |
| `forks/beads/` | `upstream` | `https://github.com/gastownhall/beads.git` |

Root branches:

- `main` tracks `origin/main` and serves as the production fork branch.
- `upstream-main` mirrors `upstream/main`; never commit on `upstream-main`.
- `spec-archive` preserves the standalone spec-home commit history.

`forks/beads/` uses the same `main` and `upstream-main` branch pattern against `gastownhall/beads`. Use `just sync-upstream --dry-run` to check upstream merges and `just sync-upstream` to merge `upstream/main` into `main` (pass `--beads` to include `forks/beads/`).

## Bun and local Develop

`package.json` and `.mise.toml` pin Bun to `1.4.4`. `portree.toml` allocates non-conflicting local ports for Develop services, and `docker-compose.dev.yml` runs local Postgres and RustFS.

- `just setup` runs interactive setup.
- `just dev` starts Postgres and RustFS, then launches `api`, `web`, `worker`, and `bot` on the host.
- `just migrate-all` runs `bun run db:migrate && bun run db:migrate:dev-intel`.
- `just check-all` runs `bun run typecheck && bun run lint && bun run test:standalone`.

## Deploy VM

`just ship` invokes `scripts/ship.sh` to package the workspace root (excluding `.git`, `.beads`, `.beads.gate.lock`, `forks`, `deploy`, `notes.md`, `AGENTS.md`, `node_modules`, `.next`, `dist`, `.turbo`, `.env`, `.env.*`, and `*.log`) into `/opt/personal-cloud/apps/flightdeck/src` on the deploy VM. Production secrets stay in `/opt/personal-cloud/apps/flightdeck/.env`, and HTTPS listens at `https://flightdeck.personal-cloud.ts.net` and `https://100.85.88.36:8443`.

## Beads CLI

`just bd-install` builds `bd` from `forks/beads/` with `CO=cache` and installs `~/.local/bin/bd` (`~/.local/bin/beads` symlinks to `bd`).
