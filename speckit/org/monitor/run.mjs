#!/usr/bin/env node
// The SDLC monitor: a shared, model-free program (not an agent). Node 20, no dependencies (drivers for kafka and db are optional, see package.json).
//   node run.mjs run       --env <name> [--config .specify/monitor.yml] [--out monitor-out] [--check <name>] [--dry-run] [--strict]
//   node run.mjs heartbeat [--config ...] [--out ...]      raise an issue if the monitor itself has stopped
//   node run.mjs validate  [--config ...]                  check monitor.yml
//   node run.mjs apply --verdict approve [--proposals <file>] [--check-only]   add approved check proposals to monitor.yml
// Environment: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL (Actions sets it; GitHub Enterprise Server differs), GITHUB_RUN_ID, GITHUB_SERVER_URL (set by Actions), AGENT_ENABLED=false (kill switch),
// MONITOR_VERIFY_SHA (verify-fix mode after a deploy), and per-environment secrets MONITOR_BASE_URL, MONITOR_KAFKA_BROKERS, MONITOR_MQ_*, MONITOR_DB_URL.
import { realpathSync as __rp } from 'node:fs';   // compare real paths: a project under a symlink (macOS /tmp) still runs
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig, validate, normalise } from './lib/config.mjs';
import { parse } from './lib/yaml.mjs';
import { createGithub } from './lib/github.mjs';
import { reportOutcomes, heartbeat } from './lib/report.mjs';
import { redact, redactEvidence } from './lib/redact.mjs';
import { ProbeError } from './probes/common.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVERS = { kafka: 'kafkajs', db: 'pg' };

