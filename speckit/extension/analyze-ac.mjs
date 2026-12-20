#!/usr/bin/env node
// Read-only consistency check: every acceptance criterion in specs/*/spec.md has an automated test whose
// name starts with its ID, and every test that names an AC ID names a known one. Never writes files.
// Works for any language: JS/TS tests (test('AC-001-1-1 ...')), and in Java, Kotlin, Python, C#, Go, Ruby, PHP,
// Rust and others a string that starts with the ID (@DisplayName("AC-001-1-1 ...")) or a test name that contains it
// (AC_001_1_1). Tests are looked for under the test folders only.
//   node analyze-ac.mjs [--phase tasks|tests] [--specs specs] [--tests tests,test,e2e,...] [--feature 001-name] [--json]
//   --phase tasks (before the build): every AC is named in a test task of tasks.md. Default tests (after): every AC has a test.
// Node 20, no dependencies.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { activeFeature } from './feature.mjs';

export const AC_ID = /\bAC-\d{3}-\d+-\d+\b/g;
const JS_TEST_FILE = /\.(spec|test)\.(c|m)?[jt]sx?$/;
const OTHER_SOURCE = /\.(java|kt|kts|scala|groovy|py|cs|go|rb|php|rs|swift|dart|exs?)$/;
const TEST_FILE = { test: (p) => JS_TEST_FILE.test(p) || OTHER_SOURCE.test(p) };
export const DEFAULT_TEST_DIRS = ['tests', 'test', 'e2e', '__tests__', 'src/test'];
const SKIP_DIRS = new Set(['node_modules', 'target', 'build', 'dist', 'out', 'venv', '__pycache__']);

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => {
    if (SKIP_DIRS.has(n) || n.startsWith('.')) return [];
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

// Titles from a test file of any language. JS/TS use test('..') as above. Elsewhere a title is a string literal that
// starts with an AC ID, or a declared test name containing AC_NNN_story_n (identifiers cannot hold hyphens).
const SKIP_MARK = /@Disabled|@Ignore|pytest\.mark\.(skip|xfail)|unittest\.skip|\[Ignore|Skip\s*=|\.skip\(|\bxit\(|\bxtest\(|\bt\.Skip|#\[ignore\]/;
const DECL = /\b(def|void|fun|func|fn|function|public|private|protected|internal|static|async|sub|it|test|Test)\b/;
export function testTitlesFor(file, src) {
  if (JS_TEST_FILE.test(file)) return testTitles(src);
  const out = [];
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const skipped = lines.slice(Math.max(0, i - 3), i + 1).some((l) => SKIP_MARK.test(l));
    for (const m of line.matchAll(/(["'`])\s*(AC[-_]\d{3}[-_]\d+[-_]\d+)\b([^"'`]*)/g)) out.push({ title: m[2].replace(/_/g, '-') + m[3], skipped });
    if (DECL.test(line)) for (const m of line.matchAll(/(?<![0-9])AC_(\d{3})_(\d+)_(\d+)(?![0-9])/g)) out.push({ title: `AC-${m[1]}-${m[2]}-${m[3]}`, skipped });
  });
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

export function analyze({ specsDir = 'specs', testDirs = DEFAULT_TEST_DIRS, feature = null } = {}) {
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
    for (const { title, skipped } of testTitlesFor(file, readFileSync(file, 'utf8'))) {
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
    if (!covered.has(id)) problems.push({ kind: skippedOnly.has(id) ? 'skipped-only' : 'uncovered', id, message: skippedOnly.has(id) ? `${id} is only covered by skipped tests` : `${id} (${f}) has no test whose name starts with it (looked in ${testDirs.join(', ')})` });
  }
  return { ok: problems.length === 0, acCount: specs.size, covered: [...covered.keys()].length, problems };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const a = process.argv.slice(2);
  const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const phase = opt('--phase', 'tests');
  const r = phase === 'tasks' ? analyzeTasks({ specsDir: opt('--specs', 'specs'), feature: opt('--feature', activeFeature()) }) : analyze({ specsDir: opt('--specs', 'specs'), testDirs: opt('--tests', DEFAULT_TEST_DIRS.join(',')).split(','), feature: opt('--feature', null) });
  if (a.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`analyze: ${r.acCount} acceptance criteria, ${r.covered} with a test`);
    for (const p of r.problems) console.log(`FAIL ${p.kind}: ${p.message}`);
    if (r.ok) console.log('ok');
  }
  process.exit(r.ok ? 0 : 1);
}
