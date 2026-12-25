# Flightdeck workspace commands (root application repo + forks/beads submodule).
#
#   just                 list recipes
#   just status          unified repo, submodule, beads-bridge, and bd status
#   just check-all       typecheck, lint, and standalone tests
#   just ship            build and deploy the production stack on the deploy VM
#   just sync-upstream   fetch upstream and dry-run or merge upstream/main
#   just commit          safety-checked commit helper with submodule reminder
#
# CO=cache is the Beads compile default on this machine so ./bd lands here.
# Override one run with CO=local or CO=cloud.

set shell := ["bash", "-eu", "-o", "pipefail", "-c"]
set positional-arguments
set dotenv-load := false

root := justfile_directory()
beads := root / "forks" / "beads"
compose_dev := "docker compose -f docker-compose.dev.yml"
beads_co := env_var_or_default("CO", "cache")

[private]
default:
    @just --list --list-heading $'flightdeck\n' --list-prefix '  '

# --- home ---

[group('home')]
[doc('Unified status of root repo, forks/beads submodule, beads-bridge, and bd')]
status:
    #!/usr/bin/env bash
    set -euo pipefail
    repo_summary() {
      local label=$1 dir=$2
      if [ ! -e "$dir/.git" ]; then
        echo "$label: missing"
        return 0
      fi
      local head dirty
      head="$(git -C "$dir" status -sb | head -n 1)"
      dirty="$(git -C "$dir" status --porcelain | wc -l | tr -d ' ')"
      echo "$label: $head (dirty: $dirty)"
    }
    repo_summary "root" "{{root}}"
    repo_summary "forks/beads" "{{beads}}"
    echo "bun: $(mise exec -- bun --version)"
    if command -v bd >/dev/null 2>&1; then
      echo "bd: $(bd --version) ($(command -v bd))"
    else
      echo "bd: not installed"
    fi
    if [ -f "{{root}}/.env" ]; then
      echo "env: present"
    else
      echo "env: missing (run just setup)"
    fi
    docker compose -f "{{root}}/docker-compose.dev.yml" --project-directory "{{root}}" ps || true
    echo
    echo "--- beads-bridge status ---"
    if command -v beads-bridge >/dev/null 2>&1; then
      (cd "{{root}}" && beads-bridge status) || true
    else
      (cd "{{root}}" && mise exec -- bun run beads:status) || true
    fi
    echo
    echo "--- bd stats ---"
    if command -v bd >/dev/null 2>&1; then
      (cd "{{root}}" && bd stats) || true
    else
      echo "bd: not installed"
    fi

[group('home')]
[doc('Check Bun, Docker, Go, gcc, make, submodule, remotes, and bd')]
doctor:
    #!/usr/bin/env bash
    set -euo pipefail
    fail=0
    need() {
      if command -v "$1" >/dev/null 2>&1; then
        echo "ok  $1: $(command -v "$1")"
      else
        echo "missing  $1"
        fail=1
      fi
    }
    need mise
    need just
    need git
    need docker
    need go
    need gcc
    need make
    if bun_version="$(mise exec -- bun --version)"; then
      if [ "$bun_version" = "1.4.4" ]; then
        echo "ok  bun: $bun_version"
      else
        echo "wrong  bun: $bun_version (want 1.4.4 from .mise.toml)"
        fail=1
      fi
    else
      echo "missing  bun"
      fail=1
    fi
    if docker info >/dev/null 2>&1; then
      echo "ok  docker daemon"
    else
      echo "down  docker daemon"
      fail=1
    fi
    git -C "{{root}}" remote get-url origin | grep -q 'Chris-Alexander-Pop/itsaplan' \
      && echo "ok  root origin" \
      || { echo "wrong  root origin"; fail=1; }
    git -C "{{root}}" remote get-url upstream >/dev/null 2>&1 \
      && echo "ok  root upstream" \
      || { echo "missing  root upstream (run just remotes)"; fail=1; }
    if [ -e "{{beads}}/.git" ]; then
      echo "ok  {{beads}}"
      git -C "{{beads}}" remote get-url origin | grep -q 'Chris-Alexander-Pop/beads' \
        && echo "ok  beads origin" \
        || { echo "wrong  beads origin"; fail=1; }
      git -C "{{beads}}" remote get-url upstream >/dev/null 2>&1 \
        && echo "ok  beads upstream" \
        || { echo "missing  beads upstream (run just remotes)"; fail=1; }
    else
      echo "missing  {{beads}} (run just bootstrap)"
      fail=1
    fi
    if command -v bd >/dev/null 2>&1; then
      echo "ok  bd: $(bd --version)"
    else
      echo "missing  bd (run just install)"
      fail=1
    fi
    exit "$fail"

