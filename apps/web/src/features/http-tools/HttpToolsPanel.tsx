'use client';

import { useMemo, useState } from 'react';
import {
  Globe,
  KeyRound,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import ConfirmDialog from '@/components/common/overlay/ConfirmDialog';
import Modal from '@/components/common/overlay/Modal';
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
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  type HttpTool,
  type HttpToolInput,
  type HttpToolMethod,
  type TestHttpToolResult,
  useCreateHttpToolMutation,
  useDeleteHttpToolMutation,
  useHttpToolsQuery,
  useTestHttpToolMutation,
  useUpdateHttpToolMutation,
} from './httpTools.service';

const HTTP_METHODS: HttpToolMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const METHOD_STYLES: Record<HttpToolMethod, string> = {
  GET: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  POST: 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300',
  PUT: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  PATCH: 'border-purple-500/30 bg-purple-500/10 text-purple-700 dark:text-purple-300',
  DELETE: 'border-destructive/30 bg-destructive/10 text-destructive',
};

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function detectParams(urlTemplate: string): string[] {
  const seen = new Set<string>();
  const matches = urlTemplate.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g);
  const out: string[] = [];
  for (const m of matches) {
    if (m[1] && !seen.has(m[1])) {
      seen.add(m[1]);
      out.push(m[1]);
    }
  }
  return out;
}

// Button compatible with `ToolCreateButton` in `useToolSources.ts`.
export function HttpToolCreateButton({ onCreate }: { onCreate: () => void }) {
  return (
    <Button type="button" variant="outline" size="sm" onClick={onCreate}>
      <Globe className="size-4" />
      New HTTP tool
    </Button>
  );
}

