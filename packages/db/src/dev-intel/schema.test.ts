import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { applyDevIntelMigrations } from './migrate';

const sql = postgres(process.env.DATABASE_URL!, { max: 1 });

type Fixture = {
  workspaceId: number;
  projectId: number;
  issueId: number;
  bindingId: number;
};

async function makeFixture(): Promise<Fixture> {
  const slug = `dev-intel-${randomUUID()}`;
  const [workspace] = await sql<{ id: number }[]>`
    INSERT INTO workspace (name, slug) VALUES ('Dev intel', ${slug}) RETURNING id
  `;
  const [team] = await sql<{ id: number }[]>`
    INSERT INTO team (workspace_id, name) VALUES (${workspace!.id}, 'Dev intel') RETURNING id
  `;
  const [project] = await sql<{ id: number }[]>`
    INSERT INTO project (team_id, key, name)
    VALUES (${team!.id}, ${`D${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`}, 'Dev intel')
    RETURNING id
  `;
  const [column] = await sql<{ id: number }[]>`
    INSERT INTO project_column (project_id, name, position)
    VALUES (${project!.id}, 'Todo', 0)
    RETURNING id
  `;
  const [issue] = await sql<{ id: number }[]>`
    INSERT INTO issue (project_id, sequence_number, column_id, title)
    VALUES (${project!.id}, 1, ${column!.id}, 'Linked bead')
    RETURNING id
  `;
  const [binding] = await sql<{ id: number }[]>`
    INSERT INTO dev_intel.repo_bindings (workspace_id, project_id, repo_key, display_name)
    VALUES (${workspace!.id}, ${project!.id}, ${`local/${slug}`}, 'Dev intel')
    RETURNING id
  `;
  return {
    workspaceId: workspace!.id,
    projectId: project!.id,
    issueId: issue!.id,
    bindingId: binding!.id,
  };
}

async function revOf(workspaceId: number): Promise<number> {
  const [row] = await sql<{ rev: string }[]>`
    SELECT rev FROM revision WHERE scope = ${`dev-intel:${workspaceId}`}
  `;
  return row ? Number(row.rev) : 0;
}

beforeAll(async () => {
  await applyDevIntelMigrations(sql);
});

afterAll(async () => {
  await sql.end();
});

describe('dev_intel schema', () => {
  it('links a binding, bead, and telemetry event to upstream rows', async () => {
    const fixture = await makeFixture();
    const [link] = await sql<{ id: number; sync_state: string }[]>`
      INSERT INTO dev_intel.beads_issue_links (
        workspace_id, repo_binding_id, project_id, issue_id, bead_id, raw_bead_status
      ) VALUES (
        ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
        ${fixture.issueId}, 'bd-a1b2', 'open'
      )
      RETURNING id, sync_state
    `;
    const [event] = await sql<{ id: string }[]>`
      INSERT INTO dev_intel.repo_telemetry_events (
        workspace_id, repo_binding_id, project_id, issue_id, bead_id,
        event_type, external_key, occurred_at
      ) VALUES (
        ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
        ${fixture.issueId}, 'bd-a1b2', 'commit',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', now()
      )
      RETURNING id
    `;

    expect(link!.sync_state).toBe('synced');
    expect(event!.id).toBeTruthy();
  });

  it('orphans a link when the upstream issue is deleted', async () => {
    const fixture = await makeFixture();
    await sql`
      INSERT INTO dev_intel.beads_issue_links (
        workspace_id, repo_binding_id, project_id, issue_id, bead_id, raw_bead_status
      ) VALUES (
        ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
        ${fixture.issueId}, 'bd-orphan', 'open'
      )
    `;

    await sql`DELETE FROM issue WHERE id = ${fixture.issueId}`;

    const [link] = await sql<{ issue_id: number | null; sync_state: string }[]>`
      SELECT issue_id, sync_state
      FROM dev_intel.beads_issue_links
      WHERE repo_binding_id = ${fixture.bindingId} AND bead_id = 'bd-orphan'
    `;
    expect(link!.issue_id).toBeNull();
    expect(link!.sync_state).toBe('orphaned');
  });

  it('rejects a second row with the same bead or telemetry key', async () => {
    const fixture = await makeFixture();
    await sql`
      INSERT INTO dev_intel.beads_issue_links (
        workspace_id, repo_binding_id, project_id, issue_id, bead_id, raw_bead_status
      ) VALUES (
        ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
        ${fixture.issueId}, 'bd-dup', 'open'
      )
    `;
    await sql`
      INSERT INTO dev_intel.repo_telemetry_events (
        workspace_id, repo_binding_id, project_id, event_type, external_key, occurred_at
      ) VALUES (
        ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
        'commit', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', now()
      )
    `;

    await expect(
      sql`
        INSERT INTO dev_intel.beads_issue_links (
          workspace_id, repo_binding_id, project_id, bead_id, raw_bead_status
        ) VALUES (
          ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
          'bd-dup', 'open'
        )
      `,
    ).rejects.toThrow();
    await expect(
      sql`
        INSERT INTO dev_intel.repo_telemetry_events (
          workspace_id, repo_binding_id, project_id, event_type, external_key, occurred_at
        ) VALUES (
          ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
          'commit', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', now()
        )
      `,
    ).rejects.toThrow();
  });

  it('advances the dev-intel workspace revision on insert, update, and delete', async () => {
    const fixture = await makeFixture();
    const afterBinding = await revOf(fixture.workspaceId);
    expect(afterBinding).toBeGreaterThan(0);

    await sql`
      INSERT INTO dev_intel.beads_issue_links (
        workspace_id, repo_binding_id, project_id, issue_id, bead_id, raw_bead_status
      ) VALUES (
        ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
        ${fixture.issueId}, 'bd-rev', 'open'
      )
    `;
    const afterInsert = await revOf(fixture.workspaceId);
    expect(afterInsert).toBeGreaterThan(afterBinding);

    await sql`
      UPDATE dev_intel.beads_issue_links
      SET raw_bead_status = 'in_progress'
      WHERE repo_binding_id = ${fixture.bindingId} AND bead_id = 'bd-rev'
    `;
    const afterUpdate = await revOf(fixture.workspaceId);
    expect(afterUpdate).toBeGreaterThan(afterInsert);

    await sql`
      DELETE FROM dev_intel.beads_issue_links
      WHERE repo_binding_id = ${fixture.bindingId} AND bead_id = 'bd-rev'
    `;
    const afterDelete = await revOf(fixture.workspaceId);
    expect(afterDelete).toBeGreaterThan(afterUpdate);
  });

  it('advances the dev-intel workspace revision when an upstream issue changes', async () => {
    const fixture = await makeFixture();
    const before = await revOf(fixture.workspaceId);

    await sql`UPDATE issue SET title = 'Renamed bead' WHERE id = ${fixture.issueId}`;

    expect(await revOf(fixture.workspaceId)).toBeGreaterThan(before);
  });

  it('rejects an invalid bead priority and sync mode', async () => {
    const fixture = await makeFixture();
    await expect(
      sql`
        INSERT INTO dev_intel.repo_bindings (
          workspace_id, project_id, repo_key, display_name, sync_mode
        ) VALUES (
          ${fixture.workspaceId}, ${fixture.projectId},
          ${`local/bad-${randomUUID()}`}, 'Bad mode', 'sideways'
        )
      `,
    ).rejects.toThrow();
    await expect(
      sql`
        INSERT INTO dev_intel.beads_issue_links (
          workspace_id, repo_binding_id, project_id, bead_id, raw_bead_status, raw_bead_priority
        ) VALUES (
          ${fixture.workspaceId}, ${fixture.bindingId}, ${fixture.projectId},
          'bd-priority', 'open', 5
        )
      `,
    ).rejects.toThrow();
  });
});
