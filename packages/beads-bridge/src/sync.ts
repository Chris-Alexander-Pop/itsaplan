import { PlanApi, ApiError, type FetchLike, type PullIssue } from './api';
import {
  addDep,
  createBead,
  doltPull,
  doltPush,
  readBeads,
  readDoltHead,
  readMemories,
  removeDep,
  updateBead,
  type LocalBead,
} from './bd';
import { apiKeyOf, bindingForRepo, loadConfig, type StoredBinding } from './config';
import { gitRoot } from './git';
import {
  formatExternalRef,
  isSystemLabel,
  planPriorityToBeads,
  planStateToBeadsStatus,
  remoteMappedHash,
} from './mapping';
import { scanGitTelemetry } from './scan';
import { bindingState, loadState, writeBindingState, type BindingState } from './state';

export type SyncOptions = {
  cwd?: string;
  fetchImpl?: FetchLike;
  force?: boolean;
  direction?: 'both' | 'pull' | 'push';
};

function toPushBead(bead: LocalBead) {
  return {
    id: bead.id,
    title: bead.title,
    description: bead.description,
    status: bead.status,
    priority: bead.priority,
    issueType: bead.issueType,
    assignee: bead.assignee,
    parent: bead.parent,
    labels: bead.labels,
    edges: bead.edges,
    externalRef: bead.externalRef,
    closeReason: bead.closeReason,
    updatedAt: bead.updatedAt,
  };
}

function mappedRemoteHash(issue: PullIssue): string {
  return remoteMappedHash({
    title: issue.title,
    description: issue.description,
    priority: issue.priority,
    stateType: issue.stateType,
    typeName: issue.typeName,
    assigneeName: issue.delegateName ?? issue.assigneeName,
    parentBeadId: issue.parentBeadId,
    labels: issue.labels,
  });
}

function isEcho(issue: PullIssue, state: BindingState): boolean {
  const mapped = mappedRemoteHash(issue);
  if (issue.beadId && state.lastRemoteHashes[issue.beadId] === mapped) return true;
  return false;
}

async function writeExternalRefs(
  repoPath: string,
  projectKey: string,
  beads: LocalBead[],
  results: { beadId: string; issueId: number }[],
): Promise<boolean> {
  let wrote = false;
  const byId = new Map(beads.map((bead) => [bead.id, bead]));
  for (const result of results) {
    const bead = byId.get(result.beadId);
    const ref = formatExternalRef(projectKey, result.issueId);
    if (bead?.externalRef === ref) continue;
    updateBead(repoPath, result.beadId, { externalRef: ref });
    wrote = true;
  }
  return wrote;
}

function applyLinkedIssue(repoPath: string, bead: LocalBead, issue: PullIssue): void {
  const labels = issue.labels.filter((label) => !isSystemLabel(label));
  const missing = labels.filter(
    (label) => !bead.labels.some((current) => current.toLowerCase() === label.toLowerCase()),
  );
  const nextStatus = planStateToBeadsStatus(issue.stateType, bead.status);
  updateBead(repoPath, bead.id, {
    title: issue.title,
    description: issue.description,
    status: nextStatus,
    priority: planPriorityToBeads(issue.priority),
    type: issue.typeName?.toLowerCase() ?? bead.issueType,
    assignee: issue.delegateName ?? issue.assigneeName,
    parent: issue.depthClamped ? undefined : issue.parentBeadId,
    addLabels: missing,
  });

  const wanted = new Set(
    issue.links
      .filter((link) => link.targetBeadId)
      .map((link) => `${link.kind}:${link.targetBeadId}`),
  );
  for (const edge of bead.edges) {
    if (edge.type === 'parent-child' || edge.type === 'replies-to' || edge.type === 'until')
      continue;
    const kind =
      edge.type === 'duplicates'
        ? 'duplicates'
        : edge.type === 'blocks' || edge.type === 'conditional-blocks' || edge.type === 'waits-for'
          ? 'blocks'
          : 'relates';
    const key = `${kind}:${edge.dependsOnId}`;
    if (!wanted.has(key) && !wanted.has(`${kind}:${edge.issueId}`)) {
      removeDep(repoPath, edge.issueId, edge.dependsOnId);
    }
  }
  for (const link of issue.links) {
    if (!link.targetBeadId) continue;
    const exists = bead.edges.some(
      (edge) => edge.dependsOnId === link.targetBeadId || edge.issueId === link.targetBeadId,
    );
    if (exists) continue;
    const type =
      link.kind === 'blocks' ? 'blocks' : link.kind === 'duplicates' ? 'duplicates' : 'related';
    addDep(repoPath, bead.id, link.targetBeadId, type);
  }
}

