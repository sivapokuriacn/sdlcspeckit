#!/usr/bin/env node
// Read-only check that a review or test record ends in a passing verdict. Used by the workflows as a hard gate.
//   node verdict.mjs --kind code-review|ux-review|test-report|smoke [--specs specs] [--feature 001-name] [--allow-unverified]
// code-review and ux-review read the `## Code review` / `## UX review` section of specs/<feature>/reviews.md.
// test-report reads specs/<feature>/test-report.md and smoke reads specs/<feature>/smoke.md. Exit 0 only for APPROVE (reviews) or PASS (test report).
// Without --feature it uses the feature Spec Kit is working on (.specify/feature.json), else the folder whose record was changed last. Never writes files. Node 20, no dependencies.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { activeFeature } from './feature.mjs';

export const KINDS = {
  'code-review': { file: 'reviews.md', section: /^##\s+code review\b/i, pass: 'APPROVE', redo: '/speckit-sdlc-review' },
  'ux-review': { file: 'reviews.md', section: /^##\s+ux review\b/i, pass: 'APPROVE', redo: '/speckit-sdlc-ux-review' },
  'test-report': { file: 'test-report.md', section: null, pass: 'PASS', redo: '/speckit-sdlc-test' },
  smoke: { file: 'smoke.md', section: null, pass: 'PASS', redo: '/speckit-sdlc-smoke' },
};
const VERDICT = /^\s*\**Verdict:\**\s*\**(APPROVE|REQUEST CHANGES|PASS|FAIL|UNVERIFIED)\b/i;

// The text of the last section whose heading matches, up to the next `## ` heading.
export function sectionText(text, headingRe) {
  const lines = text.split('\n');
  let start = -1;
  lines.forEach((l, i) => { if (headingRe.test(l)) start = i; });
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^##\s/.test(lines[i])) { end = i; break; }
  return lines.slice(start + 1, end).join('\n');
}

// The first verdict line in the text, upper-cased, or null.
export const verdictOf = (text) => { for (const l of text.split('\n')) { const m = VERDICT.exec(l); if (m) return m[1].toUpperCase(); } return null; };

export function check({ kind, specsDir = 'specs', feature = null, allowUnverified = false }) {
  const k = KINDS[kind];
  if (!k) return { ok: false, message: `unknown kind "${kind}". Use ${Object.keys(KINDS).join(', ')}` };
  const dirs = existsSync(specsDir) ? readdirSync(specsDir).filter((d) => statSync(join(specsDir, d)).isDirectory() && (!feature || d === feature)) : [];
  const files = dirs.map((d) => join(specsDir, d, k.file)).filter(existsSync);
  if (!files.length) return { ok: false, message: `no ${k.file} under ${specsDir}/${feature ?? '<feature>'}/. The step before this one did not write it` };
  const file = files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs || (a < b ? -1 : 1))[0];
  const text = readFileSync(file, 'utf8');
  const body = k.section ? sectionText(text, k.section) : text;
  if (body === null) return { ok: false, file, message: `${file} has no "${kind}" section` };
  const v = verdictOf(body);
  if (!v) return { ok: false, file, message: `${file} has no "Verdict:" line for ${kind}` };
  if (v === 'UNVERIFIED' && allowUnverified) return { ok: true, file, verdict: v, message: `${file}: UNVERIFIED (allowed: the run goes on, and the deploy notes say it was not verified)` };
  if (v !== k.pass) return { ok: false, file, verdict: v, message: `${file}: verdict is ${v}, not ${k.pass}. Read it and fix what it names. Then run ${k.redo} again in Claude Code, which writes a new record (this check reads the last one), and only then resume the workflow (./sdlc.sh workflow resume <run-id>). Resuming alone repeats this check on the same record and fails again` };
  return { ok: true, file, verdict: v, message: `${file}: ${v}` };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const a = process.argv.slice(2);
  const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const r = check({ kind: opt('--kind', null), specsDir: opt('--specs', 'specs'), feature: opt('--feature', activeFeature()), allowUnverified: a.includes('--allow-unverified') });
  console.log(r.ok ? `verdict ok: ${r.message}` : `FAIL: ${r.message}`);
  process.exit(r.ok ? 0 : 1);
}
