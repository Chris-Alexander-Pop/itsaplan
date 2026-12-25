'use client';

import { useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, ClipboardList, Globe, Send } from 'lucide-react';
import SectionPageView from '@/components/common/page/SectionPageView';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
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
import {
  useFormSubmissionsQuery,
  useIntakeFormsQuery,
  useSubmitFormMutation,
  type IntakeForm,
} from './forms.service';

export default function PortalPage() {
  const workspace = useCurrentWorkspace();
  const workspaceId = workspace?.id;
  const formsQuery = useIntakeFormsQuery(workspaceId);
  const submissionsQuery = useFormSubmissionsQuery(workspaceId);
  const submitMutation = useSubmitFormMutation(workspaceId);

  const [selectedForm, setSelectedForm] = useState<IntakeForm | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [error, setError] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);

  const enabledForms = useMemo(
    () => (formsQuery.data ?? []).filter((f) => f.enabled),
    [formsQuery.data],
  );
  const submissions = useMemo(() => {
    const all = submissionsQuery.data ?? [];
    return onlyMine ? all.filter((s) => s.isMine) : all;
  }, [submissionsQuery.data, onlyMine]);

  const selectForm = (form: IntakeForm) => {
    setSelectedForm(form);
    setValues({});
    setError(null);
    setCreatedKey(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedForm) return;
    setError(null);
    try {
      const res = await submitMutation.mutateAsync({
        slug: selectedForm.slug,
        values,
      });
      setCreatedKey(res.issue.key);
      setValues({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit request');
    }
  };

  return (
    <SectionPageView
      title="Request Portal"
      description="Submit structured requests across your workspace and track incoming submissions."
      wide
    >
      <Tabs defaultValue="submit" className="mt-6 space-y-4">
        <TabsList>
          <TabsTrigger value="submit">Submit a request ({enabledForms.length})</TabsTrigger>
          <TabsTrigger value="requests">
            Requests ({(submissionsQuery.data ?? []).length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="submit">
          {formsQuery.isLoading ? (
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : selectedForm ? (
            <Card className="mx-auto max-w-2xl">
              <CardHeader>
                <div className="mb-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedForm(null)}
                    className="-ms-2"
                  >
                    <ArrowLeft className="me-1.5 size-4" />
                    All forms
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>{selectedForm.title}</CardTitle>
                  {selectedForm.projectKey && (
                    <Badge variant="secondary">{selectedForm.projectKey}</Badge>
                  )}
                  {selectedForm.isPublic && <Badge variant="outline">Public</Badge>}
                </div>
                {selectedForm.description && (
                  <CardDescription>{selectedForm.description}</CardDescription>
                )}
              </CardHeader>
              <CardContent>
                {createdKey && (
                  <div className="mb-4 flex items-center gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="size-4 shrink-0" />
                    <span>
                      Request submitted! Created issue{' '}
                      <span className="font-mono font-semibold">{createdKey}</span>.
                    </span>
                  </div>
                )}
                {error && <p className="mb-4 text-sm text-destructive">{error}</p>}
                <form onSubmit={handleSubmit} className="space-y-4">
                  {selectedForm.fields.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      This form has no fields configured.
                    </p>
                  ) : (
                    selectedForm.fields.map((field) => (
                      <div key={field.name} className="space-y-1.5">
                        <Label htmlFor={`portal-${field.name}`}>
                          {field.label}
                          {field.required && <span className="ms-0.5 text-destructive">*</span>}
                        </Label>
                        {field.type === 'textarea' ? (
                          <Textarea
                            id={`portal-${field.name}`}
                            required={field.required}
                            placeholder={field.placeholder}
                            value={String(values[field.name] ?? '')}
                            onChange={(e) =>
                              setValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                            }
                          />
                        ) : field.type === 'select' && field.options?.length ? (
                          <Select
                            value={String(values[field.name] ?? '')}
                            onValueChange={(v) =>
                              setValues((prev) => ({ ...prev, [field.name]: v }))
                            }
                          >
                            <SelectTrigger id={`portal-${field.name}`} className="w-full">
                              <SelectValue placeholder="Choose an option" />
                            </SelectTrigger>
                            <SelectContent>
                              {field.options.map((opt) => (
                                <SelectItem key={opt} value={opt}>
                                  {opt}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : field.type === 'multiselect' && field.options?.length ? (
                          <div className="flex flex-wrap gap-3 pt-1">
                            {field.options.map((opt) => {
                              const current = Array.isArray(values[field.name])
                                ? (values[field.name] as string[])
                                : [];
                              const checked = current.includes(opt);
                              return (
                                <label key={opt} className="flex items-center gap-1.5 text-sm">
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={(next) => {
                                      const updated =
                                        next === true
                                          ? [...current, opt]
                                          : current.filter((item) => item !== opt);
                                      setValues((prev) => ({ ...prev, [field.name]: updated }));
                                    }}
                                  />
                                  {opt}
                                </label>
                              );
                            })}
                          </div>
                        ) : field.type === 'checkbox' ? (
                          <div className="flex items-center gap-2 pt-1">
                            <Checkbox
                              id={`portal-${field.name}`}
                              checked={values[field.name] === true}
                              onCheckedChange={(checked) =>
                                setValues((prev) => ({
                                  ...prev,
                                  [field.name]: checked === true,
                                }))
                              }
                            />
                            <span className="text-xs text-muted-foreground">
                              {field.description ?? 'Confirm'}
                            </span>
                          </div>
                        ) : (
                          <Input
                            id={`portal-${field.name}`}
                            required={field.required}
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
                            placeholder={field.placeholder}
                            value={String(values[field.name] ?? '')}
                            onChange={(e) =>
                              setValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                            }
                          />
                        )}
                      </div>
                    ))
                  )}
                  <div className="flex justify-end gap-2 pt-2">
                    <Button type="button" variant="outline" onClick={() => setSelectedForm(null)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={submitMutation.isPending}>
                      <Send className="me-1.5 size-4" />
                      Submit request
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          ) : enabledForms.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <Globe className="mb-3 size-8 text-muted-foreground" />
                <p className="text-sm font-medium">No active request forms</p>
                <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                  Enable an intake form in project settings to start accepting requests through the portal.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {enabledForms.map((form) => (
                <Card
                  key={form.id}
                  className="cursor-pointer transition-colors hover:border-primary/50"
                  onClick={() => selectForm(form)}
                >
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <CardTitle className="text-base">{form.title}</CardTitle>
                      {form.projectKey && <Badge variant="secondary">{form.projectKey}</Badge>}
                    </div>
                    <CardDescription className="line-clamp-2">
                      {form.description || 'Submit a structured request to this project.'}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex items-center justify-between pt-0 text-xs text-muted-foreground">
                    <span>
                      {form.fields.length} field{form.fields.length === 1 ? '' : 's'}
                    </span>
                    <span className="font-medium text-primary">Open form →</span>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="requests" className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              Showing {submissions.length} request{submissions.length === 1 ? '' : 's'}
            </p>
            <Button
              variant={onlyMine ? 'default' : 'outline'}
              size="sm"
              onClick={() => setOnlyMine((v) => !v)}
            >
              {onlyMine ? 'Showing my requests' : 'Filter: my requests'}
            </Button>
          </div>
          {submissionsQuery.isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : submissions.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <ClipboardList className="mb-3 size-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">No submitted requests found.</p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Key</TableHead>
                    <TableHead>Title</TableHead>
                    <TableHead>Project</TableHead>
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
                      <TableCell className="text-xs text-muted-foreground">
                        {sub.projectName}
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
    </SectionPageView>
  );
}
