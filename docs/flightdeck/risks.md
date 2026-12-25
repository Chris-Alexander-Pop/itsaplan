# Key Risks and Mitigations

The canonical source for these requirements is [spec.md](spec.md).

| Risk | Mitigation |
| --- | --- |
| Upstream breaking changes in `flightdeck`. Current upstream is `2.0.0` and still moving quickly. | Keep custom code in the `dev_intel` DB schema and isolated folders. Pin upstream merges to tagged releases (`CHANGELOG.md`) and run `bun run test` on a staging branch before deploying. |
| Spec drift against current upstream names and types. | Treat [upstream-facts.md](upstream-facts.md) as the verified contract for table names, integer ids, hook paths, priorities, and Beads statuses. |
| Sync loops and duplicate tickets. | Enforce unique `(repo_binding_id, bead_id)`, store `external_ref` inside Beads, attach the `X-Sync-Origin` header, and gate every write with canonical content-hash comparison. |
| Duplicate agent runs on local claim. | Pass `suppressAgentTrigger: true` whenever `beads-bridge` sets the agent delegate column during a local push. Upstream currently queues a run when an issue is delegated to an agent with `trigger_on_assign` set. |
| Multi-machine drift between laptop and desktop. | Run `bd dolt pull` before sync and `bd dolt push` after sync so Dolt merges Beads state across machines. Flightdeck stays the visual and analytics projection. `machine_paths` maps repo folders per hostname. |
| Commit telemetry missed because a Git hook was skipped. | Have `beads-bridge daemon` scan `git log` and deduplicate by `(repo_binding_id, commit_sha)`. |
| Expired bridge API key. | Authenticate with `x-api-key`. On HTTP 401, prompt to rotate the key. Better-Auth keys cap at 365 days. |
| Sensitive or OSS repos polluted by task files. | Initialize shared repos with `bd init --stealth` or `bd init --contributor`. `beads-bridge` still syncs them into private projects in the Flightdeck instance without touching the repo's Git history. |
| Installing `bd` from an upstream release while the source of truth is the personal fork. | Build and install `bd` from `forks/beads/` with `make install`. |
