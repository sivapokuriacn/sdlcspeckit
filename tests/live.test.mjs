import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { liveCheck, format, repoFromRemote } from '../speckit/extension/live-check.mjs';
import { install as mon } from '../speckit/org/monitor/generate.mjs';
import { generate } from '../speckit/org/deploy/generate.mjs';
import { install as agent, starter } from '../speckit/org/agent/generate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
function project({ approvers = '[alice]' } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'live-')); for (const [f, c] of Object.entries({ 'build.gradle': '', gradlew: '', '.specify/sdlc-deploy': 'build=gradle\npackaging=jar\nclouds=aws\n', 'deploy/Dockerfile': 'x', 'deploy/deploy.conf': 'DEPLOY=yes\nTARGETS=aws\nON_PUSH=yes\nPROVISION=no\n', '.github/workflows/deploy.yml': 'x' })) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); }
  mon(d); agent(d); const f = join(d, '.specify/agent.yml'); writeFileSync(f, spawnSync('sed', ['-e', `s/production: \\[\\]/production: ${approvers}/`, f], { encoding: 'utf8' }).stdout); return d;
}
const fakeApi = (state) => async (url) => { const p = new URL(url).pathname.replace('/repos/o/r', '') || '/'; const send = (o, s = 200) => ({ ok: s < 400, status: s, json: async () => o }); state.calls.push(p);
  if (p === '/') return send({ private: state.private ?? true }); if (p === '/environments') return send({ environments: state.envs.map((name) => ({ name })) });
  if (p === '/environments/production') return send({ protection_rules: state.reviewers ? [{ type: 'required_reviewers', reviewers: state.reviewers.map((login) => ({ reviewer: { login } })) }] : [] });
  if (p === '/actions/variables') return send({ variables: state.vars.map((name) => ({ name })) }); if (/^\/environments\/\w+\/variables$/.test(p)) return send({ variables: [] });
  if (p === '/actions/secrets') return state.secrets403 ? send({}, 403) : send({ secrets: state.secrets.map((name) => ({ name })) }); if (/^\/environments\/\w+\/secrets$/.test(p)) return send({ secrets: (state.envSecrets || []).map((name) => ({ name })) });
  if (p === '/labels') return send(state.labels.map((name) => ({ name }))); if (p === '/actions/permissions/workflow') return send({ can_approve_pull_request_reviews: true }); return send({}, 404); };
const ALLVARS = ['AWS_ROLE_ARN', 'APP_URL', 'AWS_PROVISION_ROLE_ARN'];
const by = (rows, re) => rows.find((r) => re.test(r.what));

test('live-check: a fully prepared repository has nothing missing', async () => {
  const d = project(); const st = { calls: [], envs: ['dev', 'production'], reviewers: ['Alice'], vars: ALLVARS, secrets: ['ANTHROPIC_API_KEY', 'AGENT_GITHUB_TOKEN'], envSecrets: ['MONITOR_BASE_URL'], labels: ['monitor', 'agent-request'] };
  const rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, fetchImpl: fakeApi(st) }); assert.deepEqual(rows.filter((r) => r.status === 'MISSING'), [], format(rows));
  assert.match(by(rows, /production required reviewers/).what, /alice/);
});
test('live-check: every gap is named with how to fix it, and unreadable settings are UNVERIFIED, never ok', async () => {
  const d = project({ approvers: '[]' }); const st = { calls: [], envs: ['dev'], vars: ['AWS_REGION'], secrets: [], labels: [], secrets403: true, private: false };
  const rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, fetchImpl: fakeApi(st) }); const t = format(rows);
  for (const re of [/approvals\.production .* names nobody/, /environment "production" does not exist/, /AWS_ROLE_ARN is not set/, /APP_URL is not set for dev/, /label "monitor" does not exist/, /MONITOR_BASE_URL is not set for dev/]) assert.match(t, re);
  assert.equal(by(rows, /repository secrets/).status, 'UNVERIFIED'); assert.match(t, /PUBLIC/); assert.match(t, /-> /); assert.ok(!t.includes(TOKEN));
});
test('live-check: a reviewer mismatch and deploy turned off are reported; offline and no-token checks only the local files', async () => {
  const d = project(); writeFileSync(join(d, 'deploy/deploy.conf'), 'DEPLOY=no\n');
  const st = { calls: [], envs: ['dev', 'production'], reviewers: ['bob'], vars: ALLVARS, secrets: ['ANTHROPIC_API_KEY'], envSecrets: ['MONITOR_BASE_URL'], labels: ['monitor', 'agent-request'] };
  const rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, fetchImpl: fakeApi(st) });
  assert.match(by(rows, /DEPLOY=no/).what, /DEPLOY=no/); assert.match(by(rows, /not required reviewers/).what, /alice/);
  const off = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, offline: true, fetchImpl: () => { throw new Error('no network'); } }); assert.ok(off.some((r) => r.status === 'UNVERIFIED' && /GitHub was not checked/.test(r.what)));
  assert.equal(repoFromRemote('https://x:tok@github.com/acme/app.git'), 'acme/app'); assert.equal(repoFromRemote('git@github.com:acme/app.git'), 'acme/app');
});
test('live-check CLI runs offline, exits 1 on a gap and prints no token', () => {
  const d = project({ approvers: '[]' }); const r = spawnSync('node', [join(ROOT, 'speckit/extension/live-check.mjs'), '--offline'], { cwd: d, encoding: 'utf8', env: { ...process.env, GITHUB_TOKEN: TOKEN } });
  assert.equal(r.status, 1); assert.match(r.stdout, /names nobody/); assert.ok(!r.stdout.includes(TOKEN));
});

