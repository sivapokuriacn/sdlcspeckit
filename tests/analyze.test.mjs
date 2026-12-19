import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import { execFileSync, spawnSync } from 'node:child_process';
import { analyze, analyzeTasks, specIds, testTitles } from '../speckit/extension/analyze-ac.mjs';

const SPEC = `# Spec\n## Acceptance\n- **AC-001-1-1**: Given an empty list When I open the app Then I see "No todos"\n- AC-001-1-2: Given text When I press Enter Then it is listed\nSee AC-001-9-9 mentioned in prose only.\n`;
function project(tests) {
  const d = mkdtempSync(join(tmpdir(), 'ac-'));
  mkdirSync(join(d, 'specs/001-todo'), { recursive: true });
  writeFileSync(join(d, 'specs/001-todo/spec.md'), SPEC);
  mkdirSync(join(d, 'tests'));
  writeFileSync(join(d, 'tests/a.spec.ts'), tests);
  return { specsDir: join(d, 'specs'), testDirs: [join(d, 'tests')], dir: d };
}

test('specIds takes definitions, not prose mentions', () => {
  assert.deepEqual([...specIds(SPEC)].sort(), ['AC-001-1-1', 'AC-001-1-2']);
});
test('testTitles reads quotes and flags skipped tests', () => {
  assert.deepEqual(testTitles("test('AC-001-1-1: a', async()=>{}); test.skip(\"AC-001-1-2: b\", ()=>{}); it(`x`, ()=>{})"),
    [{ title: 'AC-001-1-1: a', skipped: false }, { title: 'AC-001-1-2: b', skipped: true }, { title: 'x', skipped: false }]);
});
test('passes when every AC has a test', () => {
  const p = project("test('AC-001-1-1: a', ()=>{});\ntest('AC-001-1-2: b', ()=>{});");
  assert.equal(analyze(p).ok, true);
});
test('fails on an AC with no test', () => {
  const r = analyze(project("test('AC-001-1-1: a', ()=>{});"));
  assert.ok(r.problems.some((x) => x.kind === 'uncovered' && x.id === 'AC-001-1-2'));
});
test('fails on a test naming an unknown AC and on a malformed ID', () => {
  const r = analyze(project("test('AC-001-1-1: a', ()=>{});test('AC-001-1-2: b', ()=>{});test('AC-001-5-5: c', ()=>{});test('AC-7: d', ()=>{});"));
  assert.ok(r.problems.some((x) => x.kind === 'unknown-ac'));
  assert.ok(r.problems.some((x) => x.kind === 'bad-test-id'));
});
test('a skipped test does not count as coverage', () => {
  const r = analyze(project("test('AC-001-1-1: a', ()=>{});test.skip('AC-001-1-2: b', ()=>{});"));
  assert.ok(r.problems.some((x) => x.kind === 'skipped-only'));
});
test('CLI exits 1 on failure, 0 on success, and writes nothing', () => {
  const bad = project("test('AC-001-1-1: a', ()=>{});");
  const s = spawnSync('node', [join(ROOT, 'speckit/extension/analyze-ac.mjs'), '--specs', bad.specsDir, '--tests', bad.testDirs[0]], { encoding: 'utf8' });
  assert.equal(s.status, 1); assert.match(s.stdout, /FAIL uncovered/);
  const good = project("test('AC-001-1-1: a', ()=>{});test('AC-001-1-2: b', ()=>{});");
  assert.equal(execFileSync('node', [join(ROOT, 'speckit/extension/analyze-ac.mjs'), '--specs', good.specsDir, '--tests', good.testDirs[0]], { encoding: 'utf8' }).includes('ok'), true);
});
test('analyze --phase tasks: every AC must be named in a test task; unknown IDs fail; no tests needed yet', () => {
  const p = project('');
  const tf = join(p.dir, 'specs/001-todo/tasks.md');
  writeFileSync(tf, '- [ ] T001 Write Playwright test AC-001-1-1\n- [ ] T002 build the form for AC-001-1-2\n- [ ] T003 test AC-009-1-1\n');
  const r = analyzeTasks({ specsDir: p.specsDir });
  assert.ok(r.problems.some((x) => x.kind === 'no-test-task' && x.id === 'AC-001-1-2'), 'a build task naming an AC is not a test task');
  assert.ok(r.problems.some((x) => x.kind === 'unknown-ac' && x.id === 'AC-009-1-1'));
  writeFileSync(tf, '- [ ] T001 Write Playwright test AC-001-1-1 and AC-001-1-2\n');
  assert.equal(analyzeTasks({ specsDir: p.specsDir }).ok, true);
  const cli = spawnSync('node', [join(ROOT, 'speckit/extension/analyze-ac.mjs'), '--phase', 'tasks', '--specs', p.specsDir], { encoding: 'utf8' });
  assert.equal(cli.status, 0);
});
test('analyze --phase tasks ignores a spike folder (no spec, no tasks) but flags tasks without a spec', () => {
  const p = project('');
  mkdirSync(join(p.dir, 'specs/002-spike'));
  writeFileSync(join(p.dir, 'specs/002-spike/spike.md'), 'note');
  writeFileSync(join(p.dir, 'specs/001-todo/tasks.md'), '- [ ] T1 test AC-001-1-1 and AC-001-1-2\n');
  assert.equal(analyzeTasks({ specsDir: p.specsDir }).ok, true);
  writeFileSync(join(p.dir, 'specs/002-spike/tasks.md'), '- [ ] T1 x');
  assert.equal(analyzeTasks({ specsDir: p.specsDir }).ok, true, 'a refactor has tasks and no spec, and names no AC');
  writeFileSync(join(p.dir, 'specs/002-spike/tasks.md'), '- [ ] T1 test AC-002-1-1');
  assert.ok(analyzeTasks({ specsDir: p.specsDir }).problems.some((x) => x.kind === 'no-spec'));
});

test('analyze --phase tasks skips a spec-only folder (bugfix, hotfix) while the default check still demands a test', () => {
  const p = project('');
  mkdirSync(join(p.dir, 'specs/004-bug'));
  writeFileSync(join(p.dir, 'specs/004-bug/spec.md'), '- **AC-004-1-1**: Given a, when b, then c.\n');
  assert.equal(analyzeTasks({ specsDir: p.specsDir }).problems.some((x) => x.kind === 'no-tasks'), false);
  assert.ok(analyze({ specsDir: p.specsDir, testDirs: [join(p.dir, 'tests')] }).problems.some((x) => x.id === 'AC-004-1-1'));
});
