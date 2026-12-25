# Why Beads Beats Backlog.md Here

The canonical source for these requirements is [spec.md](spec.md). The exact edge projection is in [sync.md](sync.md).

Before designing the integration, the local execution layer has to be locked in. Between Beads (`bd`) and Backlog.md, Beads is the decisive winner whenever a central tracker like Flightdeck already exists.

| Criterion | Beads (`bd`) | Backlog.md | Impact on this architecture |
| --- | --- | --- | --- |
| Storage engine | Embedded Dolt, version-controlled SQL with cell-level merge | Flat Markdown files with YAML frontmatter in `backlog/` | Dolt gives deterministic SQL queries, atomic writes, and automatic cell-level merges across parallel agents. |
| ID generation | Hash-based and hierarchical (`bd-a3f8`, `bd-a3f8.1.1`) | Sequential integers (`TASK-1`, `TASK-2`) | Parallel agents running in Git worktrees with concurrency greater than 1 never collide on IDs in Beads. Sequential Markdown IDs collide frequently across branches. |
| Dependency graph | First-class typed DAG (`blocks`, `parent-child`, `relates-to`, `duplicates`, `supersedes`) plus atomic `bd update --claim` | Basic prerequisite lists parsed from Markdown plus `task flow` | Beads' typed edges project onto Flightdeck's native issue links (`blocks`, `relates`, `duplicates`) and subtasks. Original edge types stay in `raw_edges`. |
| External sync readiness | Purpose-built for bidirectional tracker sync (`external_ref`, watermarks, JSONL export, stable hash IDs) | No built-in bidirectional tracker sync; requires scraping Markdown sections | Syncing structured SQL/JSON from `bd` is dramatically less brittle than round-tripping YAML plus Markdown prose. |
| Repo cleanliness | Supports `--stealth` and `--contributor` modes with zero pollution on shared or OSS repos | Commits a `backlog/` directory into the repo | Private agent tasks can be tracked on forked or shared repos without leaking task files into PRs. |
| Agent context efficiency | Semantic compaction of closed tasks plus `bd remember` and `bd prime` persistent memory | Full Markdown files read into context | Agent prompts stay lean, and a clean `bd remember` feed can be mirrored into Flightdeck Docs. |

Backlog.md shines when the goal is human-readable Markdown in Git instead of a web app. Because Flightdeck already provides the rich UI, Kanban, Timeline, and Docs, adding Backlog.md would duplicate the UI layer poorly. Beads complements Flightdeck cleanly: Beads is the machine-speed local execution graph, and Flightdeck is the human command center and portfolio brain.

`bd` for this project is built from the personal Beads fork at `forks/beads/`.
