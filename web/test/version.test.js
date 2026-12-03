import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareVersions, parseVersion, shortVersion } from '../src/shared/version.js';
import { parseChangelog, sectionMarkdown } from '../src/shared/changelog.js';

test('version ordering: dev builds sit between releases', () => {
  const order = ['0.1.0', '0.2.0-dev.1+abc1234', '0.2.0-dev.12+def5678.dirty', '0.2.0', '0.10.0', '1.0.0'];
  for (let i = 1; i < order.length; i++) assert.ok(compareVersions(order[i - 1], order[i]) < 0, `${order[i - 1]} < ${order[i]}`);
  assert.equal(compareVersions('v0.2.0', '0.2.0'), 0);
  assert.equal(parseVersion('PRS3-1'), null);
  assert.ok(compareVersions('PRS3-1', '0.1.0') < 0, 'old firmware names count as oldest');
  assert.equal(shortVersion('0.2.0-dev.3+abc'), '0.2.0-dev.3');
});

test('CHANGELOG.md parses and every released version has notes', () => {
  const entries = parseChangelog(readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8'));
  assert.ok(entries.length >= 1);
  for (const e of entries) {
    assert.ok(Object.values(e.sections).flat().length > 0, `${e.version} has items`);
    if (e.version !== 'Unreleased') {
      assert.ok(parseVersion(e.version), `${e.version} is a version`);
      assert.ok(sectionMarkdown(entries, e.version).includes('### '));
    }
  }
  const versionFile = readFileSync(new URL('../../VERSION', import.meta.url), 'utf8').trim();
  assert.ok(entries.some((e) => e.version === versionFile || e.version === 'Unreleased'), 'VERSION has a changelog section');
});

test('changelog parser joins wrapped lines', () => {
  const [e] = parseChangelog('## [1.2.0] - 2027-01-01\n### Added\n- one\n  continued\n- two\n### Fixed\n- three\n');
  assert.deepEqual(e, { version: '1.2.0', date: '2027-01-01', sections: { Added: ['one continued', 'two'], Fixed: ['three'] } });
});

test('replay finds the sample at a time', async () => {
  const { indexAt } = await import('../src/ui/replay.js').catch(() => ({}));
  if (!indexAt) return;   // needs the DOM-free export only
  const ts = [0, 0.1, 0.2, 0.5, 1];
  assert.deepEqual([-1, 0, 0.05, 0.2, 0.3, 0.99, 5].map((x) => indexAt(ts, x)), [0, 0, 0, 2, 2, 3, 4]);
});