[group('home')]
[doc('Print the deploy URL and the local Develop URLs')]
urls:
    @echo "deploy:  https://flightdeck.personal-cloud.ts.net"
    @echo "deploy:  https://100.85.88.36:8443" # gitleaks:allow
    @echo "web:     http://localhost:3001"
    @echo "api:     http://localhost:3000"
    @echo "rustfs:  http://localhost:9001/rustfs/console/"

# --- dispatch ---

[group('dispatch')]
[doc('Run the laptop dispatcher in this terminal')]
dispatch:
    #!/usr/bin/env bash
    set -euo pipefail
    export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-$HOME/.config/flightdeck/ca.crt}"
    exec mise exec -- bun "{{root}}/packages/laptop-dispatch/src/index.ts"

[group('dispatch')]
[doc('Install and start the laptop dispatcher for this login')]
dispatch-install:
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p "$HOME/.config/systemd/user" "$HOME/.config/flightdeck"
    if systemctl --user is-enabled --quiet flightdeck-dispatch.service 2>/dev/null || systemctl --user is-active --quiet flightdeck-dispatch.service 2>/dev/null; then
      systemctl --user disable --now flightdeck-dispatch.service
    fi
    install -m 644 "{{root}}/scripts/flightdeck-dispatch.service" "$HOME/.config/systemd/user/flightdeck-dispatch.service"
    systemctl --user daemon-reload
    systemctl --user enable --now flightdeck-dispatch.service
    systemctl --user --no-pager --lines=20 status flightdeck-dispatch.service

[group('dispatch')]
[doc('Show the laptop dispatcher service')]
dispatch-status:
    systemctl --user --no-pager --lines=30 status flightdeck-dispatch.service

# --- bootstrap ---

[group('bootstrap')]
[doc('Initialize submodule, ensure remotes, then install')]
bootstrap: init-submodules remotes install

[group('bootstrap')]
[doc('Initialize the forks/beads submodule if missing')]
init-submodules:
    #!/usr/bin/env bash
    set -euo pipefail
    if [ ! -e "{{beads}}/.git" ]; then
      git -C "{{root}}" submodule update --init --recursive forks/beads
    else
      echo "forks/beads submodule already present"
    fi

[group('bootstrap')]
[doc('Ensure origin, upstream, and upstream-main on root and forks/beads')]
remotes: need-beads
    #!/usr/bin/env bash
    set -euo pipefail
    ensure() {
      local dir=$1 origin=$2 upstream=$3
      local current
      current="$(git -C "$dir" remote get-url origin)"
      if [ "$current" != "$origin" ]; then
        echo "origin for $dir is $current, expected $origin" >&2
        exit 1
      fi
      if git -C "$dir" remote get-url upstream >/dev/null 2>&1; then
        git -C "$dir" remote set-url upstream "$upstream"
      else
        git -C "$dir" remote add upstream "$upstream"
      fi
      git -C "$dir" fetch upstream
      if git -C "$dir" show-ref --verify --quiet refs/heads/upstream-main; then
        git -C "$dir" branch --set-upstream-to=upstream/main upstream-main
      else
        git -C "$dir" branch --track upstream-main upstream/main
      fi
    }
    ensure "{{root}}" "git@github.com:Chris-Alexander-Pop/itsaplan.git" "https://github.com/croffasia/itsaplan.git"
    ensure "{{beads}}" "git@github.com:Chris-Alexander-Pop/beads.git" "https://github.com/gastownhall/beads.git"

