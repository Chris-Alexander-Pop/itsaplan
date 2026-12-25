'use client';

import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  FilePlus2,
  FileText,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useShellRoute } from '@/hooks/useShellRoute';
import Markdown from '@/components/common/Markdown';
import ConfirmDialog from '@/components/common/overlay/ConfirmDialog';
import Modal from '@/components/common/overlay/Modal';
import PageHeader from '@/components/common/page/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import DocumentTopBar from '../components/DocumentTopBar';
import DocumentsCrumbs from '../components/DocumentsCrumbs';
import {
  type DocumentTemplate,
  type DocumentTemplateInput,
  TEMPLATE_CATEGORIES,
  type TemplateCategory,
  useCreateDocumentFromTemplateMutation,
  useCreateDocumentTemplateMutation,
  useDeleteDocumentTemplateMutation,
  useDocumentTemplatesQuery,
  useUpdateDocumentTemplateMutation,
} from './documentTemplates.service';

const CATEGORY_LABELS: Record<TemplateCategory, string> = {
  engineering: 'Engineering',
  rfc: 'RFC',
  postmortem: 'Postmortem',
  runbook: 'Runbook',
  meeting: 'Meeting',
  general: 'General',
};

function TemplateEditorModal({
  initial,
  saving,
  onSave,
  onClose,
}: {
  initial?: DocumentTemplate;
  saving: boolean;
  onSave: (input: DocumentTemplateInput) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [category, setCategory] = useState<TemplateCategory>(initial?.category ?? 'engineering');
  const [content, setContent] = useState(
    initial?.content ?? '# [Title]\n\n## Overview\n\n## Details\n- \n',
  );
  const [mode, setMode] = useState<'write' | 'preview'>('write');

  const isValid = title.trim().length > 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isValid) return;
    await onSave({
      title: title.trim(),
      description: description.trim(),
      category,
      content,
    });
  }

  return (
    <Modal
      title={initial ? 'Edit template' : 'New document template'}
      description="Create reusable Markdown templates for specs, RFCs, postmortems, runbooks, and meeting notes."
      onClose={onClose}
      wide
    >
      <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="tpl-title">Title</Label>
            <Input
              id="tpl-title"
              required
              autoFocus
              maxLength={160}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Architecture Decision Record"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="tpl-category">Category</Label>
            <Select value={category} onValueChange={(v) => setCategory(v as TemplateCategory)}>
              <SelectTrigger id="tpl-category" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TEMPLATE_CATEGORIES.map((cat) => (
                  <SelectItem key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="tpl-desc">Description</Label>
          <Input
            id="tpl-desc"
            maxLength={1000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="When should teammates reach for this template?"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="tpl-content">Markdown content</Label>
            <div className="flex items-center gap-1 rounded-md bg-muted p-0.5">
              <button
                type="button"
                className={cn(
                  'rounded px-2.5 py-1 text-xs font-medium transition-colors',
                  mode === 'write' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground',
                )}
                onClick={() => setMode('write')}
              >
                Write
              </button>
              <button
                type="button"
                className={cn(
                  'rounded px-2.5 py-1 text-xs font-medium transition-colors',
                  mode === 'preview' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground',
                )}
                onClick={() => setMode('preview')}
              >
                Preview
              </button>
            </div>
          </div>

          {mode === 'write' ? (
            <Textarea
              id="tpl-content"
              rows={12}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="font-mono text-xs leading-relaxed"
              placeholder="# Template heading..."
            />
          ) : (
            <div className="min-h-[260px] max-h-[380px] overflow-y-auto rounded-md border border-border bg-muted/20 p-4 text-sm">
              {content.trim() ? (
                <Markdown agentBlocks={false}>{content}</Markdown>
              ) : (
                <p className="text-xs text-muted-foreground">Nothing to preview yet.</p>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-border/50 pt-4">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={!isValid || saving}>
            {saving ? 'Saving…' : initial ? 'Save template' : 'Create template'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default function DocumentTemplatesPage() {
  const workspace = useCurrentWorkspace();
  const route = useShellRoute();
  const spaceKey = route.projectKey ?? '';
  const workspaceId = workspace?.id ?? 0;

  const { data: templates, isLoading, error } = useDocumentTemplatesQuery(workspace?.id);
  const createMutation = useCreateDocumentTemplateMutation(workspaceId);
  const updateMutation = useUpdateDocumentTemplateMutation(workspaceId);
  const deleteMutation = useDeleteDocumentTemplateMutation(workspaceId);
  const createDocMutation = useCreateDocumentFromTemplateMutation();

  const [category, setCategory] = useState<TemplateCategory | 'all'>('all');
  const [editing, setEditing] = useState<DocumentTemplate | 'new' | null>(null);
  const [deleting, setDeleting] = useState<DocumentTemplate | null>(null);
  const [previewing, setPreviewing] = useState<DocumentTemplate | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [createdDocNotice, setCreatedDocNotice] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const list = templates ?? [];
    if (category === 'all') return list;
    return list.filter((t) => t.category === category);
  }, [templates, category]);

  async function handleSave(input: DocumentTemplateInput) {
    if (editing === 'new') {
      await createMutation.mutateAsync(input);
    } else if (editing && !editing.isBuiltIn) {
      await updateMutation.mutateAsync({ templateId: editing.id, patch: input });
    }
    setEditing(null);
  }

  async function handleCopy(tpl: DocumentTemplate) {
    try {
      await navigator.clipboard.writeText(tpl.content);
      setCopiedId(tpl.id);
      setTimeout(() => setCopiedId((prev) => (prev === tpl.id ? null : prev)), 2000);
    } catch {
      // Clipboard API may be blocked in insecure contexts.
    }
  }

  async function handleCreateDoc(tpl: DocumentTemplate) {
    if (!workspace) return;
    setCreatedDocNotice(null);
    const doc = await createDocMutation.mutateAsync({
      workspaceId: workspace.id,
      projectKey: route.projectKey || null,
      title: tpl.title,
      content: tpl.content,
    });
    setCreatedDocNotice(`Created "${doc.title}"`);
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DocumentTopBar>
        <DocumentsCrumbs spaceKey={spaceKey} current="Templates" />
      </DocumentTopBar>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="slide-in-from-bottom-1.5 flex animate-in flex-col gap-6 px-4 pt-4 pb-24 fade-in-0 sm:px-6 sm:pt-6 lg:px-7 lg:pt-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <PageHeader
              className="mb-0"
              title="Document Templates"
              description="Reusable Markdown templates for engineering specs, RFCs, postmortems, runbooks, and team notes."
            />
            <Button size="sm" onClick={() => setEditing('new')} disabled={!workspace}>
              <Plus className="size-4" />
              New template
            </Button>
          </div>

          {createdDocNotice && (
            <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
              <span className="font-medium">
                {createdDocNotice} in {route.projectKey ? `project ${route.projectKey}` : 'workspace docs'}.
              </span>
              <button
                type="button"
                className="underline"
                onClick={() => setCreatedDocNotice(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant={category === 'all' ? 'secondary' : 'ghost'}
              onClick={() => setCategory('all')}
            >
              All
            </Button>
            {TEMPLATE_CATEGORIES.map((cat) => (
              <Button
                key={cat}
                size="sm"
                variant={category === cat ? 'secondary' : 'ghost'}
                onClick={() => setCategory(cat)}
              >
                {CATEGORY_LABELS[cat]}
              </Button>
            ))}
          </div>

          {isLoading || !workspace ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Skeleton className="h-44 w-full rounded-xl" />
              <Skeleton className="h-44 w-full rounded-xl" />
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
          ) : error ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">
              Failed to load document templates.
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-16 text-center">
              <FileText className="mb-3 size-8 text-muted-foreground" />
              <h3 className="text-sm font-semibold">No templates in this category</h3>
              <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                Create a custom Markdown template to standardize docs across your team.
              </p>
              <Button size="sm" className="mt-4" onClick={() => setEditing('new')}>
                <Plus className="size-4" />
                Create template
              </Button>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((tpl) => {
                const isCopied = copiedId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className="flex flex-col justify-between rounded-xl border border-border/60 bg-card p-5 shadow-sm transition-colors hover:border-border"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary">{CATEGORY_LABELS[tpl.category]}</Badge>
                          {tpl.isBuiltIn && (
                            <Badge variant="outline" className="gap-1 text-muted-foreground">
                              <Sparkles className="size-3" />
                              Starter
                            </Badge>
                          )}
                        </div>
                        {!tpl.isBuiltIn && (
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              onClick={() => setEditing(tpl)}
                              aria-label={`Edit ${tpl.title}`}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              onClick={() => setDeleting(tpl)}
                              aria-label={`Delete ${tpl.title}`}
                            >
                              <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                            </Button>
                          </div>
                        )}
                      </div>

                      <div>
                        <h3 className="text-sm font-semibold">{tpl.title}</h3>
                        {tpl.description && (
                          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                            {tpl.description}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/50 pt-3">
                      <Button
                        size="sm"
                        className="flex-1"
                        disabled={createDocMutation.isPending}
                        onClick={() => void handleCreateDoc(tpl)}
                      >
                        <FilePlus2 className="size-3.5" />
                        Use template
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setPreviewing(tpl)}
                        aria-label={`Preview ${tpl.title}`}
                      >
                        <Eye className="size-3.5" />
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleCopy(tpl)}
                        aria-label={`Copy markdown for ${tpl.title}`}
                      >
                        {isCopied ? (
                          <Check className="size-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {editing && (
        <TemplateEditorModal
          initial={editing === 'new' ? undefined : editing}
          saving={createMutation.isPending || updateMutation.isPending}
          onSave={handleSave}
          onClose={() => setEditing(null)}
        />
      )}

      {previewing && (
        <Modal
          title={previewing.title}
          description={previewing.description || CATEGORY_LABELS[previewing.category]}
          onClose={() => setPreviewing(null)}
          wide
        >
          <div className="space-y-4">
            <div className="max-h-[460px] overflow-y-auto rounded-lg border border-border/60 bg-muted/20 p-5 text-sm">
              <Markdown agentBlocks={false}>{previewing.content}</Markdown>
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-border/50 pt-4">
              <Button variant="outline" size="sm" onClick={() => void handleCopy(previewing)}>
                {copiedId === previewing.id ? (
                  <>
                    <Check className="size-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="size-3.5" />
                    Copy Markdown
                  </>
                )}
              </Button>
              <Button
                size="sm"
                disabled={createDocMutation.isPending}
                onClick={async () => {
                  await handleCreateDoc(previewing);
                  setPreviewing(null);
                }}
              >
                <FilePlus2 className="size-3.5" />
                Create Doc from Template
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete "${deleting.title}"?`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await deleteMutation.mutateAsync(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          <p className="text-sm text-muted-foreground">
            Existing documents created from this template will not be affected.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
