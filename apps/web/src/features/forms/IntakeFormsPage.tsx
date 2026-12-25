'use client';

import { useMemo, useState } from 'react';
import {
  ClipboardList,
  ExternalLink,
  Pencil,
  Plus,
  Send,
  Trash2,
} from 'lucide-react';
import SectionPageView from '@/components/common/page/SectionPageView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useCurrentWorkspace } from '@/hooks/useCurrentWorkspace';
import { useProjectsQuery } from '@/services/projects.service';
import {
  useCreateFormMutation,
  useDeleteFormMutation,
  useFormSubmissionsQuery,
  useIntakeFormsQuery,
  useSubmitFormMutation,
  useUpdateFormMutation,
  type IntakeFieldType,
  type IntakeForm,
  type IntakeFormField,
} from './forms.service';

const FIELD_TYPES: { value: IntakeFieldType; label: string }[] = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Long text' },
  { value: 'email', label: 'Email' },
  { value: 'number', label: 'Number' },
  { value: 'select', label: 'Select' },
  { value: 'multiselect', label: 'Multi-select' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'url', label: 'URL' },
  { value: 'date', label: 'Date' },
];

const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

interface FieldDraft {
  name: string;
  label: string;
  type: IntakeFieldType;
  required: boolean;
  options: string;
  mapTo: 'none' | 'title' | 'priority';
}

function defaultFields(): FieldDraft[] {
  return [
    { name: 'title', label: 'Title', type: 'text', required: true, options: '', mapTo: 'title' },
    { name: 'details', label: 'Details', type: 'textarea', required: true, options: '', mapTo: 'none' },
  ];
}

