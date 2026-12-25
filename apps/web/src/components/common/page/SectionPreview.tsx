'use client';

import type { ReactNode } from 'react';

// The page of a preview: shown, not used, with its skeletons still.
export const SECTION_PREVIEW_CONTENT_CLASS =
  'pointer-events-none select-none [&_[data-slot=skeleton]]:animate-none';

// Unlocked section preview container without paywall banners.
export default function SectionPreview({
  children,
}: {
  feature?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-8 pb-10">
      <div className={SECTION_PREVIEW_CONTENT_CLASS} aria-hidden>
        {children}
      </div>
    </div>
  );
}
