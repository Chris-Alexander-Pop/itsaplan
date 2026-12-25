'use client';

import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import PageHeader from './PageHeader';
import { SECTION_PREVIEW_CONTENT_CLASS } from './SectionPreview';

// Unlocked full-height preview page with a clean header.
export default function SectionPreviewPage({
  title,
  description,
  children,
}: {
  feature?: string;
  title: string;
  description: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <PageHeader
        title={title}
        description={description}
        className="mb-0 shrink-0 px-4 py-4 sm:px-6 lg:px-7"
      />
      <div
        className={cn(SECTION_PREVIEW_CONTENT_CLASS, 'flex min-h-0 flex-1 flex-col border-t')}
        aria-hidden
      >
        {children}
      </div>
    </div>
  );
}
