import { db, issue, project, projectColumn, team } from '@repo/db';
import { intakeForms } from '@repo/db/dev-intel';
import { and, asc, desc, eq, ilike, inArray, isNull } from 'drizzle-orm';
import { HttpError, iso } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';
import { readableProjectIds } from '#shared/access';
import { getProjectById } from '#modules/projects/service';
import { createIssue } from '#modules/issues/service';
import { createLabel, listLabels } from '#modules/labels/service';

export const INTAKE_FIELD_TYPES = [
  'text',
  'textarea',
  'email',
  'number',
  'select',
  'multiselect',
  'checkbox',
  'url',
  'date',
] as const;

export type IntakeFieldType = (typeof INTAKE_FIELD_TYPES)[number];

export interface IntakeFormField {
  name: string;
  label: string;
  type: IntakeFieldType;
  required?: boolean;
  placeholder?: string;
  description?: string;
  options?: string[];
  mapTo?: 'title' | 'description' | 'priority' | null;
}

export interface IntakeFormDto {
  id: number;
  workspaceId: number;
  projectId: number;
  projectKey: string | null;
  projectName: string | null;
  slug: string;
  title: string;
  description: string;
  fields: IntakeFormField[];
  defaultColumnId: number | null;
  defaultPriority: string | null;
  defaultLabels: string[];
  isPublic: boolean;
  enabled: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubmissionValidationResult {
  valid: boolean;
  errors: Record<string, string>;
  cleaned: Record<string, unknown>;
}

const VALID_FIELD_TYPES = new Set<string>(INTAKE_FIELD_TYPES);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INTAKE_MARKER_PREFIX = '<!-- intake-form:';

/** Normalizes a form slug to lowercase kebab-case. */
export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Normalizes raw jsonb field definitions into typed IntakeFormField objects. */
export function normalizeFields(raw: Array<Record<string, unknown>>): IntakeFormField[] {
  const out: IntakeFormField[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const rawName = typeof item.name === 'string' ? item.name.trim() : '';
    const rawLabel = typeof item.label === 'string' ? item.label.trim() : rawName;
    if (!rawName) continue;
    const key = rawName.replace(/[^a-zA-Z0-9_.-]/g, '_');
    if (seen.has(key)) continue;
    seen.add(key);

    const typeCandidate = typeof item.type === 'string' ? item.type : 'text';
    const type: IntakeFieldType = VALID_FIELD_TYPES.has(typeCandidate)
      ? (typeCandidate as IntakeFieldType)
      : 'text';
    const options = Array.isArray(item.options)
      ? item.options.map((o) => String(o).trim()).filter(Boolean)
      : undefined;

    out.push({
      name: key,
      label: rawLabel || key,
      type,
      required: item.required === true,
      placeholder: typeof item.placeholder === 'string' ? item.placeholder : undefined,
      description: typeof item.description === 'string' ? item.description : undefined,
      options: options && options.length > 0 ? options : undefined,
      mapTo:
        item.mapTo === 'title' || item.mapTo === 'description' || item.mapTo === 'priority'
          ? item.mapTo
          : null,
    });
  }
  return out;
}

/** Pure validator checking submitted values against an intake form's field schema. */
export function validateSubmission(
  rawFields: Array<Record<string, unknown>> | IntakeFormField[],
  values: Record<string, unknown>,
): SubmissionValidationResult {
  const fields = normalizeFields(rawFields as Array<Record<string, unknown>>);
  const errors: Record<string, string> = {};
  const cleaned: Record<string, unknown> = {};

  for (const field of fields) {
    const raw = values[field.name];
    const isMissing =
      raw === undefined ||
      raw === null ||
      (typeof raw === 'string' && raw.trim() === '') ||
      (Array.isArray(raw) && raw.length === 0);

    if (field.type === 'checkbox') {
      const checked = raw === true || raw === 'true' || raw === 'on' || raw === 1;
      if (field.required && !checked) {
        errors[field.name] = `${field.label} must be checked`;
      } else {
        cleaned[field.name] = checked;
      }
      continue;
    }

    if (isMissing) {
      if (field.required) {
        errors[field.name] = `${field.label} is required`;
      }
      continue;
    }

    switch (field.type) {
      case 'text':
      case 'textarea':
        cleaned[field.name] = String(raw).trim();
        break;
      case 'email': {
        const str = String(raw).trim();
        if (!EMAIL_RE.test(str)) {
          errors[field.name] = `${field.label} must be a valid email address`;
        } else {
          cleaned[field.name] = str;
        }
        break;
      }
      case 'url': {
        const str = String(raw).trim();
        try {
          const parsed = new URL(str);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            errors[field.name] = `${field.label} must start with http:// or https://`;
          } else {
            cleaned[field.name] = parsed.toString();
          }
        } catch {
          errors[field.name] = `${field.label} must be a valid URL`;
        }
        break;
      }
      case 'date': {
        const str = String(raw).trim();
        if (!DATE_RE.test(str) || Number.isNaN(new Date(`${str}T00:00:00Z`).getTime())) {
          errors[field.name] = `${field.label} must be a valid date (YYYY-MM-DD)`;
        } else {
          cleaned[field.name] = str;
        }
        break;
      }
      case 'number': {
        const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
        if (!Number.isFinite(n)) {
          errors[field.name] = `${field.label} must be a valid number`;
        } else {
          cleaned[field.name] = n;
        }
        break;
      }
      case 'select': {
        const str = String(raw).trim();
        if (field.options && field.options.length > 0 && !field.options.includes(str)) {
          errors[field.name] = `${field.label} must be one of: ${field.options.join(', ')}`;
        } else {
          cleaned[field.name] = str;
        }
        break;
      }
      case 'multiselect': {
        const arr = Array.isArray(raw)
          ? raw.map((v) => String(v).trim()).filter(Boolean)
          : String(raw)
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean);
        if (field.options && field.options.length > 0) {
          const invalid = arr.filter((v) => !field.options!.includes(v));
          if (invalid.length > 0) {
            errors[field.name] = `${field.label} contains invalid option(s): ${invalid.join(', ')}`;
            break;
          }
        }
        if (field.required && arr.length === 0) {
          errors[field.name] = `${field.label} requires at least one selection`;
        } else {
          cleaned[field.name] = arr;
        }
        break;
      }
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    cleaned,
  };
}

