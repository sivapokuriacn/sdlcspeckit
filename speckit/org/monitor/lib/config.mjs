// Reads and validates .specify/monitor.yml. Unknown keys are errors (a typo must not silently disable a check).
// Connection details are NEVER in this file: each probe reads them from environment variables (per-environment secrets).
import { readFileSync } from 'node:fs';
import { parse } from './yaml.mjs';
import { checkReadOnlySql } from './sql.mjs';

const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const SEV = ['low', 'medium', 'high', 'critical'];
export const PROBE_KEYS = {
  http: ['path', 'expect_status', 'expect_body', 'max_latency_ms', 'tls_min_days', 'max_redirects'],
  ci: ['workflow', 'branch', 'window_runs', 'max_failures'],
  kafka: ['group', 'topics', 'max_lag', 'dlq_topic', 'max_dlq_messages'],
  mq: ['provider', 'queue', 'vhost', 'max_depth', 'max_oldest_age_seconds', 'dlq', 'max_dlq_depth', 'max_redeliveries'],
  db: ['provider', 'queries', 'max_latency_ms', 'max_pool_use_pct', 'max_replication_lag_seconds', 'max_blocked'],
};
export const DEFAULT_CATEGORY = { http: 'availability', ci: 'build', kafka: 'messaging', mq: 'messaging', db: 'data' };
const COMMON = ['name', 'probe', 'environments', 'severity', 'category', 'source', 'description'];
const TOP = ['app', 'schedule', 'heartbeat', 'limits', 'environments', 'checks', 'github'];
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isCron = (s) => typeof s === 'string' && s.trim().split(/\s+/).length === 5;

