#!/usr/bin/env node
// Is this project ready for a real (non-simulated) run of deploy, monitor and agent? Node 20, no dependencies. Reads only; changes nothing.
//   node .specify/extensions/sdlc/live-check.mjs [--offline] [--repo owner/name]
// Local checks always run. GitHub checks need GITHUB_TOKEN (or GH_TOKEN) with read access to the repository; secrets, environments and Actions
// settings need admin read, and a 403 is reported as UNVERIFIED, never as ok. Only secret NAMES are read, never values. The token is never printed.
// Exit 1 if anything is MISSING.
import { realpathSync as __rp, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// required variables (no default); the generated workflow falls back to the app name (or us-east-1 for the region) for the optional ones
const VARS = { aws: ['AWS_ROLE_ARN'], azure: ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'AZURE_SUBSCRIPTION_ID', 'AZURE_RESOURCE_GROUP', 'ACR_NAME'] };
const DEFAULTED = { aws: ['AWS_REGION (us-east-1)', 'ECR_REPOSITORY (app name)', 'ECS_CLUSTER (app name-environment)', 'ECS_SERVICE (app name)'], azure: ['ACR_REPOSITORY (app name)', 'CONTAINER_APP (app name)'] };
export function repoFromRemote(url) { const m = String(url).trim().match(/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/); return m ? `${m[1]}/${m[2]}` : null; }
const kv = (t, k) => (t.match(new RegExp(`^${k}=(.*)$`, 'm')) || [])[1]?.trim();