test('defaults: only the role (and APP_URL) are required; names default to the app, the region to us-east-1', async () => {
  const d = project(); const st = { calls: [], envs: ['dev', 'production'], reviewers: ['alice'], vars: ['AWS_ROLE_ARN', 'APP_URL'], secrets: ['ANTHROPIC_API_KEY'], envSecrets: ['MONITOR_BASE_URL'], labels: ['monitor', 'agent-request'] };
  const rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, fetchImpl: fakeApi(st) }); assert.deepEqual(rows.filter((r) => r.status === 'MISSING'), [], format(rows)); assert.match(format(rows), /optional variables with defaults/);
  const p = mkdtempSync(join(tmpdir(), 'My App-')); writeFileSync(join(p, 'build.gradle'), ''); generate(p, { clouds: ['aws'], packaging: 'war' });
  const wf = readFileSync(join(p, '.github/workflows/deploy.yml'), 'utf8'); const slug = p.split('/').pop().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  assert.ok(wf.includes(`vars.ECR_REPOSITORY || '${slug}'`) && wf.includes(`vars.ECS_CLUSTER || '${slug}-dev'`) && wf.includes(`vars.ECS_CLUSTER || '${slug}-production'`) && wf.includes(`vars.ECS_SERVICE || '${slug}'`) && wf.includes("vars.AWS_REGION || 'us-east-1'")); assert.ok(!wf.includes('@@'));
});
test('defaults: the agent starter names the owner of the origin remote as production approver', () => {
  const d = mkdtempSync(join(tmpdir(), 'own-')); spawnSync('git', ['init', '-q', d]); spawnSync('git', ['-C', d, 'remote', 'add', 'origin', 'https://github.com/acme-dev/app.git']);
  assert.match(starter(d), /production: \[acme-dev\]/); assert.match(starter(mkdtempSync(join(tmpdir(), 'none-'))), /production: \[\]/);
});
test('live-check flags a monitor environment that is not a deploy environment (older installs used prod)', async () => {
  const d = project(); const f = join(d, '.specify/monitor.yml'); writeFileSync(f, spawnSync('sed', ['-e', 's/^  production: {}/  prod: {}/', f], { encoding: 'utf8' }).stdout);
  const rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, offline: true }); assert.match(format(rows), /environment "prod" is not a deploy environment/);
});

test('live-check with predeploy: needs the provisioner variable, not the role ARN or APP_URL; PROVISION=no needs the old ones', async () => {
  const d = project(); writeFileSync(join(d, 'deploy/deploy.conf'), 'DEPLOY=yes\nPROVISION=auto\n');
  const st = (vars) => ({ calls: [], envs: ['dev', 'production'], reviewers: ['alice'], vars, secrets: ['ANTHROPIC_API_KEY'], envSecrets: ['MONITOR_BASE_URL'], labels: ['monitor', 'agent-request'] });
  let rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, fetchImpl: fakeApi(st(['AWS_PROVISION_ROLE_ARN'])) }); assert.deepEqual(rows.filter((r) => r.status === 'MISSING'), [], format(rows)); assert.match(format(rows), /come from the predeploy step/);
  rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, fetchImpl: fakeApi(st([])) }); assert.match(format(rows), /AWS_PROVISION_ROLE_ARN is not set[\s\S]*provision-aws\.mjs --bootstrap/);
  writeFileSync(join(d, 'deploy/deploy.conf'), 'DEPLOY=yes\nPROVISION=no\n');
  rows = await liveCheck({ root: d, repo: 'o/r', token: TOKEN, fetchImpl: fakeApi(st([])) }); assert.match(format(rows), /AWS_ROLE_ARN is not set/); assert.match(format(rows), /APP_URL is not set/); assert.ok(!/AWS_PROVISION_ROLE_ARN/.test(format(rows)));
});