export async function syncRepo(opts: SyncOptions = {}) {
  const repoPath = gitRoot(opts.cwd ?? process.cwd());
  const config = loadConfig();
  const stored = bindingForRepo(config, repoPath);
  if (!stored) throw new Error('This repository is not bound. Run beads-bridge init first.');
  const api = new PlanApi(config.apiUrl, apiKeyOf(config), opts.fetchImpl);
  let state = loadState();
  const local = bindingState(state, stored.bindingId);

  try {
    doltPull(repoPath);
    const liveHead = readDoltHead(repoPath);
    const liveRev = await api.boardRev(stored.projectId);
    const direction = opts.direction ?? 'both';
    if (
      direction === 'both' &&
      !opts.force &&
      local.lastDoltHead &&
      local.lastDoltHead === liveHead &&
      local.lastBoardRev === liveRev
    ) {
      await scanGitTelemetry({ cwd: repoPath, fetchImpl: opts.fetchImpl });
      return { skipped: true, bindingId: stored.bindingId };
    }

    let beads = readBeads(repoPath);
    let results: Awaited<ReturnType<PlanApi['push']>> = [];
    if (direction !== 'pull') {
      const memories = readMemories(repoPath);
      results = await api.push(stored.bindingId, beads.map(toPushBead), memories);
      const wroteRefs = await writeExternalRefs(repoPath, stored.projectKey, beads, results);
      if (wroteRefs) {
        beads = readBeads(repoPath);
        results = await api.push(stored.bindingId, beads.map(toPushBead), memories);
      }
    }

    const pull =
      direction === 'push'
        ? {
            unchanged: true,
            currentRev: liveRev,
            remoteCreate: false,
            issues: [],
            unlinked: [],
            orphaned: [],
          }
        : await api.pull(stored.bindingId, local.lastBoardRev);
    const hashes = { ...local.lastRemoteHashes };

    const unresolved: string[] = [];
    const orphaned: string[] = [];

    if (!pull.unchanged) {
      beads = readBeads(repoPath);
      const byId = new Map(beads.map((bead) => [bead.id, bead]));
      for (const issue of pull.issues) {
        if (!issue.beadId) continue;
        const bead = byId.get(issue.beadId);
        if (!bead) continue;
        const mapped = mappedRemoteHash(issue);
        const alreadyApplied =
          bead.title === issue.title &&
          bead.description === issue.description &&
          bead.priority === planPriorityToBeads(issue.priority);
        if (alreadyApplied || isEcho(issue, { ...local, lastRemoteHashes: hashes })) {
          hashes[issue.beadId] = mapped;
          continue;
        }
        applyLinkedIssue(repoPath, bead, issue);
        hashes[issue.beadId] = mapped;
      }

      if (pull.remoteCreate) {
        for (const issue of pull.unlinked) {
          const created = createBead(repoPath, {
            title: issue.title,
            description: issue.description,
            priority: planPriorityToBeads(issue.priority),
            type: issue.typeName?.toLowerCase() ?? 'task',
            status: planStateToBeadsStatus(issue.stateType, issue.rawBeadStatus),
            assignee: issue.delegateName ?? issue.assigneeName,
            parent: issue.parentBeadId,
            labels: issue.labels.filter((label) => !isSystemLabel(label)),
            externalRef: formatExternalRef(stored.projectKey, issue.issueId),
          });
          await api.push(stored.bindingId, [toPushBead(created)]);
          hashes[created.id] = mappedRemoteHash(issue);
        }
      }

      beads = readBeads(repoPath);
      for (const orphan of pull.orphaned) {
        const bead = beads.find((item) => item.id === orphan.beadId);
        if (!bead) continue;
        if (!bead.labels.includes('beads:orphaned')) {
          updateBead(repoPath, bead.id, { addLabels: ['beads:orphaned'] });
        }
        orphaned.push(bead.id);
      }
    }

    beads = readBeads(repoPath);
    const binding = await api.getBinding(stored.bindingId);
    for (const bead of beads) {
      if (!bead.assignee) continue;
      const mapped =
        binding.actorMapping[bead.assignee] ?? binding.actorMapping[bead.assignee.toLowerCase()];
      if (!mapped) unresolved.push(bead.assignee);
    }

    const afterHead = readDoltHead(repoPath);
    const afterRev = pull.currentRev;
    doltPush(repoPath);
    await scanGitTelemetry({ cwd: repoPath, fetchImpl: opts.fetchImpl });
    for (const result of results) {
      if (!hashes[result.beadId]) hashes[result.beadId] = result.remoteHash;
    }
    state = writeBindingState(state, stored.bindingId, {
      lastBoardRev: afterRev,
      lastDoltHead: afterHead,
      lastError: null,
      lastSyncAt: new Date().toISOString(),
      lastRemoteHashes: hashes,
      unresolvedAssignees: [...new Set(unresolved)],
      orphanedBeads: [...new Set(orphaned.length ? orphaned : local.orphanedBeads)],
    });
    return { skipped: false, bindingId: stored.bindingId, pushed: results.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'sync failed';
    writeBindingState(state, stored.bindingId, { lastError: message });
    if (error instanceof ApiError && error.status === 0) {
      throw error;
    }
    throw error;
  }
}

export function storedBinding(cwd = process.cwd()): StoredBinding {
  const repoPath = gitRoot(cwd);
  const stored = bindingForRepo(loadConfig(), repoPath);
  if (!stored) throw new Error('This repository is not bound. Run beads-bridge init first.');
  return stored;
}