[group('bootstrap')]
[doc('Install workspace deps and build bd from forks/beads')]
install: need-beads
    mise exec -- bun install --cwd "{{root}}"
    CO="{{beads_co}}" make -C "{{beads}}" install
    @echo "bun: $(mise exec -- bun --version)"
    @echo "bd: $(bd --version)"

# --- deploy ---

[group('deploy')]
[doc('Build the production stack on the deploy VM')]
ship:
    bash "{{root}}/scripts/ship.sh"

[group('deploy')]
[doc('Show the production stack on the deploy VM')]
ship-status:
    ssh -o BatchMode=yes deploy 'docker compose -f /opt/personal-cloud/apps/flightdeck/compose.yaml --env-file /opt/personal-cloud/apps/flightdeck/.env ps'

[group('deploy')]
[doc('Follow production stack logs on the deploy VM')]
ship-logs:
    ssh -o BatchMode=yes deploy 'docker compose -f /opt/personal-cloud/apps/flightdeck/compose.yaml --env-file /opt/personal-cloud/apps/flightdeck/.env logs -f'

# --- plan ---

[group('plan')]
[doc('Interactive workspace setup; choose Develop')]
setup:
    cd "{{root}}" && mise exec -- bun --no-env-file run setup

[group('plan')]
[doc('Start Develop Postgres and RustFS')]
up: need-env
    #!/usr/bin/env bash
    set -euo pipefail
    eval "$(portree --manifest "{{root}}/portree.toml" env --format shell)"
    cd "{{root}}"
    {{compose_dev}} up -d
    {{compose_dev}} up -d --wait --no-recreate postgres

[group('plan')]
[doc('Stop Develop Postgres and RustFS; keep volumes')]
down:
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{root}}"
    {{compose_dev}} down
    portree --manifest "{{root}}/portree.toml" down

[group('plan')]
[doc('Show Develop stack containers')]
ps:
    cd "{{root}}" && {{compose_dev}} ps

[group('plan')]
[doc('Follow Develop stack logs')]
logs:
    cd "{{root}}" && {{compose_dev}} logs -f

[group('plan')]
[doc('Run api, web, worker, and bot on the host')]
dev: need-env up
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{root}}"
    eval "$(portree --manifest "{{root}}/portree.toml" env --format shell)"
    rewrite_port() {
        printf '%s' "$1" | sed -E "s#((@|://)(localhost|127\\.0\\.0\\.1):)[0-9]+#\\1$2#"
    }
    if [[ -f .env ]]; then
        if [[ -n "${POSTGRES_PORT:-}" ]]; then
            db="$(grep -E '^DATABASE_URL=' .env | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")"
            if [[ -n "$db" ]]; then
                DATABASE_URL="$(rewrite_port "$db" "$POSTGRES_PORT")"
                export DATABASE_URL
            fi
        fi
        if [[ -n "${RUSTFS_PORT:-}" ]]; then
            s3="$(grep -E '^S3_ENDPOINT=' .env | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")"
            if [[ -n "$s3" ]]; then
                S3_ENDPOINT="$(rewrite_port "$s3" "$RUSTFS_PORT")"
                export S3_ENDPOINT
            fi
        fi
    fi
    exec mise exec -- bun run dev

