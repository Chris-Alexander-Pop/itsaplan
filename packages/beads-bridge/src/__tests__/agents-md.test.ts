import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENTS_END, AGENTS_START, upsertAgentsContract } from '../agents-md';

describe('AGENTS.md contract', () => {
  it('writes and then replaces the beads-bridge block in place', () => {
    const dir = mkdtempSync(join(tmpdir(), 'beads-bridge-agents-'));
    writeFileSync(join(dir, 'AGENTS.md'), '# Repo\n\nKeep me.\n');
    upsertAgentsContract(dir);
    upsertAgentsContract(dir);
    const text = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    expect(text).toContain('Keep me.');
    expect(text.split(AGENTS_START)).toHaveLength(2);
    expect(text.split(AGENTS_END)).toHaveLength(2);
    expect(text).toContain('bd ready --json');
  });
});
