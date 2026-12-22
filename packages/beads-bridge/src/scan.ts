import { PlanApi, type FetchLike, type TelemetryEvent } from './api';
import { apiKeyOf, bindingForRepo, loadConfig } from './config';
import { gitRoot } from './git';
import { cursorFromHeads, readGitHeads, readGitLog, type GitCursor } from './git-log';

const BATCH = 200;

function cursorOf(value: Record<string, unknown> | undefined): GitCursor | null {
  const heads = value?.heads;
  if (!heads || typeof heads !== 'object' || Array.isArray(heads)) return null;
  const mapped: Record<string, string> = {};
  for (const [name, sha] of Object.entries(heads as Record<string, unknown>)) {
    if (typeof sha === 'string' && sha) mapped[name] = sha;
  }
  return { heads: mapped };
}

function toEvent(commit: ReturnType<typeof readGitLog>[number]): TelemetryEvent {
  return {
    eventType: 'commit',
    externalKey: commit.sha,
    occurredAt: commit.occurredAt,
    summary: commit.subject,
    branch: commit.branch,
    filesChanged: commit.filesChanged,
    insertions: commit.insertions,
    deletions: commit.deletions,
    beadId: commit.beadId,
    actorKind: 'human',
    actorName: commit.author || null,
    payload: { author: commit.author },
  };
}

export async function scanGitTelemetry(opts: { cwd?: string; fetchImpl?: FetchLike } = {}) {
  const repoPath = gitRoot(opts.cwd ?? process.cwd());
  const config = loadConfig();
  const stored = bindingForRepo(config, repoPath);
  if (!stored) throw new Error('This repository is not bound. Run beads-bridge init first.');
  const api = new PlanApi(config.apiUrl, apiKeyOf(config), opts.fetchImpl);
  const binding = await api.getBinding(stored.bindingId);
  const previous = cursorOf(binding.lastGitCursor);
  const commits = readGitLog(repoPath, previous);
  const heads = readGitHeads(repoPath);
  const cursor = cursorFromHeads(heads);
  let inserted = 0;
  let skipped = 0;
  if (commits.length === 0) {
    const result = await api.telemetry(stored.bindingId, [], cursor);
    return { inserted: result.inserted, skipped: result.skipped, scanned: 0 };
  }
  for (let i = 0; i < commits.length; i += BATCH) {
    const batch = commits.slice(i, i + BATCH).map(toEvent);
    const last = i + BATCH >= commits.length;
    const result = await api.telemetry(stored.bindingId, batch, last ? cursor : undefined);
    inserted += result.inserted;
    skipped += result.skipped;
  }
  return { inserted, skipped, scanned: commits.length };
}
