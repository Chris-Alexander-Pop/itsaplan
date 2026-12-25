# Standard `AGENTS.md` Contract (Per Repo)

The canonical source for these requirements is [spec.md](spec.md).

Every repo registered with `beads-bridge` gets this minimal contract in its `AGENTS.md`. Coding agents never need to know that Flightdeck exists during normal coding loops.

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
