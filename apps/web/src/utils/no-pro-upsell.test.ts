import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const SRC_ROOT = path.resolve(import.meta.dirname, '..');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

describe('no Pro upsell remnants', () => {
  it('contains zero occurrences of Pro upsell links or buttons in apps/web/src', () => {
    const proLinkPattern = new RegExp(['flightdeck\\.dev', '/pro'].join(''));
    const upgradeButtonPattern = new RegExp(['UpgradeToPro', 'Button'].join(''));
    const offenders: string[] = [];

    for (const file of walkFiles(SRC_ROOT)) {
      if (file === import.meta.filename) continue;
      const content = readFileSync(file, 'utf8');
      if (proLinkPattern.test(content) || upgradeButtonPattern.test(content)) {
        offenders.push(path.relative(SRC_ROOT, file));
      }
    }

    assert.deepEqual(offenders, []);
  });
});