/** Derives a concise issue title from cleaned form submission values. */
export function extractSubmissionTitle(
  form: { title: string; fields: IntakeFormField[] },
  cleaned: Record<string, unknown>,
): string {
  const explicit = form.fields.find((f) => f.mapTo === 'title');
  if (explicit && cleaned[explicit.name] != null) {
    const val = String(cleaned[explicit.name]).trim();
    if (val) return val.slice(0, 200);
  }

  const byName = form.fields.find((f) =>
    ['title', 'summary', 'subject'].includes(f.name.toLowerCase()),
  );
  if (byName && cleaned[byName.name] != null) {
    const val = String(cleaned[byName.name]).trim();
    if (val) return val.slice(0, 200);
  }

  const firstText = form.fields.find(
    (f) => f.type === 'text' && cleaned[f.name] != null && String(cleaned[f.name]).trim() !== '',
  );
  if (firstText) return String(cleaned[firstText.name]).trim().slice(0, 200);

  return `${form.title} submission`.slice(0, 200);
}

/** Formats validated form values as a clean markdown issue description. */
export function formatSubmissionMarkdown(
  form: { title: string; slug: string; fields: IntakeFormField[] },
  cleaned: Record<string, unknown>,
  submittedBy?: { id?: string | null; email?: string | null; name?: string | null } | null,
): string {
  const lines: string[] = [`Submitted via **${form.title}** (\`${form.slug}\`)`];
  if (submittedBy?.name || submittedBy?.email) {
    const who = submittedBy.name
      ? submittedBy.email
        ? `${submittedBy.name} (${submittedBy.email})`
        : submittedBy.name
      : submittedBy.email!;
    lines.push(`**Submitted by:** ${who}`);
  }
  lines.push('');

  for (const field of form.fields) {
    if (!(field.name in cleaned)) continue;
    const value = cleaned[field.name];
    if (field.type === 'textarea') {
      lines.push(`### ${field.label}`, '', String(value), '');
    } else if (Array.isArray(value)) {
      lines.push(`- **${field.label}:** ${value.join(', ')}`);
    } else if (typeof value === 'boolean') {
      lines.push(`- **${field.label}:** ${value ? 'Yes' : 'No'}`);
    } else {
      lines.push(`- **${field.label}:** ${String(value)}`);
    }
  }

  lines.push('', `${INTAKE_MARKER_PREFIX}${form.slug} -->`);
  return lines.join('\n').trim();
}

