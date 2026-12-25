import { db, project, team } from '@repo/db';
import { documentTemplates } from '@repo/db/dev-intel';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { HttpError, iso } from '#shared/lib';
import { seesWorkspace } from '#modules/workspaces/service';

export const TEMPLATE_CATEGORIES = [
  'engineering',
  'rfc',
  'postmortem',
  'runbook',
  'meeting',
  'general',
] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export interface DocumentTemplateDto {
  id: number;
  workspaceId: number;
  projectId: number | null;
  title: string;
  description: string;
  icon: string | null;
  category: TemplateCategory;
  content: string;
  createdBy: string | null;
  isBuiltIn: boolean;
  createdAt: string;
  updatedAt: string;
}

const VALID_CATEGORIES = new Set<string>(TEMPLATE_CATEGORIES);

/** Normalizes a template category to one of the supported values. */
export function normalizeTemplateCategory(raw?: string | null): TemplateCategory {
  if (!raw) return 'general';
  const normalized = raw.trim().toLowerCase();
  return VALID_CATEGORIES.has(normalized) ? (normalized as TemplateCategory) : 'general';
}

interface StarterTemplateSeed {
  id: number;
  title: string;
  description: string;
  icon: string;
  category: TemplateCategory;
  content: string;
}

export const STARTER_DOCUMENT_TEMPLATES: readonly StarterTemplateSeed[] = [
  {
    id: -1,
    title: 'Engineering Spec',
    description: 'Outline problem context, technical design, edge cases, and rollout plan.',
    icon: 'file-code-2',
    category: 'engineering',
    content: `# Engineering Spec: [Feature Name]

## Overview
Briefly describe the problem this change solves and why it matters now.

## Goals & Non-Goals
### Goals
- 

### Non-Goals
- 

## Proposed Design
Describe the architecture, data flow, and key interfaces.

### API / Schema Changes
- 

### Edge Cases & Failure Modes
- 

## Rollout & Verification Plan
- [ ] Unit and integration tests
- [ ] Feature flag / phased rollout
- [ ] Monitoring and rollback criteria
`,
  },
  {
    id: -2,
    title: 'Request for Comments (RFC)',
    description: 'Propose an architectural change and gather structured feedback from the team.',
    icon: 'git-pull-request',
    category: 'rfc',
    content: `# RFC: [Proposal Title]

- **Status:** Draft
- **Author:** @name
- **Reviewers:** @team

## Context
What situation or constraint prompted this proposal?

## Proposal
Explain the recommended approach clearly.

## Alternatives Considered
| Option | Pros | Cons |
| --- | --- | --- |
| Option A | | |
| Option B | | |

## Trade-offs & Open Questions
- [ ] Question 1
- [ ] Question 2
`,
  },
  {
    id: -3,
    title: 'Incident Postmortem',
    description: 'Blameless review capturing timeline, root cause, impact, and follow-up actions.',
    icon: 'shield-alert',
    category: 'postmortem',
    content: `# Postmortem: [Incident Title]

- **Date:** YYYY-MM-DD
- **Severity:** SEV-?
- **Duration:** XX minutes
- **Owner:** @name

## Summary
One-paragraph summary of what happened and who was affected.

## Timeline (UTC)
- **HH:MM** — Alert triggered
- **HH:MM** — Incident acknowledged
- **HH:MM** — Mitigation deployed
- **HH:MM** — Service recovered

## Root Cause
Explain the contributing technical and process factors.

## What Went Well
- 

## Action Items
- [ ] Prevent recurrence (Owner: @name)
- [ ] Improve detection / alerting (Owner: @name)
`,
  },
  {
    id: -4,
    title: 'Operational Runbook',
    description: 'Step-by-step triage and recovery guide for on-call engineers.',
    icon: 'book-open',
    category: 'runbook',
    content: `# Runbook: [Service / Alert Name]

## Symptoms
How does this issue present in alerts, logs, or user reports?

## Quick Checks
1. Check service health dashboard.
2. Inspect recent deploys and config changes.
3. Review error rates and latency spikes.

## Mitigation Steps
1. 
2. 

## Escalation
- **Primary On-Call:** #on-call
- **Service Owner:** @owner
`,
  },
  {
    id: -5,
    title: 'Meeting Notes',
    description: 'Capture agenda, decisions, and assigned action items in one place.',
    icon: 'users',
    category: 'meeting',
    content: `# Meeting Notes: [Topic]

- **Date:** YYYY-MM-DD
- **Attendees:** @name1, @name2

## Agenda
1. 
2. 

## Key Decisions
- 

## Action Items
- [ ] @owner — Follow-up task (due YYYY-MM-DD)
`,
  },
  {
    id: -6,
    title: 'General Brief',
    description: 'Clean starting point for project briefs, memos, and team updates.',
    icon: 'file-text',
    category: 'general',
    content: `# [Document Title]

## Summary
Write a concise overview of the topic.

## Details
- 

## Next Steps
- [ ] 
`,
  },
];

