#!/usr/bin/env node
// Read-only consistency check: every acceptance criterion in specs/*/spec.md has a Playwright test whose
// title starts with its ID, and every test that names an AC ID names a known one. Never writes files.
//   node analyze-ac.mjs [--phase tasks|tests] [--specs specs] [--tests tests,e2e] [--feature 001-name] [--json]
//   --phase tasks (before the build): every AC is named in a test task of tasks.md. Default tests (after): every AC has a Playwright test.
// Node 20, no dependencies.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { activeFeature } from './feature.mjs';

export const AC_ID = /\bAC-\d{3}-\d+-\d+\b/g;
const TEST_FILE = /\.(spec|test)\.(c|m)?[jt]sx?$/;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => {
    if (n === 'node_modules' || n.startsWith('.')) return [];
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// IDs defined in a spec: only in lines that define a criterion (start of a list item or table row or heading).
export function specIds(text) {
  const ids = new Set();
  for (const line of text.split('\n')) {
    if (/^\s*([-*]|\d+\.|\|)?\s*\**(AC-\d{3}-\d+-\d+)\b/.test(line) || /^#+\s+.*\bAC-\d{3}-\d+-\d+\b/.test(line)) for (const m of line.matchAll(AC_ID)) ids.add(m[0]);
  }
  return ids;
}

// Test titles from source: test('..'), test.skip('..'), it('..'), with ' " or ` quotes. Returns {title, skipped}.
export function testTitles(src) {
  const out = [];
  const re = /\b(?:test|it)(\.(?:skip|fixme))?\s*\(\s*(['"`])((?:\\.|(?!\2)[^\\])*)\2/g;
  for (const m of src.matchAll(re)) out.push({ title: m[3], skipped: !!m[1] });
  return out;
}

// Before the build there are no tests yet: check that every AC is named in a test task of tasks.md, and that tasks.md
// names no unknown AC. Read-only.
export function analyzeTasks({ specsDir = 'specs', feature = null } = {}) {
  const problems = [];
  const dirs = existsSync(specsDir) ? readdirSync(specsDir).filter((d) => statSync(join(specsDir, d)).isDirectory() && (!feature || d === feature)).sort() : [];
  if (!dirs.length) problems.push({ kind: 'no-specs', message: `no feature folder under ${specsDir}/${feature ?? ''}` });
  let acCount = 0, covered = 0;
  const all = new Set();
  for (const d of dirs) if (existsSync(join(specsDir, d, 'spec.md'))) for (const id of specIds(readFileSync(join(specsDir, d, 'spec.md'), 'utf8'))) all.add(id);
  for (const d of dirs) {
    const sf = join(specsDir, d, 'spec.md'), tf = join(specsDir, d, 'tasks.md');
    if (!existsSync(sf)) { if (existsSync(tf) && /\bAC-\d{3}-\d+-\d+\b/.test(readFileSync(tf, 'utf8'))) problems.push({ kind: 'no-spec', message: `${d} has tasks.md naming acceptance criteria but no spec.md` }); continue; } // spike and refactor folders have no spec; tasks that name no AC are fine
    if (!existsSync(tf)) continue; // a bug fix may have a spec but no tasks.md; the default check still needs a test for every AC
    const testLines = readFileSync(tf, 'utf8').split('\n').filter((l) => /test/i.test(l));
    const named = new Set(testLines.flatMap((l) => [...l.matchAll(AC_ID)].map((m) => m[0])));
    for (const id of specIds(readFileSync(sf, 'utf8'))) { acCount++; if (named.has(id)) covered++; else problems.push({ kind: 'no-test-task', id, message: `${id} is not named in any test task in ${tf}` }); }
    for (const id of named) if (!all.has(id)) problems.push({ kind: 'unknown-ac', id, message: `${tf} names unknown ${id}` });
  }
  return { ok: problems.length === 0, acCount, covered, problems };
}

export function analyze({ specsDir = 'specs', testDirs = ['tests', 'e2e'], feature = null } = {}) {
  const problems = [];
  const specs = new Map(); // id -> spec file
  const dirs = existsSync(specsDir) ? readdirSync(specsDir).filter((d) => statSync(join(specsDir, d)).isDirectory()).sort() : [];
  if (!dirs.length) problems.push({ kind: 'no-specs', message: `no feature folders under ${specsDir}/` });
  for (const d of dirs) {
    const f = join(specsDir, d, 'spec.md');
    if (!existsSync(f)) continue;
    for (const id of specIds(readFileSync(f, 'utf8'))) {
      if (specs.has(id)) problems.push({ kind: 'duplicate-id', id, message: `${id} defined in both ${specs.get(id)} and ${f}` });
      else specs.set(id, f);
      if (!d.startsWith(id.slice(3, 6))) problems.push({ kind: 'wrong-feature-number', id, message: `${id} in ${f} does not start with its folder number ${d.slice(0, 3)}` });
    }
  }
  const covered = new Map(); // id -> [{file,title}]
  const skippedOnly = new Map();
  for (const dir of testDirs) for (const file of walk(dir).filter((p) => TEST_FILE.test(p))) {
    for (const { title, skipped } of testTitles(readFileSync(file, 'utf8'))) {
      const m = /^(AC-[A-Za-z0-9-]*)/.exec(title);
      if (!m) continue;
      const id = /^AC-\d{3}-\d+-\d+\b/.exec(title)?.[0];
      if (!id) { problems.push({ kind: 'bad-test-id', file, message: `${file}: test "${title}" starts with AC- but not a valid ID (AC-NNN-story-n)` }); continue; }
      if (!specs.has(id)) { problems.push({ kind: 'unknown-ac', id, file, message: `${file}: test names unknown ${id}` }); continue; }
      const bucket = skipped ? skippedOnly : covered;
      bucket.set(id, [...(bucket.get(id) ?? []), { file, title }]);
    }
  }
  for (const [id, f] of specs) {
    if (feature && !f.includes(`/${feature}/`)) continue;
    if (!covered.has(id)) problems.push({ kind: skippedOnly.has(id) ? 'skipped-only' : 'uncovered', id, message: skippedOnly.has(id) ? `${id} is only covered by skipped tests` : `${id} (${f}) has no Playwright test` });
  }
  return { ok: problems.length === 0, acCount: specs.size, covered: [...covered.keys()].length, problems };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const a = process.argv.slice(2);
  const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const phase = opt('--phase', 'tests');
  const r = phase === 'tasks' ? analyzeTasks({ specsDir: opt('--specs', 'specs'), feature: opt('--feature', activeFeature()) }) : analyze({ specsDir: opt('--specs', 'specs'), testDirs: opt('--tests', 'tests,e2e').split(','), feature: opt('--feature', null) });
  if (a.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`analyze: ${r.acCount} acceptance criteria, ${r.covered} with a test`);
    for (const p of r.problems) console.log(`FAIL ${p.kind}: ${p.message}`);
    if (r.ok) console.log('ok');
  }
  process.exit(r.ok ? 0 : 1);
}
