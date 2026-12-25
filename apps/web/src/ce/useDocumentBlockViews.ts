'use client';

import { CUSTOM_DOCUMENT_BLOCK_VIEWS } from '@/features/documents/blocks/CustomDocumentBlocks';
import type { DocumentBlockViews } from '@/utils/documentExtensions';

export default function useDocumentBlockViews(): DocumentBlockViews {
  return CUSTOM_DOCUMENT_BLOCK_VIEWS;
}