export function validate(cfg) {
  const e = [];
  if (!isObj(cfg)) return { errors: ['monitor.yml is empty or not a map'] };
  for (const k of Object.keys(cfg)) if (!TOP.includes(k)) e.push(`unknown top-level key "${k}" (allowed: ${TOP.join(', ')})`);
  if (typeof cfg.app !== 'string' || !cfg.app) e.push('app: a name is required');
  if (cfg.schedule !== undefined && !isCron(cfg.schedule)) e.push('schedule: a 5-field cron expression, for example "*/15 * * * *"');
  const hb = cfg.heartbeat ?? {};
  if (!isObj(hb)) e.push('heartbeat must be a map'); else {
    for (const k of Object.keys(hb)) if (!['schedule', 'max_age_minutes'].includes(k)) e.push(`heartbeat: unknown key "${k}"`);
    if (hb.schedule !== undefined && !isCron(hb.schedule)) e.push('heartbeat.schedule: a 5-field cron expression');
    if (hb.max_age_minutes !== undefined && !(Number.isInteger(hb.max_age_minutes) && hb.max_age_minutes > 0)) e.push('heartbeat.max_age_minutes must be a positive whole number');
  }
  const lim = cfg.limits ?? {};
  if (!isObj(lim)) e.push('limits must be a map'); else for (const [k, v] of Object.entries(lim)) {
    if (!['max_issues_per_day', 'cooldown_minutes', 'max_open_issues', 'auto_close'].includes(k)) e.push(`limits: unknown key "${k}"`);
    else if (k === 'auto_close' ? typeof v !== 'boolean' : !(Number.isInteger(v) && v >= 0)) e.push(`limits.${k} must be ${k === 'auto_close' ? 'true or false' : 'a whole number >= 0'}`);
  }
  const envs = cfg.environments;
  if (!isObj(envs) || !Object.keys(envs).length) e.push('environments: at least one (for example dev, production: the same names as the Deploy workflow environments)');
  else for (const [n, v] of Object.entries(envs)) {
    if (!NAME.test(n)) e.push(`environments.${n}: use lowercase letters, digits and dashes`);
    if (v !== null && !isObj(v)) { e.push(`environments.${n} must be a map (or empty)`); continue; }
    for (const [k, x] of Object.entries(v ?? {})) {
      if (k !== 'runner_labels') e.push(`environments.${n}: unknown key "${k}" (connection details come from secrets, not this file)`);
      else if (!Array.isArray(x) || !x.every((y) => typeof y === 'string' && y)) e.push(`environments.${n}.runner_labels must be a list of labels`);
    }
  }
  if (!Array.isArray(cfg.checks) || !cfg.checks.length) e.push('checks: at least one check');
  else {
    const seen = new Set();
    cfg.checks.forEach((c, i) => {
      const at = `checks[${i}]${isObj(c) && c.name ? ` "${c.name}"` : ''}`;
      if (!isObj(c)) { e.push(`${at} must be a map`); return; }
      if (!NAME.test(c.name ?? '')) e.push(`${at}: name must be lowercase letters, digits and dashes`);
      else if (seen.has(c.name)) e.push(`${at}: duplicate name`); else seen.add(c.name);
      if (!PROBE_KEYS[c.probe]) { e.push(`${at}: probe must be one of ${Object.keys(PROBE_KEYS).join(', ')}`); return; }
      for (const k of Object.keys(c)) if (!COMMON.includes(k) && !PROBE_KEYS[c.probe].includes(k)) e.push(`${at}: unknown key "${k}" for probe ${c.probe}`);
      if (c.severity !== undefined && !SEV.includes(c.severity)) e.push(`${at}: severity must be ${SEV.join('|')}`);
      if (c.source !== undefined && !['runtime', 'native'].includes(c.source)) e.push(`${at}: source must be runtime or native`);
      if (c.environments !== undefined) {
        if (!Array.isArray(c.environments) || !c.environments.length) e.push(`${at}: environments must be a non-empty list`);
        else for (const x of c.environments) if (!isObj(envs) || !(x in envs)) e.push(`${at}: unknown environment "${x}"`);
      }
      const num = (k) => { if (c[k] !== undefined && !(typeof c[k] === 'number' && c[k] >= 0)) e.push(`${at}: ${k} must be a number >= 0`); };
      switch (c.probe) {
        case 'http':
          if (typeof c.path !== 'string' || !c.path.startsWith('/')) e.push(`${at}: path must start with /`);
          ['expect_status', 'max_latency_ms', 'tls_min_days'].forEach(num);
          if (c.max_redirects !== undefined && !(Number.isInteger(c.max_redirects) && c.max_redirects >= 0 && c.max_redirects <= 5)) e.push(`${at}: max_redirects must be a whole number from 0 to 5`); break;
        case 'ci':
          if (typeof c.workflow !== 'string' || !/^[\w.-]+\.ya?ml$/.test(c.workflow)) e.push(`${at}: workflow must be a workflow file name, for example ci.yml`);
          ['window_runs', 'max_failures'].forEach(num); break;
        case 'kafka':
          if (typeof c.group !== 'string' && c.max_lag !== undefined) e.push(`${at}: max_lag needs a consumer group`);
          if (c.topics !== undefined && !(Array.isArray(c.topics) && c.topics.every((t) => typeof t === 'string'))) e.push(`${at}: topics must be a list of topic names`);
          ['max_lag', 'max_dlq_messages'].forEach(num); break;
        case 'mq':
          if (c.provider !== undefined && c.provider !== 'rabbitmq') e.push(`${at}: provider "${c.provider}" is specified but not implemented (rabbitmq is)`);
          if (typeof c.queue !== 'string') e.push(`${at}: queue is required`);
          ['max_depth', 'max_oldest_age_seconds', 'max_dlq_depth', 'max_redeliveries'].forEach(num); break;
        case 'db':
          if (c.provider !== undefined && c.provider !== 'postgres') e.push(`${at}: provider "${c.provider}" is specified but not implemented (postgres is)`);
          ['max_latency_ms', 'max_pool_use_pct', 'max_replication_lag_seconds', 'max_blocked'].forEach(num);
          if (c.queries !== undefined) {
            if (!Array.isArray(c.queries)) e.push(`${at}: queries must be a list`);
            else c.queries.forEach((q, j) => {
              if (!isObj(q) || !NAME.test(q.name ?? '') || typeof q.sql !== 'string') { e.push(`${at}.queries[${j}]: needs a name and sql`); return; }
              for (const k of Object.keys(q)) if (!['name', 'sql', 'max', 'min'].includes(k)) e.push(`${at}.queries[${j}]: unknown key "${k}"`);
              const bad = checkReadOnlySql(q.sql); if (bad) e.push(`${at}.queries[${j}] "${q.name}": ${bad}`);
            });
          }
      }
    });
  }
  return { errors: e };
}
export function normalise(cfg) {
  const c = structuredClone(cfg);
  c.schedule ??= '*/15 * * * *';
  c.heartbeat = { schedule: '23 * * * *', max_age_minutes: 60, ...(c.heartbeat || {}) };
  c.limits = { max_issues_per_day: 5, cooldown_minutes: 60, max_open_issues: 10, auto_close: false, ...(c.limits || {}) };
  c.github = c.github || {};
  for (const k of Object.keys(c.environments)) c.environments[k] ??= {};
  for (const ch of c.checks) { ch.severity ??= 'medium'; ch.category ??= DEFAULT_CATEGORY[ch.probe]; ch.source ??= 'runtime'; ch.environments ??= Object.keys(c.environments); }
  return c;
}
export function loadConfig(file) {
  const cfg = parse(readFileSync(file, 'utf8'));
  const { errors } = validate(cfg);
  if (errors.length) { const err = new Error(`${file} is not valid:\n  - ${errors.join('\n  - ')}`); err.errors = errors; throw err; }
  return normalise(cfg);
}
// Secret/variable names a check needs, per environment (the environment holds the values; the names are the same in every environment).
export const SECRETS = {
  http: () => ['MONITOR_BASE_URL'], ci: () => [], kafka: () => ['MONITOR_KAFKA_BROKERS'], mq: () => ['MONITOR_MQ_URL', 'MONITOR_MQ_USER', 'MONITOR_MQ_PASSWORD'], db: () => ['MONITOR_DB_URL'],
};
