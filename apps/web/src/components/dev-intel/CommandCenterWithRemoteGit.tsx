'use client';

import { useState } from 'react';
import CommandCenterPage from '@/components/dev-intel/CommandCenterPage';
import RemoteGitActionSheet from '@/components/dev-intel/RemoteGitActionSheet';
import type { MultigitRepoItem } from '@/features/dev-intel/multigit.service';
import MobileCommandCenterPage from '@/features/mobile/MobileCommandCenterPage';

export function CommandCenterWithRemoteGit() {
  const [remoteRepo, setRemoteRepo] = useState<MultigitRepoItem | null>(null);
  return (
    <>
      <CommandCenterPage onOpenRemoteGit={(repo) => setRemoteRepo(repo)} />
      <RemoteGitActionSheet
        repo={remoteRepo}
        open={remoteRepo !== null}
        onOpenChange={(open) => {
          if (!open) setRemoteRepo(null);
        }}
      />
    </>
  );
}

export function MobileCommandCenterWithRemoteGit() {
  const [remoteRepo, setRemoteRepo] = useState<MultigitRepoItem | null>(null);
  return (
    <>
      <MobileCommandCenterPage onOpenRemoteGit={(repo) => setRemoteRepo(repo)} />
      <RemoteGitActionSheet
        repo={remoteRepo}
        open={remoteRepo !== null}
        onOpenChange={(open) => {
          if (!open) setRemoteRepo(null);
        }}
      />
    </>
  );
}