export function HttpToolEditorModal({
  teamId,
  initial,
  saving,
  onSave,
  onClose,
}: {
  teamId?: number;
  initial?: HttpTool;
  saving: boolean;
  onSave: (input: HttpToolInput) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [slug, setSlug] = useState(initial?.slug ?? '');
  const [slugTouched, setSlugTouched] = useState(Boolean(initial));
  const [description, setDescription] = useState(initial?.description ?? '');
  const [method, setMethod] = useState<HttpToolMethod>(initial?.method ?? 'POST');
  const [urlTemplate, setUrlTemplate] = useState(initial?.urlTemplate ?? '');
  const [timeoutMs, setTimeoutMs] = useState(String(initial?.timeoutMs ?? 15000));
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [headers, setHeaders] = useState<{ key: string; value: string }[]>([]);
  const [replaceHeaders, setReplaceHeaders] = useState(!initial?.hasHeaders);
  const [schemaText, setSchemaText] = useState(
    JSON.stringify(initial?.inputSchema ?? { type: 'object', properties: {} }, null, 2),
  );

  const detectedParams = useMemo(() => detectParams(urlTemplate), [urlTemplate]);

  const parsedSchema = useMemo(() => {
    try {
      const val = JSON.parse(schemaText || '{}') as unknown;
      if (!val || typeof val !== 'object' || Array.isArray(val)) {
        return { ok: false as const, error: 'Schema must be a JSON object' };
      }
      return { ok: true as const, value: val as Record<string, unknown> };
    } catch {
      return { ok: false as const, error: 'Invalid JSON syntax' };
    }
  }, [schemaText]);

  const parsedTimeout = Number(timeoutMs);
  const isValid =
    name.trim().length > 0 &&
    /^https?:\/\//i.test(urlTemplate.trim()) &&
    parsedSchema.ok &&
    Number.isFinite(parsedTimeout) &&
    parsedTimeout >= 500 &&
    parsedTimeout <= 120_000;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isValid || !parsedSchema.ok) return;

    const payload: HttpToolInput = {
      teamId: teamId ?? initial?.teamId ?? null,
      name: name.trim(),
      slug: (slugTouched ? slug : slugify(name)) || undefined,
      description: description.trim(),
      method,
      urlTemplate: urlTemplate.trim(),
      inputSchema: parsedSchema.value,
      timeoutMs: Math.round(parsedTimeout),
      enabled,
    };

    if (replaceHeaders) {
      const map: Record<string, string> = {};
      for (const h of headers) {
        const k = h.key.trim();
        if (k) map[k] = h.value;
      }
      payload.headers = Object.keys(map).length > 0 ? map : null;
    }

    await onSave(payload);
  }

  return (
    <Modal
      title={initial ? 'Edit HTTP tool' : 'Create HTTP tool'}
      description="Define a custom HTTP endpoint agents can call with {{param}} URL interpolation and encrypted headers."
      onClose={onClose}
      wide="xl"
    >
      <form className="space-y-4" onSubmit={(e) => void handleSubmit(e)}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="http-tool-name">Name</Label>
            <Input
              id="http-tool-name"
              required
              autoFocus
              maxLength={120}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!slugTouched) setSlug(slugify(e.target.value));
              }}
              placeholder="e.g. Lookup CRM Account"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="http-tool-slug">Slug</Label>
            <Input
              id="http-tool-slug"
              maxLength={64}
              value={slug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value);
              }}
              placeholder="lookup-crm-account"
              className="font-mono text-xs"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="http-tool-description">Description</Label>
          <Input
            id="http-tool-description"
            maxLength={1000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What this tool does and when agents should call it"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-[120px_1fr_130px]">
          <div className="space-y-1.5">
            <Label htmlFor="http-tool-method">Method</Label>
            <Select value={method} onValueChange={(v) => setMethod(v as HttpToolMethod)}>
              <SelectTrigger id="http-tool-method" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {HTTP_METHODS.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="http-tool-url">URL template</Label>
            <Input
              id="http-tool-url"
              required
              value={urlTemplate}
              onChange={(e) => setUrlTemplate(e.target.value)}
              placeholder="https://api.example.com/v1/accounts/{{accountId}}"
              className="font-mono text-xs"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="http-tool-timeout">Timeout (ms)</Label>
            <Input
              id="http-tool-timeout"
              type="number"
              min="500"
              max="120000"
              step="500"
              value={timeoutMs}
              onChange={(e) => setTimeoutMs(e.target.value)}
            />
          </div>
        </div>

        {detectedParams.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>Detected parameters:</span>
            {detectedParams.map((p) => (
              <Badge key={p} variant="secondary" className="font-mono text-[11px]">
                {`{{${p}}}`}
              </Badge>
            ))}
          </div>
        )}

        <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <Label className="flex items-center gap-1.5 text-sm font-medium">
                <KeyRound className="size-3.5" />
                Headers (encrypted at rest)
              </Label>
              {initial?.hasHeaders && !replaceHeaders && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Stored keys: {initial.headerKeys.join(', ') || 'encrypted'}
                </p>
              )}
            </div>
            {initial?.hasHeaders && !replaceHeaders ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setReplaceHeaders(true)}
              >
                Replace headers
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setHeaders((prev) => [...prev, { key: '', value: '' }])}
              >
                <Plus className="size-3.5" />
                Add header
              </Button>
            )}
          </div>

          {replaceHeaders && (
            <div className="space-y-2">
              {headers.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No headers set. Click &ldquo;Add header&rdquo; to include Authorization or API keys.
                </p>
              ) : (
                headers.map((header, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Input
                      value={header.key}
                      onChange={(e) =>
                        setHeaders((prev) =>
                          prev.map((h, i) => (i === idx ? { ...h, key: e.target.value } : h)),
                        )
                      }
                      placeholder="Header name (e.g. Authorization)"
                      className="font-mono text-xs"
                    />
                    <Input
                      type="password"
                      value={header.value}
                      onChange={(e) =>
                        setHeaders((prev) =>
                          prev.map((h, i) => (i === idx ? { ...h, value: e.target.value } : h)),
                        )
                      }
                      placeholder="Secret value"
                      className="font-mono text-xs"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => setHeaders((prev) => prev.filter((_, i) => i !== idx))}
                      aria-label="Remove header"
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="http-tool-schema">Input schema (JSON)</Label>
            {!parsedSchema.ok && (
              <span className="text-xs text-destructive">{parsedSchema.error}</span>
            )}
          </div>
          <Textarea
            id="http-tool-schema"
            value={schemaText}
            onChange={(e) => setSchemaText(e.target.value)}
            className="min-h-28 font-mono text-xs"
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2.5">
          <div>
            <Label htmlFor="http-tool-enabled" className="text-sm font-medium">
              Enabled
            </Label>
            <p className="text-xs text-muted-foreground">
              Allow agents in this scope to invoke this tool.
            </p>
          </div>
          <Switch id="http-tool-enabled" checked={enabled} onCheckedChange={setEnabled} />
        </div>

        <div className="flex justify-end gap-2 border-t border-border/50 pt-4">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={!isValid || saving}>
            {saving ? 'Saving…' : initial ? 'Save tool' : 'Create tool'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function TestHttpToolModal({
  workspaceId,
  tool,
  onClose,
}: {
  workspaceId: number;
  tool: HttpTool;
  onClose: () => void;
}) {
  const testMutation = useTestHttpToolMutation(workspaceId);
  const [params, setParams] = useState<Record<string, string>>(() =>
    Object.fromEntries(tool.templateParams.map((k) => [k, ''])),
  );
  const [bodyText, setBodyText] = useState(
    tool.method === 'GET' || tool.method === 'DELETE' ? '' : '{}',
  );
  const [result, setResult] = useState<TestHttpToolResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canSendBody = tool.method !== 'GET' && tool.method !== 'DELETE';

  async function runTest(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    let parsedBody: unknown = undefined;
    if (canSendBody && bodyText.trim()) {
      try {
        parsedBody = JSON.parse(bodyText);
      } catch {
        setErrorMsg('Request body must be valid JSON.');
        return;
      }
    }
    try {
      const res = await testMutation.mutateAsync({
        toolId: tool.id,
        input: { params, ...(parsedBody !== undefined ? { body: parsedBody } : {}) },
      });
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Test request failed.');
    }
  }

  return (
    <Modal
      title={`Test "${tool.name}"`}
      description={tool.urlTemplate}
      onClose={onClose}
      wide="xl"
    >
      <form className="space-y-4" onSubmit={(e) => void runTest(e)}>
        {tool.templateParams.length > 0 && (
          <div className="space-y-2">
            <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              URL parameters
            </Label>
            <div className="grid gap-3 sm:grid-cols-2">
              {tool.templateParams.map((key) => (
                <div key={key} className="space-y-1">
                  <Label htmlFor={`param-${key}`} className="font-mono text-xs">
                    {`{{${key}}}`}
                  </Label>
                  <Input
                    id={`param-${key}`}
                    required
                    value={params[key] ?? ''}
                    onChange={(e) => setParams((prev) => ({ ...prev, [key]: e.target.value }))}
                    placeholder={`Value for ${key}`}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {canSendBody && (
          <div className="space-y-1.5">
            <Label htmlFor="test-body">Request body (JSON)</Label>
            <Textarea
              id="test-body"
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              className="min-h-24 font-mono text-xs"
            />
          </div>
        )}

        {errorMsg && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {errorMsg}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button type="submit" disabled={testMutation.isPending}>
            <Play className="size-3.5" />
            {testMutation.isPending ? 'Running…' : 'Send test request'}
          </Button>
        </div>

        {result && (
          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge variant={result.ok ? 'default' : 'destructive'}>
                  {result.status != null ? `${result.status} ${result.statusText}` : 'Error'}
                </Badge>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {result.latencyMs} ms
                </span>
                {result.truncated && (
                  <Badge variant="outline">Truncated</Badge>
                )}
              </div>
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {result.url}
              </span>
            </div>
            {result.error ? (
              <p className="text-xs text-destructive">{result.error}</p>
            ) : (
              <pre className="max-h-72 overflow-auto rounded-md bg-background p-3 font-mono text-xs">
                {result.body || '(empty response body)'}
              </pre>
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}

export function HttpToolsPanel({
  workspaceId,
  teamId,
}: {
  workspaceId: number;
  teamId?: number;
}) {
  const { data: tools, isLoading, error } = useHttpToolsQuery(workspaceId, teamId);
  const createMutation = useCreateHttpToolMutation(workspaceId);
  const updateMutation = useUpdateHttpToolMutation(workspaceId);
  const deleteMutation = useDeleteHttpToolMutation(workspaceId);

  const [editing, setEditing] = useState<HttpTool | 'new' | null>(null);
  const [testing, setTesting] = useState<HttpTool | null>(null);
  const [deleting, setDeleting] = useState<HttpTool | null>(null);

  async function handleSave(input: HttpToolInput) {
    if (editing === 'new') {
      await createMutation.mutateAsync(input);
    } else if (editing) {
      await updateMutation.mutateAsync({ toolId: editing.id, patch: input });
    }
    setEditing(null);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Custom HTTP Tools</h3>
          <p className="text-xs text-muted-foreground">
            Connect agents to internal or external REST APIs with encrypted headers and live testing.
          </p>
        </div>
        <HttpToolCreateButton onCreate={() => setEditing('new')} />
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-xs text-destructive">
          Failed to load HTTP tools.
        </div>
      ) : !tools || tools.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40 px-6 py-12 text-center">
          <Globe className="mb-2.5 size-7 text-muted-foreground" />
          <p className="text-sm font-medium">No HTTP tools yet</p>
          <p className="mt-1 max-w-sm text-xs text-muted-foreground">
            Add an HTTP endpoint with optional {'{{param}}'} placeholders and JSON input schema.
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {tools.map((tool) => (
            <div
              key={tool.id}
              className={cn(
                'flex flex-wrap items-center justify-between gap-4 rounded-xl bg-card p-4 shadow-sm',
                !tool.enabled && 'opacity-60',
              )}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className={cn('font-mono text-[11px]', METHOD_STYLES[tool.method])}>
                    {tool.method}
                  </Badge>
                  <span className="text-sm font-semibold">{tool.name}</span>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                    {tool.slug}
                  </code>
                  {tool.hasHeaders && (
                    <Badge variant="secondary" className="gap-1 text-[11px]">
                      <KeyRound className="size-3" />
                      {tool.headerKeys.length > 0
                        ? tool.headerKeys.join(', ')
                        : 'Headers encrypted'}
                    </Badge>
                  )}
                </div>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {tool.urlTemplate}
                </p>
                {tool.description && (
                  <p className="text-xs text-muted-foreground">{tool.description}</p>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <Switch
                  checked={tool.enabled}
                  onCheckedChange={(checked) =>
                    void updateMutation.mutateAsync({
                      toolId: tool.id,
                      patch: { enabled: checked },
                    })
                  }
                  aria-label={`Toggle ${tool.name}`}
                />
                <Button variant="outline" size="sm" onClick={() => setTesting(tool)}>
                  <Play className="size-3.5" />
                  Test
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setEditing(tool)}
                  aria-label={`Edit ${tool.name}`}
                >
                  <Pencil className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setDeleting(tool)}
                  aria-label={`Delete ${tool.name}`}
                >
                  <Trash2 className="size-4 text-muted-foreground hover:text-destructive" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <HttpToolEditorModal
          teamId={teamId}
          initial={editing === 'new' ? undefined : editing}
          saving={createMutation.isPending || updateMutation.isPending}
          onSave={handleSave}
          onClose={() => setEditing(null)}
        />
      )}

      {testing && (
        <TestHttpToolModal
          workspaceId={workspaceId}
          tool={testing}
          onClose={() => setTesting(null)}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await deleteMutation.mutateAsync(deleting.id);
            setDeleting(null);
          }}
          onClose={() => setDeleting(null)}
        >
          <p className="text-sm text-muted-foreground">
            This permanently removes the HTTP tool and its encrypted headers.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

export default HttpToolsPanel;