[group('plan')]
[doc('Apply upstream, test, and dev_intel migrations against local Develop Postgres')]
migrate: need-env
    #!/usr/bin/env bash
    set -euo pipefail
    cd "{{root}}"
    resolve_db_url() {
      local file="$1"
      local url
      url="$(grep -E '^DATABASE_URL=' "$file" | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")"
      local mapped
      mapped="$({{compose_dev}} port postgres 5432 2>/dev/null | head -1 | awk -F: '{print $NF}' || true)"
      if [[ -n "$mapped" && -n "$url" ]]; then
        echo "$url" | sed -E "s|(postgres(ql)?://[^/@]+@[^:/]+):[0-9]+|\1:${mapped}|"
      else
        echo "$url"
      fi
    }
    DEV_URL="$(resolve_db_url .env)"
    DATABASE_URL="$DEV_URL" SKIP_PRE_MIGRATION_BACKUP=1 mise exec -- bun --env-file=.env packages/db/src/migrate.ts
    if [ -f .env.test ]; then
      TEST_URL="$(resolve_db_url .env.test)"
      DATABASE_URL="$TEST_URL" SKIP_PRE_MIGRATION_BACKUP=1 mise exec -- bun --env-file=.env.test packages/db/src/migrate.ts
    fi

[group('plan')]
[doc('Run upstream and dev_intel database migrations (alias for migrate)')]
migrate-all: migrate

[group('plan')]
[doc('Open Drizzle Studio against the Develop database')]
studio: need-env
    cd "{{root}}" && mise exec -- bun run db:studio

[group('plan')]
[doc('Generate an upstream Drizzle migration')]
db-generate:
    cd "{{root}}" && mise exec -- bun run db:generate

[group('plan')]
[doc('Run typecheck, lint, and standalone tests across the workspace')]
check-all:
    cd "{{root}}" && mise exec -- bun run typecheck && mise exec -- bun run lint && mise exec -- bun run test:standalone

[group('plan')]
[doc('Run lint, typecheck, and format checks')]
check:
    cd "{{root}}" && mise exec -- bun run lint
    cd "{{root}}" && mise exec -- bun run typecheck
    cd "{{root}}" && mise exec -- bun run format:check

[group('plan')]
[doc('Run all test suites; needs Develop setup')]
test: need-env
    cd "{{root}}" && mise exec -- bun run test

[group('plan')]
[doc('Run the api test suite')]
test-api: need-env
    cd "{{root}}/apps/api" && mise exec -- bun run test

[group('plan')]
[doc('Run the CI container suite from docker-compose.test.yml')]
test-ci:
    cd "{{root}}" && docker compose -f docker-compose.test.yml build
    cd "{{root}}" && docker compose -f docker-compose.test.yml run --rm api-test
    cd "{{root}}" && docker compose -f docker-compose.test.yml down -v

[group('plan')]
[doc('Write Prettier formatting across the workspace')]
format:
    cd "{{root}}" && mise exec -- bun run format

[group('plan')]
[doc('Build the workspace')]
build:
    cd "{{root}}" && mise exec -- bun run build

[group('plan')]
[doc('Run a command in the workspace root, for example: just plan bun run lint')]
plan *args:
    @cd "{{root}}" && "$@"

[group('plan')]
[doc('Delete Develop volumes; requires CONFIRM=wipe')]
wipe-dev:
    #!/usr/bin/env bash
    set -euo pipefail
    if [ "${CONFIRM:-}" != "wipe" ]; then
      echo "refusing to delete Develop volumes; rerun with CONFIRM=wipe" >&2
      exit 1
    fi
    cd "{{root}}"
    {{compose_dev}} down -v

# --- beads ---

[group('beads')]
[doc('Rebuild and install bd from forks/beads')]
bd-install: need-beads
    CO="{{beads_co}}" make -C "{{beads}}" install
    @echo "bd: $(bd --version)"

[group('beads')]
[doc('Build ./bd in forks/beads without installing it')]
bd-build: need-beads
    CO="{{beads_co}}" make -C "{{beads}}" build

[group('beads')]
[doc('Diagnose the Beads CGO build environment')]
bd-doctor: need-beads
    CO="{{beads_co}}" make -C "{{beads}}" doctor-build

[group('beads')]
[doc('Run the Beads Go test suite')]
beads-test: need-beads
    CO="{{beads_co}}" make -C "{{beads}}" test-go