function mapForm(
  row: typeof intakeForms.$inferSelect,
  proj?: { key: string; name: string } | null,
): IntakeFormDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    projectKey: proj?.key ?? null,
    projectName: proj?.name ?? null,
    slug: row.slug,
    title: row.title,
    description: row.description,
    fields: normalizeFields(Array.isArray(row.fields) ? row.fields : []),
    defaultColumnId: row.defaultColumnId,
    defaultPriority: row.defaultPriority,
    defaultLabels: Array.isArray(row.defaultLabels) ? row.defaultLabels : [],
    isPublic: row.isPublic,
    enabled: row.enabled,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function assertWorkspaceMember(workspaceId: number, userId: string): Promise<void> {
  if (!(await seesWorkspace(workspaceId, userId))) {
    throw new HttpError(403, 'You do not have access to this workspace');
  }
}

async function assertProjectInWorkspace(workspaceId: number, projectId: number): Promise<void> {
  const [row] = await db
    .select({ id: project.id })
    .from(project)
    .innerJoin(team, eq(team.id, project.teamId))
    .where(and(eq(project.id, projectId), eq(team.workspaceId, workspaceId)));
  if (!row) {
    throw new HttpError(400, 'Project does not belong to this workspace');
  }
}

async function assertColumnInProject(projectId: number, columnId: number): Promise<void> {
  const [col] = await db
    .select({ id: projectColumn.id })
    .from(projectColumn)
    .where(and(eq(projectColumn.id, columnId), eq(projectColumn.projectId, projectId)));
  if (!col) {
    throw new HttpError(400, 'Default column does not belong to the target project');
  }
}

async function ensureLabelIds(projectId: number, names: string[]): Promise<number[]> {
  if (names.length === 0) return [];
  const existing = await listLabels(projectId);
  const ids: number[] = [];
  for (const rawName of names) {
    const name = rawName.trim();
    if (!name) continue;
    const found = existing.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (found) {
      ids.push(found.id);
    } else {
      const created = await createLabel({ projectId, name });
      existing.push(created);
      ids.push(created.id);
    }
  }
  return ids;
}

export async function listForms(workspaceId: number, userId: string): Promise<IntakeFormDto[]> {
  await assertWorkspaceMember(workspaceId, userId);
  const rows = await db
    .select({
      form: intakeForms,
      projectKey: project.key,
      projectName: project.name,
    })
    .from(intakeForms)
    .leftJoin(project, eq(project.id, intakeForms.projectId))
    .where(eq(intakeForms.workspaceId, workspaceId))
    .orderBy(desc(intakeForms.updatedAt), desc(intakeForms.id));
  return rows.map((r) =>
    mapForm(
      r.form,
      r.projectKey && r.projectName ? { key: r.projectKey, name: r.projectName } : null,
    ),
  );
}

export async function createForm(
  workspaceId: number,
  userId: string,
  input: {
    projectId: number;
    slug?: string;
    title: string;
    description?: string;
    fields?: Array<Record<string, unknown>>;
    defaultColumnId?: number | null;
    defaultPriority?: string | null;
    defaultLabels?: string[];
    isPublic?: boolean;
    enabled?: boolean;
  },
): Promise<IntakeFormDto> {
  await assertWorkspaceMember(workspaceId, userId);
  await assertProjectInWorkspace(workspaceId, input.projectId);
  if (input.defaultColumnId != null) {
    await assertColumnInProject(input.projectId, input.defaultColumnId);
  }

  const slug = normalizeSlug(input.slug?.trim() ? input.slug : input.title);
  if (!slug) throw new HttpError(400, 'A valid form slug is required');

  const fields = normalizeFields(input.fields ?? []);
  const [row] = await db
    .insert(intakeForms)
    .values({
      workspaceId,
      projectId: input.projectId,
      slug,
      title: input.title.trim(),
      description: input.description ?? '',
      fields: fields as unknown as Array<Record<string, unknown>>,
      defaultColumnId: input.defaultColumnId ?? null,
      defaultPriority: input.defaultPriority ?? null,
      defaultLabels: input.defaultLabels ?? [],
      isPublic: input.isPublic ?? false,
      enabled: input.enabled ?? true,
      createdBy: userId,
    })
    .returning();

  const [proj] = await db
    .select({ key: project.key, name: project.name })
    .from(project)
    .where(eq(project.id, row.projectId));

  return mapForm(row, proj ?? null);
}