export async function liveCheck({ root, repo, token, offline = false, fetchImpl = globalThis.fetch, api = 'https://api.github.com' }) {
  const rows = []; const add = (status, what, fix = '') => rows.push({ status, what, fix });
  const read = (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : null);
  // ---- local ----
  const dep = read('.specify/sdlc-deploy'); const clouds = (dep && kv(dep, 'clouds') || '').split(/[ ,]+/).map((s) => s.trim()).filter(Boolean);
  if (!clouds.length) add('MISSING', 'no cloud is chosen for deploy', 'rerun install.sh with --deploy aws (or azure)');
  else add('ok', `deploy targets: ${clouds.join(', ')}`);
  for (const f of ['.github/workflows/deploy.yml', '.github/workflows/monitor.yml', '.github/workflows/agent.yml', 'deploy/Dockerfile', 'deploy/deploy.conf']) {
    if (existsSync(join(root, f))) add('ok', `${f} exists`); else add('MISSING', `${f} is missing`, f.includes('deploy') ? 'rerun install.sh with --deploy aws' : f.includes('monitor') ? 'rerun install.sh with --monitor yes' : 'rerun install.sh with --agent yes');
  }
  const conf = read('deploy/deploy.conf') || ''; const provision = /^(auto|yes|no)$/.test(kv(conf, 'PROVISION') || '') ? kv(conf, 'PROVISION') : 'auto'; const predeploy = clouds.includes('aws') && provision !== 'no'; if (kv(conf, 'DEPLOY') === 'no') add('MISSING', 'deploy/deploy.conf says DEPLOY=no', 'node .specify/extensions/sdlc/deploy-config.mjs --deploy yes --targets aws --on-push yes');
  else if (kv(conf, 'ON_PUSH') !== 'yes') add('ok', 'ON_PUSH is not yes: a push builds only; start Deploy by hand or push a v* tag');
  let yaml = null; try { yaml = await import(pathToFileURL(join(root, '.specify/extensions/monitor/lib/yaml.mjs')).href); } catch { /* not installed */ }
  let agent = null; let monitor = null;
  if (yaml) { try { agent = yaml.parse(read('.specify/agent.yml') || ''); } catch (e) { add('MISSING', `.specify/agent.yml does not parse: ${e.message.slice(0, 80)}`); } try { monitor = yaml.parse(read('.specify/monitor.yml') || ''); } catch (e) { add('MISSING', `.specify/monitor.yml does not parse: ${e.message.slice(0, 80)}`); } }
  else add('UNVERIFIED', 'agent.yml and monitor.yml were not read', 'install the monitor (--monitor yes)');
  const approvers = agent?.approvals?.production || [];
  if (agent) { if (!approvers.length) add('MISSING', 'approvals.production in .specify/agent.yml names nobody', 'list the GitHub logins that approve production, e.g. [alice]'); else add('ok', `named production approvers: ${approvers.join(', ')}`); }
  const envs = monitor?.environments ? Object.keys(monitor.environments) : ['dev', 'production'];
  // environment names come from agent.yml (promotion.lower_environments / higher_environments), not from a fixed list
  const lower = agent?.promotion?.lower_environments || ['dev']; const higher = agent?.promotion?.higher_environments || ['production'];
  const deployEnvs = [...lower, ...higher]; const prodEnv = higher[0];
  for (const e of envs) if (clouds.length && !deployEnvs.includes(e)) add('MISSING', `monitor.yml environment "${e}" is not a deploy environment (${deployEnvs.join(', ')}): its secrets would live in a separate GitHub environment`, `rename it in .specify/monitor.yml (older installs used "prod")`);
  if (monitor && !read('.specify/monitor.yml').includes('probe: http')) add('MISSING', 'monitor.yml has no http check', 'add a health check');
  if (offline || !token) { add('UNVERIFIED', 'GitHub was not checked', offline ? '(--offline)' : 'set GITHUB_TOKEN (read access; admin read for secrets, environments and settings)'); return rows; }
  // ---- GitHub ----
  const call = async (path) => { const r = await fetchImpl(`${api}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'sdlc-live-check' }, signal: AbortSignal.timeout(20000) }); if (!r.ok) { const e = new Error(`${r.status}`); e.status = r.status; throw e; } return r.json(); };
  const tryCall = async (path, what, fix) => { try { return await call(path); } catch (e) { add(e.status === 404 ? 'MISSING' : 'UNVERIFIED', `${what}: GitHub answered ${e.status || e.message}${e.status === 403 || e.status === 401 ? ' (the token lacks the permission)' : ''}`, fix); return null; } };
  const r0 = await tryCall(`/repos/${repo}`, `repository ${repo}`, 'check the name and that the token can read it'); if (!r0) return rows;
  add('ok', `repository ${repo} is reachable${r0.private === false ? ' (PUBLIC: anyone could open an issue that wakes the agent; keep it private)' : ' (private)'}`);
  const envList = await tryCall(`/repos/${repo}/environments`, 'environments', 'create them in Settings > Environments'); const have = (envList?.environments || []).map((e) => e.name);
  const need = [...new Set([...deployEnvs.filter(() => clouds.length), ...envs])];
  for (const e of need) if (envList) add(have.includes(e) ? 'ok' : 'MISSING', `environment "${e}" ${have.includes(e) ? 'exists' : 'does not exist'}`, `Settings > Environments > New environment: ${e}`);
  if (have.includes(prodEnv) && clouds.length) {
    const e = await tryCall(`/repos/${repo}/environments/${prodEnv}`, `${prodEnv} protection`, 'needs a token with admin read access');
    if (e) { const rule = (e.protection_rules || []).find((x) => x.type === 'required_reviewers'); const logins = (rule?.reviewers || []).map((x) => x.reviewer?.login?.toLowerCase()).filter(Boolean);
      if (!logins.length) add('MISSING', `${prodEnv} has no named required reviewers: a deploy there would not wait for anyone`, `Settings > Environments > ${prodEnv} > Required reviewers`);
      else { const miss = approvers.filter((a) => !logins.includes(a.toLowerCase())); add(miss.length ? 'MISSING' : 'ok', miss.length ? `approvals.production names ${miss.join(', ')} who are not required reviewers of ${prodEnv}` : `${prodEnv} required reviewers: ${logins.join(', ')}`, 'make agent.yml and the environment name the same people'); } }
  }
  const names = (o, k) => (o?.[k] || []).map((x) => x.name);
  const repoVars = names(await tryCall(`/repos/${repo}/actions/variables?per_page=100`, 'repository variables', 'needs read access to Actions variables'), 'variables');
  const envVars = {}; for (const e of have) envVars[e] = names(await tryCall(`/repos/${repo}/environments/${e}/variables?per_page=100`, `variables of ${e}`, ''), 'variables');
  if (predeploy) { const ok = repoVars.includes('AWS_PROVISION_ROLE_ARN') || deployEnvs.filter((e) => have.includes(e)).every((e) => envVars[e]?.includes('AWS_PROVISION_ROLE_ARN')); add(ok ? 'ok' : 'MISSING', `AWS_PROVISION_ROLE_ARN ${ok ? 'is set' : 'is not set'} (the predeploy step creates the AWS resources with it; PROVISION=${provision})`, 'run once, with your own AWS login: node .specify/extensions/sdlc/provision-aws.mjs --bootstrap, then set the variable it prints (or set PROVISION=no if the app already runs in AWS)'); }
  for (const c of clouds) for (const v of (c === 'aws' && predeploy ? [] : VARS[c]) || []) { const where = deployEnvs.filter((e) => have.includes(e)); const ok = repoVars.includes(v) || (where.length && where.every((e) => envVars[e]?.includes(v))); add(ok ? 'ok' : 'MISSING', `${v} ${ok ? 'is set' : 'is not set (repository, or in every deploy environment)'}`, `Settings > Secrets and variables > Actions > Variables (see .specify/deploy-setup.md)`); }
  for (const c of clouds) add('ok', `optional variables with defaults, set them only to override: ${DEFAULTED[c].join(', ')}`);
  if (predeploy) add('ok', 'AWS_ROLE_ARN and APP_URL come from the predeploy step (set them only to override)');
  for (const e of deployEnvs.filter((x) => have.includes(x) && clouds.length && !predeploy)) { const ok = repoVars.includes('APP_URL') || envVars[e]?.includes('APP_URL'); add(ok ? 'ok' : 'MISSING', `APP_URL ${ok ? 'is set' : 'is not set'} for ${e} (the health check needs it)`, `set APP_URL in the ${e} environment`); }
  const repoSecrets = names(await tryCall(`/repos/${repo}/actions/secrets?per_page=100`, 'repository secrets (names only)', 'needs admin read access'), 'secrets');
  for (const s of ['ANTHROPIC_API_KEY', 'AGENT_GITHUB_TOKEN']) add(repoSecrets.includes(s) ? 'ok' : (s === 'AGENT_GITHUB_TOKEN' ? 'UNVERIFIED' : 'MISSING'), `secret ${s} ${repoSecrets.includes(s) ? 'is set' : 'is not set'}`, s === 'AGENT_GITHUB_TOKEN' ? 'optional but recommended: without it agent pull requests do not start CI' : 'the agent needs it to call the model');
  for (const e of envs.filter((x) => have.includes(x))) { const s = names(await tryCall(`/repos/${repo}/environments/${e}/secrets?per_page=100`, `secrets of ${e} (names only)`, ''), 'secrets'); const ok = s.includes('MONITOR_BASE_URL') || repoSecrets.includes('MONITOR_BASE_URL'); add(ok ? 'ok' : 'MISSING', `MONITOR_BASE_URL ${ok ? 'is set' : 'is not set'} for ${e}`, `add secret MONITOR_BASE_URL (the app's base URL) to the ${e} environment`); }
  const labels = (await tryCall(`/repos/${repo}/labels?per_page=100`, 'labels', '') || []).map((l) => l.name);
  for (const l of ['monitor', 'agent-request']) add(labels.includes(l) ? 'ok' : 'MISSING', `label "${l}" ${labels.includes(l) ? 'exists' : 'does not exist'}`, `create it (Issues > Labels): the agent wakes only on trigger labels`);
  const perm = await tryCall(`/repos/${repo}/actions/permissions/workflow`, 'Actions workflow permissions', 'needs admin read access');
  if (perm) add(perm.can_approve_pull_request_reviews ? 'ok' : 'MISSING', perm.can_approve_pull_request_reviews ? 'Actions may create pull requests' : 'Actions may not create pull requests (only matters if you rely on GITHUB_TOKEN instead of AGENT_GITHUB_TOKEN)', 'Settings > Actions > General > Workflow permissions > Allow GitHub Actions to create and approve pull requests');
  return rows;
}
export function format(rows) { const o = rows.map((r) => `${r.status.padEnd(10)} ${r.what}${r.status !== 'ok' && r.fix ? `\n${' '.repeat(11)}-> ${r.fix}` : ''}`); const c = (s) => rows.filter((r) => r.status === s).length; o.push('', `${c('ok')} ok, ${c('MISSING')} missing, ${c('UNVERIFIED')} unverified (UNVERIFIED means this check could not be made, not that it passed)`); return o.join('\n'); }
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2); const root = process.cwd();
  const remote = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout;
  const repo = (a.includes('--repo') ? a[a.indexOf('--repo') + 1] : null) || process.env.GITHUB_REPOSITORY || repoFromRemote(remote);
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const rows = await liveCheck({ root, repo, token, offline: a.includes('--offline') || !repo, api: process.env.GITHUB_API_URL || undefined });
  console.log(format(rows).split(token || '\u0000').join('[token]')); process.exit(rows.some((r) => r.status === 'MISSING') ? 1 : 0);
}
