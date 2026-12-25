'use client';

import type { ImportSourceEntry } from '@/features/settings/types/importSource';

// Returns the working import sources for the project settings import tab.
export default function useImportSources(core: ImportSourceEntry[]): ImportSourceEntry[] {
  return core;
}