[group('beads')]
[doc('Run Beads gofmt, short tests, and test-go')]
beads-check: need-beads
    CO="{{beads_co}}" make -C "{{beads}}" check-go

[group('beads')]
[doc('Run a command in forks/beads, for example: just beads-sh git status')]
beads-sh *args: need-beads
    @cd "{{beads}}" && "$@"

[group('beads')]
[doc('Pull Dolt state in a Beads repo: just dolt-pull ~/path/to/repo')]
dolt-pull repo:
    cd "{{repo}}" && bd dolt pull

[group('beads')]
[doc('Push Dolt state in a Beads repo: just dolt-push ~/path/to/repo')]
dolt-push repo:
    cd "{{repo}}" && bd dolt push

# --- git ---

[group('git')]
[doc('Safety-checked commit helper showing staged/unstaged summary and submodule status')]
commit *args:
    #!/usr/bin/env bash
    set -euo pipefail
    echo "=== Staged changes ==="
    if git -C "{{root}}" diff --cached --quiet; then
      echo "(none)"
    else
      git -C "{{root}}" diff --cached --stat
    fi
    echo
    echo "=== Unstaged / untracked ==="
    unstaged="$(git -C "{{root}}" status --short)"
    if [ -n "$unstaged" ]; then
      printf '%s\n' "$unstaged"
    else
      echo "(clean)"
    fi
    echo
    if [ -e "{{beads}}/.git" ]; then
      beads_dirty="$(git -C "{{beads}}" status --porcelain)"
      gitlink_dirty="$(git -C "{{root}}" diff --cached --name-only -- forks/beads; git -C "{{root}}" diff --name-only -- forks/beads)"
      if [ -n "$beads_dirty" ]; then
        echo "REMINDER: forks/beads submodule has uncommitted changes:"
        git -C "{{beads}}" status --short
      elif [ -n "$gitlink_dirty" ]; then
        echo "REMINDER: forks/beads submodule pointer changed in root; ensure submodule commits are pushed first."
      else
        echo "submodule forks/beads: clean"
      fi
      echo
    fi
    if [ $# -eq 0 ]; then
      echo "Pass git commit arguments, e.g.: just commit -m \"feat(scope): summary [bd-xxx]\""
      exit 0
    fi
    allow_empty_stage=0
    for arg in "$@"; do
      case "$arg" in
        -a|--all|--amend) allow_empty_stage=1 ;;
      esac
    done
    if [ "$allow_empty_stage" -eq 0 ] && git -C "{{root}}" diff --cached --quiet; then
      echo "Aborting: nothing staged. Stage changes with git add or pass -a." >&2
      exit 1
    fi
    exec git -C "{{root}}" commit "$@"

