#!/usr/bin/env node
// Declares the workflow input `sdlc_approve_deploy_verdict` in a project's installed Spec Kit `speckit` workflow, so the deploy gate
// from our overlay can be approved without a terminal: specify workflow resume <run-id> -i sdlc_approve_deploy_verdict=approve
// An overlay cannot declare inputs, and Spec Kit rejects a gate whose verdict_input is undeclared, so install.sh adds this one
// declaration (a few lines, next to Spec Kit's own review verdict inputs). Idempotent. Node 20, no dependencies.
//   node declare-verdict-input.mjs <project>      exit 0: declared (added or already there); exit 1: could not
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const INPUT = 'sdlc_approve_deploy_verdict';
export function declare(project) {
  const f = join(project, '.specify', 'workflows', 'speckit', 'workflow.yml');
  if (!existsSync(f)) return 'no-workflow';
  const text = readFileSync(f, 'utf8');
  if (new RegExp(`^  ${INPUT}:`, 'm').test(text)) return 'present';
  const re = /^  speckit_review_plan_verdict:\n(?:    .*\n)+/m;
  const m = text.match(re);
  if (!m) return 'anchor-missing';
  const quote = /default: ""/.test(m[0]) ? '""' : "''";
  writeFileSync(f, text.replace(re, `${m[0]}  ${INPUT}:\n    type: string\n    default: ${quote}\n`));
  return 'added';
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = declare(process.argv[2] || '.');
  if (r === 'added') console.log(`Declared workflow input ${INPUT} (the deploy gate can be approved with -i ${INPUT}=approve).`);
  else if (r !== 'present') console.error(`Could not declare ${INPUT} (${r}).`);
  process.exit(r === 'added' || r === 'present' ? 0 : 1);
}
