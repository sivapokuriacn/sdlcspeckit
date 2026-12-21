import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { check, sectionText, verdictOf } from '../speckit/extension/verdict.mjs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function proj(files) {
  const d = mkdtempSync(join(tmpdir(), 'vd-'));
  for (const [p, t] of Object.entries(files)) { mkdirSync(join(d, 'specs', p.split('/')[0]), { recursive: true }); writeFileSync(join(d, 'specs', p), t); }
  return join(d, 'specs');
}

test('verdictOf takes the first verdict line, in any case or bold', () => {
  assert.equal(verdictOf('x\nVerdict: approve\nVerdict: FAIL'), 'APPROVE');
  assert.equal(verdictOf('**Verdict:** REQUEST CHANGES'), 'REQUEST CHANGES');
  assert.equal(verdictOf('no verdict here'), null);
});
test('sectionText stops at the next heading and takes the last matching section', () => {
  const t = '## Code review\nVerdict: REQUEST CHANGES\n## UX review\nVerdict: APPROVE\n## Code review\nVerdict: APPROVE\n';
  assert.equal(verdictOf(sectionText(t, /^##\s+code review\b/i)), 'APPROVE');
  assert.equal(verdictOf(sectionText(t, /^##\s+ux review\b/i)), 'APPROVE');
  assert.equal(sectionText(t, /^##\s+nothing\b/i), null);
});
test('code review passes only on APPROVE, and a UX approval does not cover it', () => {
  const specsDir = proj({ '001-a/reviews.md': '## Code review\nVerdict: REQUEST CHANGES\n## UX review\nVerdict: APPROVE\n' });
  assert.equal(check({ kind: 'code-review', specsDir }).ok, false);
  assert.equal(check({ kind: 'code-review', specsDir }).verdict, 'REQUEST CHANGES');
  assert.equal(check({ kind: 'ux-review', specsDir }).ok, true);
});
test('test report passes only on PASS; UNVERIFIED and FAIL stop the workflow', () => {
  for (const [v, ok] of [['PASS', true], ['FAIL', false], ['UNVERIFIED', false]]) assert.equal(check({ kind: 'test-report', specsDir: proj({ '001-a/test-report.md': `Verdict: ${v}\n- AC-001-1-1 ok\n` }) }).ok, ok, v);
});
test('a missing record, section or verdict line fails with a reason', () => {
  assert.match(check({ kind: 'test-report', specsDir: proj({ '001-a/spec.md': 'x' }) }).message, /no test-report\.md/);
  assert.match(check({ kind: 'code-review', specsDir: proj({ '001-a/reviews.md': '## UX review\nVerdict: APPROVE\n' }) }).message, /no "code-review" section/);
  assert.match(check({ kind: 'test-report', specsDir: proj({ '001-a/test-report.md': 'looks good\n' }) }).message, /no "Verdict:" line/);
  assert.match(check({ kind: 'bogus' }).message, /unknown kind/);
});
test('--feature picks that folder and ignores the others', () => {
  const specsDir = proj({ '001-a/test-report.md': 'Verdict: PASS\n', '002-b/test-report.md': 'Verdict: FAIL\n' });
  assert.equal(check({ kind: 'test-report', specsDir, feature: '001-a' }).ok, true);
  assert.equal(check({ kind: 'test-report', specsDir, feature: '002-b' }).ok, false);
});
test('as a CLI it exits 1 on a failing verdict and 0 on a passing one', () => {
  const run = (specsDir) => spawnSync('node', [join(ROOT, 'speckit/extension/verdict.mjs'), '--kind', 'test-report', '--specs', specsDir], { encoding: 'utf8' });
  assert.equal(run(proj({ '001-a/test-report.md': 'Verdict: PASS\n' })).status, 0);
  const bad = run(proj({ '001-a/test-report.md': 'Verdict: FAIL\n' }));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /FAIL/);
});

import { activeFeature } from '../speckit/extension/feature.mjs';
test('activeFeature reads .specify/feature.json, honours the env override, and returns null when unreadable', () => {
  const d = mkdtempSync(join(tmpdir(), 'af-'));
  assert.equal(activeFeature({ root: d, env: {} }), null);
  mkdirSync(join(d, '.specify'));
  writeFileSync(join(d, '.specify/feature.json'), '{"feature_directory":"specs/002-b/"}');
  assert.equal(activeFeature({ root: d, env: {} }), '002-b');
  assert.equal(activeFeature({ root: d, env: { SPECIFY_FEATURE_DIRECTORY: '/abs/path/specs/003-c' } }), '003-c');
  writeFileSync(join(d, '.specify/feature.json'), 'not json');
  assert.equal(activeFeature({ root: d, env: {} }), null);
  writeFileSync(join(d, '.specify/feature.json'), '{"feature_directory":""}');
  assert.equal(activeFeature({ root: d, env: {} }), null);
});
test('as a CLI, verdict.mjs uses the active feature, not the newest file', () => {
  const d = mkdtempSync(join(tmpdir(), 'afc-'));
  mkdirSync(join(d, 'specs/001-a'), { recursive: true }); mkdirSync(join(d, 'specs/002-b'), { recursive: true }); mkdirSync(join(d, '.specify'));
  writeFileSync(join(d, 'specs/001-a/test-report.md'), 'Verdict: PASS\n');
  writeFileSync(join(d, 'specs/002-b/test-report.md'), 'Verdict: FAIL\n'); // newest file, but not the active feature
  writeFileSync(join(d, '.specify/feature.json'), '{"feature_directory":"specs/001-a"}');
  const r = spawnSync('node', [join(ROOT, 'speckit/extension/verdict.mjs'), '--kind', 'test-report'], { cwd: d, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /001-a/);
});

import { mkdtempSync as _mk, mkdirSync as _md, writeFileSync as _wf } from 'node:fs';
import { tmpdir as _td } from 'node:os';
import { join as _j } from 'node:path';
test('a failed verdict says which command to rerun and that resuming alone fails again', () => {
  const d = _mk(_j(_td(), 'vd-')); _md(_j(d, 'specs/001-x'), { recursive: true });
  _wf(_j(d, 'specs/001-x/reviews.md'), '## Code review\nVerdict: REQUEST CHANGES\n');
  const r = check({ kind: 'code-review', specsDir: _j(d, 'specs') });
  assert.equal(r.ok, false);
  assert.match(r.message, /\/speckit-sdlc-review/);
  assert.match(r.message, /resume/);
  assert.match(r.message, /same record/);
  _wf(_j(d, 'specs/001-x/reviews.md'), '## Code review\nVerdict: REQUEST CHANGES\n## Code review\nVerdict: APPROVE\n');
  assert.equal(check({ kind: 'code-review', specsDir: _j(d, 'specs') }).ok, true, 'the last section counts');
});

test('smoke is a verdict kind: PASS (nothing to start) passes, FAIL and UNVERIFIED stop', () => {
  const d = _mk(_j(_td(), 'sm-')); _md(_j(d, 'specs/001-x'), { recursive: true });
  const w = (t) => _wf(_j(d, 'specs/001-x/smoke.md'), t);
  w('Verdict: PASS\n'); assert.equal(check({ kind: 'smoke', specsDir: _j(d, 'specs') }).ok, true);
  w('Verdict: PASS (nothing to start)\n'); assert.equal(check({ kind: 'smoke', specsDir: _j(d, 'specs') }).ok, true);
  w('Verdict: FAIL\n'); const f = check({ kind: 'smoke', specsDir: _j(d, 'specs') }); assert.equal(f.ok, false); assert.match(f.message, /speckit-sdlc-smoke/);
  w('Verdict: UNVERIFIED (could not start)\n'); assert.equal(check({ kind: 'smoke', specsDir: _j(d, 'specs') }).ok, false);
  assert.equal(check({ kind: 'smoke', specsDir: _j(d, 'specs'), allowUnverified: true }).ok, true, 'smoke may be UNVERIFIED without stopping the run');
  w('Verdict: FAIL\n'); assert.equal(check({ kind: 'smoke', specsDir: _j(d, 'specs'), allowUnverified: true }).ok, false, 'FAIL always stops');
  _wf(_j(d, 'specs/001-x/reviews.md'), '## Code review\nVerdict: UNVERIFIED\n'); assert.equal(check({ kind: 'code-review', specsDir: _j(d, 'specs') }).ok, false);
});