export default function IntakeFormsPage() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const formsQuery = useIntakeFormsQuery(workspaceId);
  const submissionsQuery = useFormSubmissionsQuery(workspaceId);
  const projectsQuery = useProjectsQuery(workspaceId != null);

  const createMutation = useCreateFormMutation(workspaceId);
  const updateMutation = useUpdateFormMutation(workspaceId);
  const deleteMutation = useDeleteFormMutation(workspaceId);
  const submitMutation = useSubmitFormMutation(workspaceId);

  const workspaceProjects = useMemo(
    () => (projectsQuery.data ?? []).filter((p) => p.workspaceSlug === workspace?.slug),
    [projectsQuery.data, workspace?.slug],
  );

  // Builder modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<IntakeForm | null>(null);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState<string>('');
  const [defaultPriority, setDefaultPriority] = useState<string>('none');
  const [defaultLabels, setDefaultLabels] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [fields, setFields] = useState<FieldDraft[]>(defaultFields());
  const [formError, setFormError] = useState<string | null>(null);

  // Preview/submit modal state
  const [submitTarget, setSubmitTarget] = useState<IntakeForm | null>(null);
  const [submitValues, setSubmitValues] = useState<Record<string, unknown>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccessKey, setSubmitSuccessKey] = useState<string | null>(null);

  const openCreate = () => {
    setEditing(null);
    setTitle('');
    setSlug('');
    setDescription('');
    setProjectId(workspaceProjects[0] ? String(workspaceProjects[0].id) : '');
    setDefaultPriority('none');
    setDefaultLabels('');
    setIsPublic(false);
    setEnabled(true);
    setFields(defaultFields());
    setFormError(null);
    setEditorOpen(true);
  };

  const openEdit = (form: IntakeForm) => {
    setEditing(form);
    setTitle(form.title);
    setSlug(form.slug);
    setDescription(form.description);
    setProjectId(String(form.projectId));
    setDefaultPriority(form.defaultPriority ?? 'none');
    setDefaultLabels(form.defaultLabels.join(', '));
    setIsPublic(form.isPublic);
    setEnabled(form.enabled);
    setFields(
      form.fields.map((f) => ({
        name: f.name,
        label: f.label,
        type: f.type,
        required: f.required === true,
        options: (f.options ?? []).join(', '),
        mapTo: f.mapTo === 'title' ? 'title' : f.mapTo === 'priority' ? 'priority' : 'none',
      })),
    );
    setFormError(null);
    setEditorOpen(true);
  };

  const handleSave = async () => {
    if (!title.trim()) {
      setFormError('Form title is required.');
      return;
    }
    if (!projectId) {
      setFormError('Select a target project.');
      return;
    }
    const cleanFields: IntakeFormField[] = fields
      .filter((f) => f.name.trim())
      .map((f) => ({
        name: f.name.trim(),
        label: f.label.trim() || f.name.trim(),
        type: f.type,
        required: f.required,
        options:
          f.type === 'select' || f.type === 'multiselect'
            ? f.options
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
        mapTo: f.mapTo === 'none' ? null : f.mapTo,
      }));
    const payload = {
      projectId: Number(projectId),
      title: title.trim(),
      slug: slug.trim() || undefined,
      description: description.trim(),
      fields: cleanFields,
      defaultPriority: defaultPriority === 'none' ? null : defaultPriority,
      defaultLabels: defaultLabels
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      isPublic,
      enabled,
    };
    setFormError(null);
    try {
      if (editing) {
        await updateMutation.mutateAsync({ formId: editing.id, patch: payload });
      } else {
        await createMutation.mutateAsync(payload);
      }
      setEditorOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save form');
    }
  };

  const openSubmit = (form: IntakeForm) => {
    setSubmitTarget(form);
    setSubmitValues({});
    setSubmitError(null);
    setSubmitSuccessKey(null);
  };

  const handleTestSubmit = async () => {
    if (!submitTarget) return;
    setSubmitError(null);
    try {
      const res = await submitMutation.mutateAsync({
        slug: submitTarget.slug,
        values: submitValues,
      });
      setSubmitSuccessKey(res.issue.key);
      setSubmitValues({});
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Submission failed');
    }
  };

  const forms = formsQuery.data ?? [];
  const submissions = submissionsQuery.data ?? [];

  return (
    <SectionPageView
      title="Intake Forms"
      description="Build structured request forms that validate input and create issues directly in your projects."
      wide
      actions={
        <Button onClick={openCreate} size="sm" disabled={workspaceProjects.length === 0}>
          <Plus className="me-1.5 size-4" />
          New form
        </Button>
      }
    >
      <Tabs defaultValue="forms" className="mt-6 space-y-4">
        <TabsList>
          <TabsTrigger value="forms">Forms ({forms.length})</TabsTrigger>
          <TabsTrigger value="submissions">Submissions ({submissions.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="forms" className="space-y-4">
          {formsQuery.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : forms.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <ClipboardList className="mb-3 size-8 text-muted-foreground" />
                <p className="text-sm font-medium">No intake forms yet</p>
                <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                  Create a bug report, feature request, or support form to route requests straight to a project backlog.
                </p>
                <Button
                  onClick={openCreate}
                  size="sm"
                  className="mt-4"
                  disabled={workspaceProjects.length === 0}
                >
                  <Plus className="me-1.5 size-4" />
                  Create form
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {forms.map((form) => (
                <Card key={form.id}>
                  <CardHeader className="flex flex-row items-start justify-between gap-3 pb-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <CardTitle className="text-base">{form.title}</CardTitle>
                        {form.projectKey && <Badge variant="secondary">{form.projectKey}</Badge>}
                        {form.isPublic && <Badge variant="outline">Public</Badge>}
                        {!form.enabled && <Badge variant="outline">Disabled</Badge>}
                      </div>
                      <CardDescription className="truncate font-mono text-xs">
                        /{form.slug}
                      </CardDescription>
                    </div>
                    <Switch
                      checked={form.enabled}
                      onCheckedChange={(checked) =>
                        updateMutation.mutate({ formId: form.id, patch: { enabled: checked } })
                      }
                      aria-label={`Toggle ${form.title}`}
                    />
                  </CardHeader>
                  <CardContent className="space-y-3 pt-0">
                    {form.description && (
                      <p className="line-clamp-2 text-xs text-muted-foreground">{form.description}</p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">
                        {form.fields.length} field{form.fields.length === 1 ? '' : 's'}
                        {form.defaultPriority ? ` · ${form.defaultPriority} priority` : ''}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!form.enabled}
                          onClick={() => openSubmit(form)}
                        >
                          <Send className="me-1.5 size-3.5" />
                          Submit
                        </Button>
                        <Button variant="ghost" size="icon" onClick={() => openEdit(form)} title="Edit">
                          <Pencil className="size-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => deleteMutation.mutate(form.id)}
                          title="Delete"
                          className="text-destructive hover:text-destructive"
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="submissions">
          {submissionsQuery.isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : submissions.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                No intake form submissions recorded yet.
              </CardContent>
            </Card>
          ) : (
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Issue</TableHead>
                    <TableHead>Title</TableHead>
                    <TableHead>Form</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Priority</TableHead>
                    <TableHead className="text-end">Submitted</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {submissions.map((sub) => (
                    <TableRow key={sub.issueId}>
                      <TableCell className="font-mono text-xs font-medium">{sub.key}</TableCell>
                      <TableCell className="max-w-xs truncate font-medium">{sub.title}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="font-mono text-[11px]">
                          {sub.formSlug ?? 'intake'}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary">{sub.columnName}</Badge>
                      </TableCell>
                      <TableCell className="text-xs capitalize text-muted-foreground">
                        {sub.priority ?? '—'}
                      </TableCell>
                      <TableCell className="text-end text-xs text-muted-foreground">
                        {new Date(sub.createdAt).toLocaleDateString()}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </TabsContent>
      </Tabs>

      {/* Builder Dialog */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit intake form' : 'New intake form'}</DialogTitle>
            <DialogDescription>
              Define the schema, target project, and defaults for submitted issues.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {formError && <p className="text-sm text-destructive">{formError}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="form-title">Title</Label>
                <Input
                  id="form-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Bug report"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="form-slug">Slug</Label>
                <Input
                  id="form-slug"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="bug-report"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="form-desc">Description</Label>
              <Input
                id="form-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Report reproducible bugs with steps and severity."
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label>Target project</Label>
                <Select value={projectId} onValueChange={setProjectId}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Choose project" />
                  </SelectTrigger>
                  <SelectContent>
                    {workspaceProjects.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>
                        {p.key} — {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Default priority</Label>
                <Select value={defaultPriority} onValueChange={setDefaultPriority}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {PRIORITIES.map((p) => (
                      <SelectItem key={p} value={p}>
                        {p}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="form-labels">Default labels</Label>
                <Input
                  id="form-labels"
                  value={defaultLabels}
                  onChange={(e) => setDefaultLabels(e.target.value)}
                  placeholder="intake, bug"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2">
                <Switch checked={enabled} onCheckedChange={setEnabled} id="form-enabled" />
                <Label htmlFor="form-enabled">Enabled</Label>
              </div>
              <div className="flex items-center gap-2">
                <Switch checked={isPublic} onCheckedChange={setIsPublic} id="form-public" />
                <Label htmlFor="form-public">Public portal form</Label>
              </div>
            </div>

            {/* Fields */}
            <div className="space-y-2 rounded-md border p-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Form fields
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setFields((prev) => [
                      ...prev,
                      {
                        name: `field_${prev.length + 1}`,
                        label: '',
                        type: 'text',
                        required: false,
                        options: '',
                        mapTo: 'none',
                      },
                    ])
                  }
                >
                  <Plus className="me-1 size-3.5" />
                  Add field
                </Button>
              </div>
              {fields.map((field, idx) => (
                <div key={idx} className="space-y-2 rounded border bg-muted/30 p-2.5">
                  <div className="grid grid-cols-[1fr_1fr_140px_110px_auto] items-center gap-2">
                    <Input
                      value={field.name}
                      onChange={(e) =>
                        setFields((prev) =>
                          prev.map((f, i) => (i === idx ? { ...f, name: e.target.value } : f)),
                        )
                      }
                      placeholder="field_name"
                      className="font-mono text-xs"
                    />
                    <Input
                      value={field.label}
                      onChange={(e) =>
                        setFields((prev) =>
                          prev.map((f, i) => (i === idx ? { ...f, label: e.target.value } : f)),
                        )
                      }
                      placeholder="Label"
                    />
                    <Select
                      value={field.type}
                      onValueChange={(v) =>
                        setFields((prev) =>
                          prev.map((f, i) =>
                            i === idx ? { ...f, type: v as IntakeFieldType } : f,
                          ),
                        )
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FIELD_TYPES.map((t) => (
                          <SelectItem key={t.value} value={t.value}>
                            {t.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={field.mapTo}
                      onValueChange={(v) =>
                        setFields((prev) =>
                          prev.map((f, i) =>
                            i === idx
                              ? { ...f, mapTo: v as 'none' | 'title' | 'priority' }
                              : f,
                          ),
                        )
                      }
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Body</SelectItem>
                        <SelectItem value="title">→ Title</SelectItem>
                        <SelectItem value="priority">→ Priority</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => setFields((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="flex items-center gap-1.5">
                      <Checkbox
                        checked={field.required}
                        onCheckedChange={(checked) =>
                          setFields((prev) =>
                            prev.map((f, i) =>
                              i === idx ? { ...f, required: checked === true } : f,
                            ),
                          )
                        }
                      />
                      Required
                    </label>
                    {(field.type === 'select' || field.type === 'multiselect') && (
                      <Input
                        value={field.options}
                        onChange={(e) =>
                          setFields((prev) =>
                            prev.map((f, i) =>
                              i === idx ? { ...f, options: e.target.value } : f,
                            ),
                          )
                        }
                        placeholder="Comma-separated options (e.g. low, medium, high)"
                        className="h-7 max-w-sm text-xs"
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditorOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={handleSave}
              disabled={createMutation.isPending || updateMutation.isPending}
            >
              {editing ? 'Save form' : 'Create form'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Submit Preview Dialog */}
      <Dialog open={submitTarget != null} onOpenChange={(o) => !o && setSubmitTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{submitTarget?.title}</DialogTitle>
            <DialogDescription>
              {submitTarget?.description || 'Submit a request to create a project issue.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {submitSuccessKey && (
              <div className="flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
                <ExternalLink className="size-4" />
                Created issue <span className="font-mono font-semibold">{submitSuccessKey}</span>
              </div>
            )}
            {submitError && <p className="text-sm text-destructive">{submitError}</p>}
            {submitTarget?.fields.map((field) => (
              <div key={field.name} className="space-y-1.5">
                <Label>
                  {field.label}
                  {field.required && <span className="ms-0.5 text-destructive">*</span>}
                </Label>
                {field.type === 'textarea' ? (
                  <Textarea
                    value={String(submitValues[field.name] ?? '')}
                    onChange={(e) =>
                      setSubmitValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    placeholder={field.placeholder}
                  />
                ) : field.type === 'select' && field.options?.length ? (
                  <Select
                    value={String(submitValues[field.name] ?? '')}
                    onValueChange={(v) =>
                      setSubmitValues((prev) => ({ ...prev, [field.name]: v }))
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select an option" />
                    </SelectTrigger>
                    <SelectContent>
                      {field.options.map((opt) => (
                        <SelectItem key={opt} value={opt}>
                          {opt}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : field.type === 'checkbox' ? (
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={submitValues[field.name] === true}
                      onCheckedChange={(checked) =>
                        setSubmitValues((prev) => ({ ...prev, [field.name]: checked === true }))
                      }
                    />
                    <span className="text-xs text-muted-foreground">
                      {field.description ?? 'Yes'}
                    </span>
                  </div>
                ) : (
                  <Input
                    type={
                      field.type === 'email'
                        ? 'email'
                        : field.type === 'number'
                          ? 'number'
                          : field.type === 'date'
                            ? 'date'
                            : field.type === 'url'
                              ? 'url'
                              : 'text'
                    }
                    value={String(submitValues[field.name] ?? '')}
                    onChange={(e) =>
                      setSubmitValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    placeholder={field.placeholder}
                  />
                )}
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSubmitTarget(null)}>
              Close
            </Button>
            <Button onClick={handleTestSubmit} disabled={submitMutation.isPending}>
              Submit request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SectionPageView>
  );
}