export function buildStarterTemplates(
  workspaceId: number,
  projectId: number | null = null,
): DocumentTemplateDto[] {
  const now = new Date(0).toISOString();
  return STARTER_DOCUMENT_TEMPLATES.map((seed) => ({
    id: seed.id,
    workspaceId,
    projectId,
    title: seed.title,
    description: seed.description,
    icon: seed.icon,
    category: seed.category,
    content: seed.content,
    createdBy: 'system',
    isBuiltIn: true,
    createdAt: now,
    updatedAt: now,
  }));
}

function mapTemplateRow(row: typeof documentTemplates.$inferSelect): DocumentTemplateDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    title: row.title,
    description: row.description,
    icon: row.icon,
    category: normalizeTemplateCategory(row.category),
    content: row.content,
    createdBy: row.createdBy,
    isBuiltIn: false,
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

export async function listDocumentTemplates(
  workspaceId: number,
  userId: string,
  projectId?: number | null,
): Promise<DocumentTemplateDto[]> {
  await assertWorkspaceMember(workspaceId, userId);

  const whereClause =
    projectId != null
      ? and(
          eq(documentTemplates.workspaceId, workspaceId),
          or(isNull(documentTemplates.projectId), eq(documentTemplates.projectId, projectId)),
        )
      : eq(documentTemplates.workspaceId, workspaceId);

  const rows = await db
    .select()
    .from(documentTemplates)
    .where(whereClause)
    .orderBy(desc(documentTemplates.updatedAt), desc(documentTemplates.id));

  if (rows.length === 0) {
    return buildStarterTemplates(workspaceId, projectId ?? null);
  }

  return rows.map(mapTemplateRow);
}

export async function createDocumentTemplate(
  workspaceId: number,
  userId: string,
  input: {
    projectId?: number | null;
    title: string;
    description?: string;
    icon?: string | null;
    category?: string;
    content?: string;
  },
): Promise<DocumentTemplateDto> {
  await assertWorkspaceMember(workspaceId, userId);
  if (input.projectId != null) {
    await assertProjectInWorkspace(workspaceId, input.projectId);
  }

  const title = input.title.trim();
  if (!title) throw new HttpError(400, 'Template title is required');

  const [row] = await db
    .insert(documentTemplates)
    .values({
      workspaceId,
      projectId: input.projectId ?? null,
      title,
      description: input.description ?? '',
      icon: input.icon ?? null,
      category: normalizeTemplateCategory(input.category),
      content: input.content ?? '',
      createdBy: userId,
    })
    .returning();

  return mapTemplateRow(row);
}

export async function updateDocumentTemplate(
  workspaceId: number,
  templateId: number,
  userId: string,
  patch: {
    projectId?: number | null;
    title?: string;
    description?: string;
    icon?: string | null;
    category?: string;
    content?: string;
  },
): Promise<DocumentTemplateDto> {
  await assertWorkspaceMember(workspaceId, userId);
  if (templateId <= 0) {
    throw new HttpError(400, 'Built-in starter templates cannot be modified directly');
  }

  const [existing] = await db
    .select()
    .from(documentTemplates)
    .where(
      and(eq(documentTemplates.id, templateId), eq(documentTemplates.workspaceId, workspaceId)),
    );
  if (!existing) throw new HttpError(404, 'Document template not found');

  if (patch.projectId != null) {
    await assertProjectInWorkspace(workspaceId, patch.projectId);
  }

  const set: Partial<typeof documentTemplates.$inferInsert> = { updatedAt: new Date() };
  if (patch.projectId !== undefined) set.projectId = patch.projectId;
  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (!title) throw new HttpError(400, 'Template title is required');
    set.title = title;
  }
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.icon !== undefined) set.icon = patch.icon;
  if (patch.category !== undefined) set.category = normalizeTemplateCategory(patch.category);
  if (patch.content !== undefined) set.content = patch.content;

  const [row] = await db
    .update(documentTemplates)
    .set(set)
    .where(
      and(eq(documentTemplates.id, templateId), eq(documentTemplates.workspaceId, workspaceId)),
    )
    .returning();

  return mapTemplateRow(row);
}

export async function deleteDocumentTemplate(
  workspaceId: number,
  templateId: number,
  userId: string,
): Promise<void> {
  await assertWorkspaceMember(workspaceId, userId);
  if (templateId <= 0) {
    throw new HttpError(400, 'Built-in starter templates cannot be deleted');
  }

  const [deleted] = await db
    .delete(documentTemplates)
    .where(
      and(eq(documentTemplates.id, templateId), eq(documentTemplates.workspaceId, workspaceId)),
    )
    .returning({ id: documentTemplates.id });

  if (!deleted) throw new HttpError(404, 'Document template not found');
}
