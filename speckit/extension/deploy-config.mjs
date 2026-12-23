#!/usr/bin/env node
// Show or change whether and where the GitHub Actions workflow deploys (deploy/deploy.conf). Node 20, no dependencies.
//   node .specify/extensions/sdlc/deploy-config.mjs                       show the current choice
//   node .specify/extensions/sdlc/deploy-config.mjs --deploy no           build and test only
//   node .specify/extensions/sdlc/deploy-config.mjs --deploy yes --targets aws,azure --production yes --on-push no
// Then commit deploy/deploy.conf with your change. Comments in the file are kept.
import { realpathSync as __rp } from 'node:fs';   // compare real paths: a project under a symlink (macOS /tmp) still runs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KEYS = { deploy: 'DEPLOY', targets: 'TARGETS', production: 'PRODUCTION', 'on-push': 'ON_PUSH', provision: 'PROVISION', handoff: 'HANDOFF' };
export function parse(text) {
  const o = {}; for (const l of text.split('\n')) { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) o[m[1]] = m[2].trim(); } return o;
}
export function validate(key, value, allowed) {
  if (key === 'TARGETS') {
    const v = value.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
    const bad = v.filter((x) => !allowed.includes(x));
    if (bad.length) throw new Error(`${bad.join(', ')} is not set up for this project (generated for: ${allowed.join(', ') || 'none'}). Rerun install.sh with --deploy to add a cloud.`);
    return v.join(' ');
  }
  if (key === 'PROVISION') { if (!['auto', 'yes', 'no'].includes(value)) throw new Error('PROVISION must be auto, yes or no'); return value; }
  if (key === 'HANDOFF') { if (!['none', 'pr'].includes(value)) throw new Error('HANDOFF must be none or pr'); return value; }
  if (!['yes', 'no'].includes(value)) throw new Error(`${key} must be yes or no`);
  return value;
}
export function setValue(text, key, value) {
  const re = new RegExp(`^${key}=.*$`, 'm');
  return re.test(text) ? text.replace(re, `${key}=${value}`) : text.replace(/\n*$/, '\n') + `${key}=${value}\n`;
}
function main() {
  const a = process.argv.slice(2);
  const file = join(process.cwd(), 'deploy', 'deploy.conf');
  if (!existsSync(file)) { console.error('deploy/deploy.conf not found: this project has no cloud pipeline. Rerun install.sh with --deploy aws,azure.'); return 1; }
  let text = readFileSync(file, 'utf8');
  const state = existsSync('.specify/sdlc-deploy') ? parse(readFileSync('.specify/sdlc-deploy', 'utf8').replace(/^(\w+)=/gm, (m, k) => k.toUpperCase() + '=')) : {};
  const allowed = (state.CLOUDS || '').split(/\s+/).filter(Boolean);
  let changed = false;
  try {
    for (const [flag, key] of Object.entries(KEYS)) {
      const i = a.indexOf(`--${flag}`); if (i < 0) continue;
      const v = a[i + 1]; if (v === undefined) throw new Error(`--${flag} needs a value`);
      text = setValue(text, key, validate(key, v === 'none' && key !== 'HANDOFF' ? '' : v, allowed)); changed = true;
    }
  } catch (e) { console.error(e.message); return 2; }
  if (changed) { writeFileSync(file, text); console.log('Updated deploy/deploy.conf. Commit it with your change.'); }
  const c = parse(text);
  console.log(`DEPLOY=${c.DEPLOY}  TARGETS=${c.TARGETS}  PRODUCTION=${c.PRODUCTION}  ON_PUSH=${c.ON_PUSH}`);
  return 0;
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