async function loadProbe(name) { return import(pathToFileURL(join(HERE, 'probes', `${name}.mjs`)).href); }
async function loadDrivers(checks) {
  const d = {};
  for (const n of new Set(checks.map((c) => DRIVERS[c.probe]).filter(Boolean))) { try { d[n] = await import(n); d[n] = d[n].default && !d[n].Kafka && !d[n].Client ? d[n].default : d[n]; } catch { /* the probe reports it */ } }
  return d;
}
function withTimeout(p, ms, what) {
  let t;
  const timeout = new Promise((_, no) => { t = setTimeout(() => no(new ProbeError(`${what} timed out after ${ms / 1000}s`)), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

export async function runChecks({ config, env, ctx, only, timeoutMs = 45000 }) {
  const outcomes = [];
  for (const check of config.checks.filter((c) => c.environments.includes(env) && (!only || c.name === only))) {
    const base = { check: check.name, probe: check.probe, severity: check.severity, category: check.category };
    if (check.source === 'native') { outcomes.push({ ...base, status: 'native', results: [], note: 'measured by the cloud provider (see adapters/NATIVE.md); not run here' }); continue; }
    try {
      const probe = await loadProbe(check.probe);
      const results = await withTimeout(probe.run(check, ctx), timeoutMs, `probe ${check.name}`);
      const clean = results.map((r) => ({ name: r.name, value: r.value ?? null, unit: r.unit, ok: !!r.ok, evidence: redactEvidence(r.evidence) }));
      outcomes.push({ ...base, status: clean.every((r) => r.ok) ? 'ok' : 'tripped', results: clean });
    } catch (e) {
      outcomes.push({ ...base, status: 'probe_failed', results: [], error: redact(e instanceof ProbeError ? e.message : `${e.name}: ${e.message}`, 300) });
    }
  }
  return outcomes;
}

function audit(out, rec) { mkdirSync(out, { recursive: true }); appendFileSync(join(out, 'audit.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), ...rec })}\n`); }
const summary = (o) => (o.status === 'probe_failed' ? `PROBE FAILED ${o.check}: ${o.error}` : o.status === 'native' ? `NATIVE ${o.check}` : o.results.map((r) => `${r.ok ? 'OK     ' : 'TRIPPED'} ${r.name} ${r.value ?? 'n/a'} ${r.unit}`).join('\n') || `OK ${o.check}`);

export async function main(argv = process.argv.slice(2), env = process.env, io = { log: console.log, err: console.error }) {
  const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'run';
  const a = argv.slice(cmd === argv[0] ? 1 : 0);
  const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const file = opt('--config', '.specify/monitor.yml'); const out = opt('--out', 'monitor-out');
  const runId = env.GITHUB_RUN_ID || `local-${Date.now()}`;
  const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : '';
  const killed = String(env.AGENT_ENABLED ?? '').toLowerCase() === 'false';
  if (cmd === 'validate') { try { loadConfig(file); io.log(`${file}: ok`); return 0; } catch (e) { io.err(e.message); return 2; } }
  if (cmd === 'apply') return apply({ file, a, opt, io });
  if (killed && (cmd === 'run' || cmd === 'heartbeat')) { audit(out, { run_id: runId, command: cmd, kill_switch: true, actions: [], note: 'AGENT_ENABLED=false: nothing was checked or reported' }); io.log('AGENT_ENABLED=false: the monitor is paused. Nothing was checked.'); return 0; }
  let config; try { config = loadConfig(file); } catch (e) { io.err(e.message); return 2; }
  let gh = null;
  if (env.GITHUB_TOKEN && env.GITHUB_REPOSITORY && !a.includes('--dry-run')) gh = createGithub({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  if (cmd === 'heartbeat') {
    if (!gh) { io.err('heartbeat needs GITHUB_TOKEN and GITHUB_REPOSITORY'); return 2; }
    try { const r = await heartbeat({ config, gh, runUrl }); audit(out, { run_id: runId, command: 'heartbeat', ...r }); io.log(`heartbeat: ${r.stopped ? 'monitor stopped' : 'monitor running'} (${r.ageMin ?? 'never'} min since last success) -> ${r.action}`); return 0; }
    catch (e) { audit(out, { run_id: runId, command: 'heartbeat', error: redact(e.message) }); io.err(redact(e.message)); return 1; }
  }
  if (cmd !== 'run') { io.err('usage: node run.mjs run|heartbeat|validate|apply'); return 2; }
  const envName = opt('--env');
  if (!envName || !config.environments[envName]) { io.err(`--env must be one of: ${Object.keys(config.environments).join(', ')}`); return 2; }
  const drivers = await loadDrivers(config.checks.filter((c) => c.environments.includes(envName)));
  const ctx = { env: envName, getenv: (n) => env[n], fetch: globalThis.fetch, now: () => Date.now(), github: gh, drivers, timeoutMs: 15000 };
  const outcomes = await runChecks({ config, env: envName, ctx, only: opt('--check') });
  for (const o of outcomes) io.log(summary(o));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'observations.json'), JSON.stringify({ time: new Date().toISOString(), app: config.app, env: envName, results: outcomes.flatMap((o) => o.results.map((r) => ({ check: o.check, name: r.name, value: r.value, unit: r.unit, ok: r.ok }))) }, null, 1));
  let actions = []; let failed = false;
  try { actions = await reportOutcomes({ config, env: envName, outcomes, gh, runId, runUrl, verifySha: env.MONITOR_VERIFY_SHA }); }
  catch (e) { failed = true; actions = [{ action: 'report-failed', reason: redact(e.message) }]; io.err(`could not report to GitHub: ${redact(e.message)}`); }
  audit(out, { run_id: runId, command: 'run', env: envName, kill_switch: false, verify_sha: env.MONITOR_VERIFY_SHA || undefined, dry_run: !gh || undefined,
    checks: outcomes.map((o) => ({ check: o.check, status: o.status, ...(o.status === 'probe_failed' ? { error: o.error } : {}) })), actions });
  for (const x of actions) io.log(`action: ${x.action}${x.check ? ` ${x.check}` : ''}${x.reason ? ` (${x.reason})` : ''}${x.issue ? ` #${x.issue}` : ''}`);
  if (!actions.length) io.log('action: none');
  if (failed) return 1;
  return a.includes('--strict') && outcomes.some((o) => o.status === 'tripped' || o.status === 'probe_failed') ? 1 : 0;
}

// ---- apply approved check proposals (the monitor gate) ----
export function applyProposals({ configText, proposalsText }) {
  const lines = proposalsText.split('\n'); const i = lines.findIndex((l) => /^checks:\s*$/.test(l));
  if (i < 0) return { skipped: 'the proposals file has no "checks:" list' };
  const block = lines.slice(i + 1).join('\n').replace(/\s+$/, '');
  const props = parse(`checks:\n${block}\n`).checks || [];
  if (!props.length) return { skipped: 'no proposed checks' };
  const cur = parse(configText);
  const topKeys = configText.split('\n').filter((l) => /^[A-Za-z_]+:/.test(l)).map((l) => l.split(':')[0]);
  if (topKeys.at(-1) !== 'checks') throw new Error('"checks:" must be the last section of monitor.yml for the automatic merge; add the proposed checks by hand');
  const have = new Set((cur.checks || []).map((c) => c.name));
  const dup = props.filter((c) => have.has(c.name)).map((c) => c.name);
  if (dup.length) throw new Error(`these checks already exist and are never overwritten: ${dup.join(', ')}`);
  if (redact(block, 1e9) !== block.replace(/\s+/g, ' ').trim()) throw new Error('a proposed check looks like it contains a secret, token or personal data; connection details belong in secrets');
  const merged = `${configText.replace(/\s+$/, '')}\n${block.replace(/^(?=\S)/gm, '  ')}\n`;
  const check = parse(merged); const { errors } = validate(check);
  if (errors.length) throw new Error(`the merged monitor.yml would be invalid:\n  - ${errors.join('\n  - ')}`);
  return { merged, added: props.map((c) => c.name) };
}
function apply({ file, a, opt, io }) {
  const verdict = opt('--verdict', '');
  if (verdict !== 'approve') { io.log(`Monitor: verdict is "${verdict || 'empty'}", nothing applied.`); return 0; }
  let pf = opt('--proposals');
  if (!pf) { try { const f = JSON.parse(readFileSync('.specify/feature.json', 'utf8')).feature_directory; pf = join(f, 'monitor-proposals.yml'); } catch { io.err('No active feature and no --proposals file.'); return 2; } }
  if (!existsSync(pf)) { io.log('Monitor: no monitor-proposals.yml for this feature, nothing applied.'); return 0; }
  if (!existsSync(file)) { io.log('Monitor: this project has no .specify/monitor.yml, nothing applied.'); return 0; }
  try {
    const r = applyProposals({ configText: readFileSync(file, 'utf8'), proposalsText: readFileSync(pf, 'utf8') });
    if (r.skipped) { io.log(`Monitor: ${r.skipped}.`); return 0; }
    if (a.includes('--check-only')) { io.log(`Monitor proposals are valid: ${r.added.join(', ')} would be added.`); return 0; }
    writeFileSync(file, r.merged); io.log(`Monitor: added ${r.added.length} check(s) to ${file}: ${r.added.join(', ')}. Rerun install.sh (or the monitor generator) so .github/workflows/monitor.yml knows any new secrets, and add those secrets to the environments.`); return 0;
  } catch (e) { io.err(`Monitor: ${e.message}`); return 1; }
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) main().then((c) => process.exit(c), (e) => { console.error(redact(e.stack || e.message)); process.exit(1); });
