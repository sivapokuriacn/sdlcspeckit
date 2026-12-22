#!/usr/bin/env node
// Declares the workflow inputs `sdlc_approve_deploy_verdict` and `sdlc_approve_memory_verdict` in a project's installed Spec Kit `speckit` workflow, so those gates
// from our overlay can be approved without a terminal: specify workflow resume <run-id> -i sdlc_approve_deploy_verdict=approve
// An overlay cannot declare inputs, and Spec Kit rejects a gate whose verdict_input is undeclared, so install.sh adds this one
// declaration (a few lines, next to Spec Kit's own review verdict inputs). Idempotent. Node 20, no dependencies.
//   node declare-verdict-input.mjs <project>      exit 0: declared (added or already there); exit 1: could not
import { realpathSync as __rp } from 'node:fs';   // compare real paths: a project under a symlink (macOS /tmp) still runs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const INPUTS = ['sdlc_approve_deploy_verdict', 'sdlc_approve_memory_verdict'];
export const INPUT = INPUTS[0];
export function declare(project) {
  const f = join(project, '.specify', 'workflows', 'speckit', 'workflow.yml');
  if (!existsSync(f)) return 'no-workflow';
  let text = readFileSync(f, 'utf8');
  const re = /^  speckit_review_plan_verdict:\n(?:    .*\n)+/m;
  let added = false;
  for (const name of INPUTS) {
    if (new RegExp(`^  ${name}:`, 'm').test(text)) continue;
    const m = text.match(re);
    if (!m) return 'anchor-missing';
    const quote = /default: ""/.test(m[0]) ? '""' : "''";
    text = text.replace(re, (blk) => `${blk}  ${name}:\n    type: string\n    default: ${quote}\n`);
    added = true;
  }
  if (added) writeFileSync(f, text);
  return added ? 'added' : 'present';
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = declare(process.argv[2] || '.');
  if (r === 'added') console.log(`Declared workflow inputs ${INPUTS.join(', ')} (those gates can be approved with -i <input>=approve).`);
  else if (r !== 'present') console.error(`Could not declare the verdict inputs (${r}).`);
  process.exit(r === 'added' || r === 'present' ? 0 : 1);
}
