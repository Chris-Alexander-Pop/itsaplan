import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const AGENTS_START = '<!-- beads-bridge:start -->';
export const AGENTS_END = '<!-- beads-bridge:end -->';

export const AGENTS_CONTRACT = `## Task & Memory Workflow (Beads)
This repository tracks all work in Beads (\`bd\`), synced automatically to our central dashboard.
- Start every session with \`bd prime\` and check \`bd ready --json\` for unblocked work.
- Claim your task before editing code: \`bd update <id> --claim\`.
- If you discover bugs, follow-ups, or prerequisites, log them immediately:
  \`bd create "<title>" -t task -p 2\` and link with \`bd dep add <blocker> <blocked>\`.
- Record durable architectural decisions or gotchas with \`bd remember "<insight>"\`.
- Reference the bead ID in commit messages (e.g., \`feat(auth): refresh tokens [bd-a3f8]\`).
- When tests pass, close with a concise summary: \`bd close <id> --reason "<summary + commit SHA>"\`.
- Never maintain separate Markdown TODO lists.`;

export function agentsBlock(): string {
  return `${AGENTS_START}\n${AGENTS_CONTRACT}\n${AGENTS_END}`;
}

export function upsertAgentsContract(repoPath: string): void {
  const path = join(repoPath, 'AGENTS.md');
  const block = agentsBlock();
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const start = current.indexOf(AGENTS_START);
  const end = current.indexOf(AGENTS_END);
  let next: string;
  if (start >= 0 && end > start) {
    next = `${current.slice(0, start)}${block}${current.slice(end + AGENTS_END.length)}`;
  } else if (current.trim().length === 0) {
    next = `${block}\n`;
  } else {
    next = `${current.replace(/\s*$/, '')}\n\n${block}\n`;
  }
  writeFileSync(path, next.endsWith('\n') ? next : `${next}\n`);
}
