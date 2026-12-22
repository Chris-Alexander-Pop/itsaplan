import { db } from '@repo/db';
import { sql } from 'drizzle-orm';
import { authedApi, type Api, createProject } from '#tests/helpers/app';
import { signUpTestUser } from '#tests/helpers/auth';
import { resetDb } from '#tests/helpers/db';

export async function resetDevIntel(): Promise<void> {
  await resetDb();
  await db.execute(sql`
    TRUNCATE dev_intel.repo_telemetry_events, dev_intel.beads_issue_links, dev_intel.repo_bindings
    RESTART IDENTITY CASCADE
  `);
}

export async function setupBindingProject() {
  const owner = await signUpTestUser();
  const asOwner = authedApi(owner.cookie);
  await createProject(asOwner, { key: 'MKT', name: 'Marketing' });
  const view = (await asOwner.projects({ projectKey: 'MKT' }).get()).data!;
  const binding = (
    await asOwner.beads.bindings.post({
      projectKey: 'MKT',
      repoKey: 'local/mkt',
      displayName: 'Marketing',
    })
  ).data!;
  return { owner, asOwner, view, binding };
}

export function bead(partial: Record<string, unknown> & { id: string; title: string }) {
  return {
    status: 'open',
    priority: 2,
    issueType: 'task',
    description: '',
    labels: [],
    edges: [],
    ...partial,
  };
}

type PushBeads = NonNullable<
  Parameters<ReturnType<Api['beads']['sync']>['push']['post']>[0]
>['beads'];

export async function pushBeads(
  api: Api,
  bindingId: number,
  beads: PushBeads,
  memories?: { key: string; content: string }[],
) {
  return api.beads.sync({ bindingId }).push.post({ beads, ...(memories ? { memories } : {}) });
}

export async function pullBeads(api: Api, bindingId: number, sinceRev?: string) {
  return api.beads.sync({ bindingId }).pull.get({ query: sinceRev ? { sinceRev } : {} });
}
