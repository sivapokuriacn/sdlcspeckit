#!/usr/bin/env node
// Installs the monitor into a project (used by install.sh; also importable for tests). Node 20, no dependencies.
//   node generate.mjs <project>
// Writes: .specify/extensions/monitor/ (the runner, probes, adapters; refreshed every run, it is framework code),
//         .specify/monitor.yml (a starter, only if missing: it is yours after that),
//         .github/workflows/monitor.yml (regenerated while its "sdlc-generated" marker line is there), .specify/sdlc-monitor, .gitignore lines.
// Nothing is committed or pushed, and no secret is written anywhere.
import { realpathSync as __rp } from 'node:fs';   // compare real paths: a project under a symlink (macOS /tmp) still runs
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from './lib/yaml.mjs';
import { loadConfig } from './lib/config.mjs';
import { workflow, MARKER, neededSecrets, needsDrivers } from './adapters/github-actions/workflow.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export function starter(project) {
  const java = ['pom.xml', 'build.gradle', 'build.gradle.kts'].some((f) => existsSync(join(project, f)));
  const ci = existsSync(join(project, '.github', 'workflows', 'ci.yml'));
  const app = basename(resolve(project)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  return `# The SDLC monitor. Commit this file. A shared, model-free runner (.specify/extensions/monitor/run.mjs) reads it.
# NO connection details, tokens or passwords belong here: each environment keeps them as secrets of the GitHub environment
# with the same name (MONITOR_BASE_URL, MONITOR_KAFKA_BROKERS, MONITOR_MQ_URL/USER/PASSWORD, MONITOR_DB_URL). Use read-only accounts.
# Probes: http, ci, kafka, mq (RabbitMQ), db (Postgres). Kafka and db need: cd .specify/extensions/monitor && npm ci --ignore-scripts
# Pause everything with the repository variable AGENT_ENABLED=false. Validate with: node .specify/extensions/monitor/run.mjs validate
app: ${app}
schedule: "*/15 * * * *"
heartbeat:
  schedule: "23 * * * *"
  max_age_minutes: 60
limits:
  max_issues_per_day: 5
  cooldown_minutes: 60
  max_open_issues: 10
  auto_close: false
environments:
  dev: {}
  production: {}
checks:
  - name: health
    probe: http
    path: ${java ? '/actuator/health' : '/health'}
    expect_status: 200
    expect_body: UP
    max_latency_ms: 1000
    tls_min_days: 14
    severity: high
${ci ? `  - name: ci-main
    probe: ci
    workflow: ci.yml
    branch: main
    window_runs: 5
    max_failures: 0
    severity: medium
` : ''}`;
}
export function install(project) {
  const res = { files: [] };
  const dest = join(project, '.specify', 'extensions', 'monitor');
  mkdirSync(dest, { recursive: true });
  cpSync(HERE, dest, { recursive: true, filter: (src) => !/(^|[\\/])(node_modules|generate\.mjs)$/.test(src) });
  res.files.push('.specify/extensions/monitor/');
  const cfgFile = join(project, '.specify', 'monitor.yml');
  if (!existsSync(cfgFile)) { writeFileSync(cfgFile, starter(project)); res.files.push('.specify/monitor.yml'); } else {
    res.configKept = true;
    // Older starters named the second environment "prod"; the Deploy workflow's is "production". Rename only the untouched starter line, never a customised one.
    const cur = readFileSync(cfgFile, 'utf8');
    if (/^environments:\s*\n\s+dev: \{\}\s*\n\s+prod: \{\}[ \t]*$/m.test(cur) && !/^\s+production:/m.test(cur)) { writeFileSync(cfgFile, cur.replace(/^(\s+)prod: \{\}[ \t]*$/m, '$1production: {}')); res.migrated = 'environment prod renamed to production'; }
  }
  let config; try { config = loadConfig(cfgFile); } catch (e) { res.error = e.message; return res; }
  const wf = join(project, '.github', 'workflows', 'monitor.yml');
  if (existsSync(wf) && !readFileSync(wf, 'utf8').startsWith(MARKER)) res.workflowKept = true;
  else { mkdirSync(dirname(wf), { recursive: true }); writeFileSync(wf, workflow(config)); res.files.push('.github/workflows/monitor.yml'); }
  writeFileSync(join(project, '.specify', 'sdlc-monitor'), 'enabled=yes\n');
  const gi = join(project, '.gitignore'); const cur = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  if (!cur.includes('sdlc: monitor')) writeFileSync(gi, `${cur}\n# sdlc: monitor (local runs and installed drivers)\nmonitor-out/\n.specify/extensions/monitor/node_modules/\n`);
  res.secrets = neededSecrets(config); res.drivers = needsDrivers(config);
  return res;
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const project = process.argv[2];
  if (!project) { console.error('usage: node generate.mjs <project>'); process.exit(2); }
  const r = install(project);
  if (r.error) { console.error(`Monitor files copied, but the workflow was not written: ${r.error}`); process.exit(1); }
  console.log(`Monitor: wrote ${r.files.join(', ')}${r.configKept ? ' (kept your .specify/monitor.yml)' : ''}`);
  if (r.migrated) console.log(`  .specify/monitor.yml: ${r.migrated} (the Deploy workflow's environment is production). Commit the change.`);
  if (r.workflowKept) console.log('  .github/workflows/monitor.yml was taken over (no sdlc-generated marker): left alone.');
  if (r.secrets.length) console.log(`  Per-environment secrets to set in each GitHub environment: ${r.secrets.join(', ')}`);
  if (r.drivers) console.log('  Kafka or database checks need drivers: cd .specify/extensions/monitor && npm ci --ignore-scripts (the workflow does this itself).');
}