[group('git')]
[doc('Fetch upstream and dry-run or merge upstream/main into root (pass --dry-run, --beads, or --all)')]
sync-upstream *args:
    #!/usr/bin/env bash
    set -euo pipefail
    dry_run=0
    include_beads=0
    for arg in "$@"; do
      case "$arg" in
        --dry-run|-n) dry_run=1 ;;
        --beads|--all) include_beads=1 ;;
        *)
          echo "Unknown option: $arg (supported: --dry-run, --beads, --all)" >&2
          exit 1
          ;;
      esac
    done

    sync_repo() {
      local label=$1 dir=$2
      local branch
      branch="$(git -C "$dir" branch --show-current)"
      if [ "$branch" != "main" ]; then
        echo "$label is on $branch; checkout main before syncing upstream" >&2
        exit 1
      fi
      if [ -n "$(git -C "$dir" status --porcelain)" ]; then
        echo "$label has local changes; commit or stash before syncing upstream" >&2
        exit 1
      fi
      git -C "$dir" fetch upstream
      if git -C "$dir" merge-base --is-ancestor upstream/main HEAD; then
        echo "$label already contains upstream/main"
        return 0
      fi
      if [ "$dry_run" -eq 1 ]; then
        if git -C "$dir" merge --no-commit --no-ff upstream/main; then
          if git -C "$dir" rev-parse -q --verify MERGE_HEAD >/dev/null 2>&1; then
            git -C "$dir" merge --abort
          fi
          echo "$label dry-run merge is clean"
        else
          git -C "$dir" merge --abort >/dev/null 2>&1 || true
          echo "$label dry-run merge has conflicts" >&2
          exit 1
        fi
      else
        if git -C "$dir" show-ref --verify --quiet refs/heads/upstream-main; then
          git -C "$dir" checkout upstream-main
          git -C "$dir" merge --ff-only upstream/main
          git -C "$dir" checkout main
        fi
        git -C "$dir" merge --no-edit upstream/main
        echo "$label merged upstream/main into main"
      fi
    }

    sync_repo "root" "{{root}}"
    if [ "$include_beads" -eq 1 ]; then
      if [ ! -e "{{beads}}/.git" ]; then
        echo "missing {{beads}}; run just init-submodules" >&2
        exit 1
      fi
      sync_repo "forks/beads" "{{beads}}"
      if [ "$dry_run" -eq 0 ]; then
        echo "merged upstream/main into root and forks/beads; rebuild bd with just bd-install if needed"
      fi
    fi

[group('git')]
[doc('Fetch origin and upstream for root and forks/beads')]
fetch:
    git -C "{{root}}" fetch origin
    git -C "{{root}}" fetch upstream
    if [ -e "{{beads}}/.git" ]; then git -C "{{beads}}" fetch origin && git -C "{{beads}}" fetch upstream; fi

[group('git')]
[doc('Dry-run merge upstream/main into root and forks/beads')]
merge-check:
    just sync-upstream --dry-run --all

[group('git')]
[doc('Merge upstream/main into root and forks/beads')]
merge-upstream:
    just sync-upstream --all

[group('git')]
[doc('Push root and forks/beads main branches to origin')]
push-forks: need-beads
    git -C "{{root}}" push origin main
    git -C "{{beads}}" push origin main

[group('git')]
[doc('Push root main to Forgejo backup remote')]
push-forgejo:
    git -C "{{root}}" push forgejo main

# --- bridge ---

[group('bridge')]
[doc('Link the beads-bridge binary onto PATH')]
bridge-link: need-bridge-pkg
    cd "{{root}}/packages/beads-bridge" && mise exec -- bun link

[group('bridge')]
[doc('Bind a Git repo: just bridge-init ~/path/to/repo')]
bridge-init repo *args: need-bridge
    cd "{{repo}}" && beads-bridge init {{args}}

[group('bridge')]
[doc('One-shot sync for a Git repo: just bridge-sync ~/path/to/repo')]
bridge-sync repo *args: need-bridge
    cd "{{repo}}" && beads-bridge sync {{args}}

[group('bridge')]
[doc('Run the local beads-bridge daemon')]
bridge-daemon: need-bridge-pkg
    cd "{{root}}" && mise exec -- bun run beads:daemon

[group('bridge')]
[doc('Show beads-bridge binding status for a Git repo')]
bridge-status repo *args: need-bridge
    cd "{{repo}}" && beads-bridge status {{args}}

# --- guards ---

[private]
need-beads:
    @test -e "{{beads}}/.git" || { echo "missing {{beads}}; run just init-submodules" >&2; exit 1; }

[private]
need-env:
    @test -f "{{root}}/.env" || { echo "missing {{root}}/.env; run just setup and choose Develop" >&2; exit 1; }

[private]
need-bridge-pkg:
    @test -f "{{root}}/packages/beads-bridge/package.json" || { echo "packages/beads-bridge is missing" >&2; exit 1; }

[private]
need-bridge: need-bridge-pkg
    @command -v beads-bridge >/dev/null 2>&1 || { echo "beads-bridge is not on PATH; run just bridge-link" >&2; exit 1; }