export async function updateForm(
  workspaceId: number,
  formId: number,
  userId: string,
  patch: {
    projectId?: number;
    slug?: string;
    title?: string;
    description?: string;
    fields?: Array<Record<string, unknown>>;
    defaultColumnId?: number | null;
    defaultPriority?: string | null;
    defaultLabels?: string[];
    isPublic?: boolean;
    enabled?: boolean;
  },
): Promise<IntakeFormDto> {
  await assertWorkspaceMember(workspaceId, userId);
  const [existing] = await db
    .select()
    .from(intakeForms)
    .where(and(eq(intakeForms.id, formId), eq(intakeForms.workspaceId, workspaceId)));
  if (!existing) throw new HttpError(404, 'Intake form not found');

  const nextProjectId = patch.projectId ?? existing.projectId;
  if (patch.projectId !== undefined) {
    await assertProjectInWorkspace(workspaceId, patch.projectId);
  }
  if (patch.defaultColumnId != null) {
    await assertColumnInProject(nextProjectId, patch.defaultColumnId);
  }

  const set: Partial<typeof intakeForms.$inferInsert> = { updatedAt: new Date() };
  if (patch.projectId !== undefined) set.projectId = patch.projectId;
  if (patch.slug !== undefined) {
    const slug = normalizeSlug(patch.slug);
    if (!slug) throw new HttpError(400, 'A valid form slug is required');
    set.slug = slug;
  }
  if (patch.title !== undefined) set.title = patch.title.trim();
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.fields !== undefined) {
    set.fields = normalizeFields(patch.fields) as unknown as Array<Record<string, unknown>>;
  }
  if (patch.defaultColumnId !== undefined) set.defaultColumnId = patch.defaultColumnId;
  if (patch.defaultPriority !== undefined) set.defaultPriority = patch.defaultPriority;
  if (patch.defaultLabels !== undefined) set.defaultLabels = patch.defaultLabels;
  if (patch.isPublic !== undefined) set.isPublic = patch.isPublic;
  if (patch.enabled !== undefined) set.enabled = patch.enabled;

  const [row] = await db
    .update(intakeForms)
    .set(set)
    .where(and(eq(intakeForms.id, formId), eq(intakeForms.workspaceId, workspaceId)))
    .returning();

  const [proj] = await db
    .select({ key: project.key, name: project.name })
    .from(project)
    .where(eq(project.id, row.projectId));

  return mapForm(row, proj ?? null);
}

export async function deleteForm(
  workspaceId: number,
  formId: number,
  userId: string,
): Promise<void> {
  await assertWorkspaceMember(workspaceId, userId);
  const [deleted] = await db
    .delete(intakeForms)
    .where(and(eq(intakeForms.id, formId), eq(intakeForms.workspaceId, workspaceId)))
    .returning({ id: intakeForms.id });
  if (!deleted) throw new HttpError(404, 'Intake form not found');
}

export async function submitForm(
  workspaceId: number,
  slug: string,
  values: Record<string, unknown>,
  user: { id: string; email?: string | null; name?: string | null } | null,
) {
  const [formRow] = await db
    .select()
    .from(intakeForms)
    .where(and(eq(intakeForms.workspaceId, workspaceId), eq(intakeForms.slug, slug)));

  if (!formRow || !formRow.enabled) {
    throw new HttpError(404, 'Intake form not found or disabled');
  }

  if (!formRow.isPublic) {
    if (!user) throw new HttpError(401, 'Authentication required');
    await assertWorkspaceMember(workspaceId, user.id);
  } else if (user && !(await seesWorkspace(workspaceId, user.id))) {
    // Allow authenticated non-members only for public forms.
  }

  const formFields = normalizeFields(Array.isArray(formRow.fields) ? formRow.fields : []);
  const validation = validateSubmission(formFields, values);
  if (!validation.valid) {
    throw new HttpError(400, 'Form validation failed', 'validation_error', undefined, {
      fields: validation.errors,
    });
  }

  const targetProject = await getProjectById(formRow.projectId);
  if (!targetProject) throw new HttpError(404, 'Target project not found');

  let columnId = formRow.defaultColumnId;
  if (columnId != null) {
    const [validCol] = await db
      .select({ id: projectColumn.id })
      .from(projectColumn)
      .where(and(eq(projectColumn.id, columnId), eq(projectColumn.projectId, targetProject.id)));
    if (!validCol) columnId = null;
  }

  if (columnId == null) {
    const cols = await db
      .select({ id: projectColumn.id, stateType: projectColumn.stateType })
      .from(projectColumn)
      .where(eq(projectColumn.projectId, targetProject.id))
      .orderBy(asc(projectColumn.position));
    const preferred =
      cols.find((c) => c.stateType === 'backlog') ??
      cols.find((c) => c.stateType === 'unstarted') ??
      cols[0];
    if (!preferred) {
      throw new HttpError(400, 'Target project has no columns configured');
    }
    columnId = preferred.id;
  }

  const priorityField = formFields.find((f) => f.mapTo === 'priority');
  const priorityValue =
    priorityField && typeof validation.cleaned[priorityField.name] === 'string'
      ? String(validation.cleaned[priorityField.name])
      : formRow.defaultPriority;

  const title = extractSubmissionTitle(
    { title: formRow.title, fields: formFields },
    validation.cleaned,
  );
  const description = formatSubmissionMarkdown(
    { title: formRow.title, slug: formRow.slug, fields: formFields },
    validation.cleaned,
    user,
  );
  const labelIds = await ensureLabelIds(
    targetProject.id,
    Array.isArray(formRow.defaultLabels) ? formRow.defaultLabels : [],
  );

  const created = await createIssue(
    targetProject,
    {
      title,
      description,
      columnId,
      priority: priorityValue ?? null,
      labelIds,
    },
    user ? user.id : { system: `intake:${formRow.slug}` },
    { skipWipLimit: true },
  );

  return {
    formId: formRow.id,
    formSlug: formRow.slug,
    issue: {
      id: created.id,
      sequenceNumber: created.sequenceNumber,
      key: `${targetProject.key}-${created.sequenceNumber}`,
      projectId: targetProject.id,
      projectKey: targetProject.key,
      columnId: created.columnId,
      title: created.title,
      priority: created.priority,
      createdAt: created.createdAt,
    },
  };
}

export async function listFormSubmissions(workspaceId: number, userId: string, limit = 50) {
  await assertWorkspaceMember(workspaceId, userId);
  const readable = await readableProjectIds(userId, [['work_items', 'read']]);
  if (readable.length === 0) return [];

  const rows = await db
    .select({
      id: issue.id,
      sequenceNumber: issue.sequenceNumber,
      projectId: issue.projectId,
      projectKey: project.key,
      projectName: project.name,
      title: issue.title,
      description: issue.description,
      priority: issue.priority,
      columnName: projectColumn.name,
      stateType: projectColumn.stateType,
      createdByUserId: issue.createdByUserId,
      createdAt: issue.createdAt,
    })
    .from(issue)
    .innerJoin(project, eq(project.id, issue.projectId))
    .innerJoin(team, eq(team.id, project.teamId))
    .innerJoin(projectColumn, eq(projectColumn.id, issue.columnId))
    .where(
      and(
        eq(team.workspaceId, workspaceId),
        inArray(issue.projectId, readable),
        isNull(issue.archivedAt),
        ilike(issue.description, `%${INTAKE_MARKER_PREFIX}%`),
      ),
    )
    .orderBy(desc(issue.createdAt))
    .limit(Math.max(1, Math.min(200, limit)));

  const markerRe = /<!-- intake-form:([a-z0-9-]+) -->/;
  return rows.map((row) => ({
    issueId: row.id,
    key: `${row.projectKey}-${row.sequenceNumber}`,
    projectId: row.projectId,
    projectKey: row.projectKey,
    projectName: row.projectName,
    title: row.title,
    priority: row.priority,
    columnName: row.columnName,
    stateType: row.stateType,
    formSlug: markerRe.exec(row.description)?.[1] ?? null,
    createdByUserId: row.createdByUserId,
    isMine: row.createdByUserId === userId,
    createdAt: iso(row.createdAt),
  }));
}
