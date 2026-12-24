import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';
import { parse, YamlError } from '../speckit/org/monitor/lib/yaml.mjs';
import { validate, normalise, loadConfig, SECRETS } from '../speckit/org/monitor/lib/config.mjs';
import { checkReadOnlySql } from '../speckit/org/monitor/lib/sql.mjs';
import { redact, redactEvidence } from '../speckit/org/monitor/lib/redact.mjs';
import { createGithub } from '../speckit/org/monitor/lib/github.mjs';
import { reportOutcomes, heartbeat, issueFor, fingerprint } from '../speckit/org/monitor/lib/report.mjs';
import { runChecks, main, applyProposals } from '../speckit/org/monitor/run.mjs';
import { ProbeError } from '../speckit/org/monitor/probes/common.mjs';
import * as httpProbe from '../speckit/org/monitor/probes/http.mjs';
import * as ciProbe from '../speckit/org/monitor/probes/ci.mjs';
import * as kafkaProbe from '../speckit/org/monitor/probes/kafka.mjs';
import * as mqProbe from '../speckit/org/monitor/probes/mq.mjs';
import * as dbProbe from '../speckit/org/monitor/probes/db.mjs';
import { workflow, neededSecrets } from '../speckit/org/monitor/adapters/github-actions/workflow.mjs';
import { install, starter } from '../speckit/org/monitor/generate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MON = join(ROOT, 'speckit/org/monitor');
const tmp = () => mkdtempSync(join(tmpdir(), 'mon-'));
const proj = (files = {}) => { const d = tmp(); for (const [f, c] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); } return d; };
const cfgOf = (text) => normalise(parse(text));
const BASE = `app: hello
environments:
  dev: {}
  prod:
    runner_labels: [self-hosted, linux, vpc]
checks:
  - name: health
    probe: http
    path: /actuator/health
    expect_status: 200
    expect_body: UP
    max_latency_ms: 1000
    severity: high
`;
const res = (status, body = '') => ({ status, ok: status < 400, text: async () => body, json: async () => JSON.parse(body) });
const ctxOf = (env, extra = {}) => ({ env: 'dev', getenv: (n) => env[n], fetch: async () => res(200, '{"status":"UP"}'), now: () => 1_700_000_000_000, drivers: {}, timeoutMs: 2000, ...extra });

// ---------- YAML, config, SQL, redaction ----------
test('yaml subset: maps, lists, list of maps, inline lists, quotes, comments, numbers, booleans', () => {
  const y = parse(`# c\napp: "my app" # trailing\nn: 5\nf: 0.5\nb: true\nz: ~\nl: [a, "b, c", 3]\ne: {}\nenvs:\n  dev: {}\nitems:\n  - name: a\n    k:\n      - 1\n      - 2\n  - name: b\nplain:\n- x\n- y\n`);
  assert.deepEqual(y, { app: 'my app', n: 5, f: 0.5, b: true, z: null, l: ['a', 'b, c', 3], e: {}, envs: { dev: {} }, items: [{ name: 'a', k: [1, 2] }, { name: 'b' }], plain: ['x', 'y'] });
  assert.deepEqual(parse(''), {});
});
test('yaml subset: unsupported or broken input is an error with a line number, not a silent guess', () => {
  for (const [t, re] of [['\ta: 1', /tabs/], ['a: 1\na: 2', /duplicate key "a"/], ['a: &x 1', /anchors/], ['a: |\n  x', /multi-line/], ['a: "oops', /double-quoted/], ['a: [1, 2', /unterminated/], ['a: 1\n   b: 2', /indentation/], ['just text', /expected "key: value"/]]) {
    assert.throws(() => parse(t), (e) => e instanceof YamlError && re.test(e.message) && /line \d+/.test(e.message), t);
  }
});
test('the generated starter monitor.yml is valid for Java and non-Java projects', () => {
  for (const files of [{ 'build.gradle': '', '.github/workflows/ci.yml': 'x' }, { 'package.json': '{}' }]) {
    const d = proj(files); writeFileSync(join(d, 'm.yml'), starter(d));
    const c = loadConfig(join(d, 'm.yml'));
    assert.equal(c.checks[0].path, files['build.gradle'] !== undefined ? '/actuator/health' : '/health');
    assert.equal(c.checks.some((x) => x.probe === 'ci'), files['.github/workflows/ci.yml'] !== undefined);
  }
});
test('config validation catches typos, unknown environments, connection details in the file, bad SQL and bad numbers', () => {
  const errs = (text) => validate(parse(text)).errors.join('\n');
  assert.equal(errs(BASE), '');
  assert.match(errs(BASE.replace('expect_status', 'expect_statuss')), /unknown key "expect_statuss"/);
  assert.match(errs(BASE.replace('severity: high', 'severity: urgent')), /severity must be/);
  assert.match(errs(BASE + '    environments: [staging]\n'), /unknown environment "staging"/);
  assert.match(errs(BASE.replace('  dev: {}', '  dev:\n    base_url: https://x.example.com')), /connection details come from secrets/);
  assert.match(errs(BASE.replace('/actuator/health', 'actuator')), /path must start with \//);
  assert.match(errs(BASE.replace('probe: http', 'probe: carrier-pigeon')), /probe must be one of/);
  assert.match(errs(BASE + '  - name: health\n    probe: http\n    path: /x\n'), /duplicate name/);
  assert.match(errs(BASE + '  - name: d\n    probe: db\n    queries:\n      - name: q\n        sql: "DELETE FROM t"\n'), /must start with SELECT/);
  assert.match(errs(BASE + '  - name: d\n    probe: db\n    provider: mysql\n'), /not implemented/);
  assert.match(errs(BASE + '  - name: m\n    probe: mq\n    provider: sqs\n    queue: q\n'), /not implemented/);
  assert.match(errs(BASE.replace('max_latency_ms: 1000', 'max_latency_ms: -1')), /number >= 0/);
  assert.match(errs('app: x\nenvironments: {}\nchecks: []\n'), /at least one/);
  assert.match(errs(BASE + 'stuff: 1\n'), /unknown top-level key/);
  const n = cfgOf(BASE); assert.equal(n.limits.max_issues_per_day, 5); assert.equal(n.checks[0].environments.length, 2); assert.equal(n.checks[0].category, 'availability');
});
test('read-only SQL: one SELECT or WITH only; writes, DDL, multiple statements, comments and dangerous functions are refused', () => {
  for (const ok of ['SELECT count(*) FROM orders', 'select 1;', "SELECT count(*) FROM orders WHERE status = 'insert'", 'WITH x AS (SELECT 1) SELECT count(*) FROM x', "SELECT count(*) FROM t WHERE note = 'drop table'"]) assert.equal(checkReadOnlySql(ok), null, ok);
  for (const bad of ['DELETE FROM t', 'UPDATE t SET a=1', 'INSERT INTO t VALUES (1)', 'DROP TABLE t', 'SELECT 1; SELECT 2', 'SELECT 1; DROP TABLE t', 'SELECT * INTO new_t FROM t', 'SELECT pg_sleep(100)', 'SELECT pg_terminate_backend(1)', 'SELECT 1 -- x', 'SELECT /* x */ 1', 'COPY t TO stdout', 'CALL proc()', 'SET ROLE admin', "SELECT lo_import('/etc/passwd')", '', '   ', 'EXPLAIN ANALYZE DELETE FROM t', 'WITH d AS (DELETE FROM t RETURNING 1) SELECT count(*) FROM d']) assert.notEqual(checkReadOnlySql(bad), null, bad);
  for (const q of Object.values(dbProbe.BUILTIN)) assert.equal(checkReadOnlySql(q), null, q);
});
test('redaction removes tokens, credentials, e-mails, long numbers and cuts long text', () => {
  const dirty = 'token github_pat_11ABCDEFGHIJKLMNOPQRSTUV key AKIAIOSFODNN7EXAMPLE password=hunter2xyz jane@example.com card 4111111111111111 postgres://user:pw@host/db Bearer abcdefghijklmnopqrstuvwx';
  const c = redact(dirty); for (const leak of ['github_pat_', 'AKIAIOSFODNN7', 'hunter2xyz', 'jane@', '4111111111111111', ':pw@', 'abcdefghijklmnopqrstuvwx']) assert.ok(!c.includes(leak), leak);
  assert.ok(redact('x'.repeat(1000)).length <= 301);
  const ev = redactEvidence({ n: 5, ok: true, error: 'password: Sup3rS3cret!', list: ['a@b.co', 3], nested: { t: 'Bearer abcdefghijklmnopqrstuvwxyz' } });
  assert.equal(ev.n, 5); assert.ok(!JSON.stringify(ev).includes('Sup3rS3cret') && !JSON.stringify(ev).includes('a@b.co') && !JSON.stringify(ev).includes('abcdefghijklmnopqrstuvwxyz'));
});

// ---------- probes ----------
test('http probe: status, latency, body check without keeping the body, tls days, and ProbeError vs app-down', async () => {
  const check = { name: 'health', path: '/actuator/health', expect_status: 200, expect_body: 'UP', max_latency_ms: 1000, tls_min_days: 14 };
  const calls = []; const f = async (u) => { calls.push(String(u)); return res(200, '{"status":"UP","secret":"do-not-keep"}'); };
  const ok = await httpProbe.run(check, ctxOf({ MONITOR_BASE_URL: 'https://app.example.com/' }, { fetch: f, tlsDays: async () => 40 }));
  assert.deepEqual(calls, ['https://app.example.com/actuator/health']);
  assert.deepEqual(ok.map((r) => [r.name, r.ok]), [['health.status', true], ['health.latency', true], ['health.body', true], ['health.tls_days', true]]);
  assert.ok(!JSON.stringify(ok).includes('do-not-keep'), 'the body is never kept');
  for (const r of ok) assert.deepEqual(Object.keys(r).sort(), ['evidence', 'name', 'ok', 'unit', 'value']);
  const bad = await httpProbe.run(check, ctxOf({ MONITOR_BASE_URL: 'https://app.example.com' }, { fetch: async () => res(503, 'down'), tlsDays: async () => 3 }));
  assert.deepEqual(bad.map((r) => r.ok), [false, true, false, false]);
  const refused = await httpProbe.run(check, ctxOf({ MONITOR_BASE_URL: 'http://localhost:1' }, { fetch: async () => { const e = new Error('f'); e.cause = { code: 'ECONNREFUSED' }; throw e; } }));
  assert.equal(refused[0].ok, false); assert.equal(refused[0].evidence.error, 'ECONNREFUSED');            // the app is down
  await assert.rejects(httpProbe.run(check, ctxOf({ MONITOR_BASE_URL: 'http://nope.invalid' }, { fetch: async () => { const e = new Error('f'); e.cause = { code: 'ENOTFOUND' }; throw e; } })), ProbeError);   // the probe is misconfigured
  await assert.rejects(httpProbe.run(check, ctxOf({})), /MONITOR_BASE_URL is not set/);
  await assert.rejects(httpProbe.run(check, ctxOf({ MONITOR_BASE_URL: 'ftp://x' })), /http or https/);
});
test('http probe against a real local server (real fetch, real latency)', async () => {
  const srv = http.createServer((q, r) => { if (q.url === '/slow') setTimeout(() => r.end('UP'), 150); else { r.statusCode = q.url === '/down' ? 500 : 200; r.end('{"status":"UP"}'); } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const c = (p, extra) => httpProbe.run({ name: 'h', path: p, expect_body: 'UP', ...extra }, ctxOf({ MONITOR_BASE_URL: base }, { fetch: globalThis.fetch }));
    assert.ok((await c('/ok')).every((r) => r.ok));
    assert.equal((await c('/down'))[0].ok, false);
    const slow = await c('/slow', { max_latency_ms: 50 }); assert.equal(slow.find((r) => r.name === 'h.latency').ok, false); assert.ok(slow.find((r) => r.name === 'h.latency').value >= 100);
  } finally { srv.close(); }
});
test('ci probe counts failed runs in the window and needs a GitHub token', async () => {
  const runs = [{ id: 3, run_number: 9, conclusion: 'success', html_url: 'u3' }, { id: 2, run_number: 8, conclusion: 'failure', html_url: 'u2' }, { id: 1, run_number: 7, conclusion: 'timed_out', html_url: 'u1' }];
  const gh = { listRuns: async (o) => { assert.equal(o.workflow, 'ci.yml'); assert.equal(o.branch, 'main'); assert.equal(o.status, 'completed'); return runs; } };
  const r = await ciProbe.run({ name: 'ci', workflow: 'ci.yml', window_runs: 5, max_failures: 1 }, ctxOf({}, { github: gh }));
  assert.equal(r[0].value, 2); assert.equal(r[0].ok, false); assert.equal(r[0].evidence.runs.length, 2);
  assert.equal((await ciProbe.run({ name: 'ci', workflow: 'ci.yml', max_failures: 2 }, ctxOf({}, { github: gh })))[0].ok, true);
  await assert.rejects(ciProbe.run({ name: 'ci', workflow: 'ci.yml' }, ctxOf({})), /needs GITHUB_TOKEN/);
});
function fakeKafka({ connectFails = false } = {}) {
  const log = [];
  class Kafka { constructor(o) { log.push(['new', o.brokers]); } admin() { return {
    connect: async () => { if (connectFails) { const e = new Error('x'); e.code = 'ECONNREFUSED'; throw e; } log.push(['connect']); },
    disconnect: async () => { log.push(['disconnect']); },
    fetchOffsets: async ({ groupId, topics }) => { log.push(['fetchOffsets', groupId]); return topics.map((t) => ({ topic: t, partitions: [{ partition: 0, offset: '90' }, { partition: 1, offset: '-1' }] })); },
    fetchTopicOffsets: async (t) => { log.push(['fetchTopicOffsets', t]); return t === 'orders.dlq' ? [{ partition: 0, low: '0', high: '7' }] : [{ partition: 0, low: '0', high: '100' }, { partition: 1, low: '10', high: '25' }]; },
  }; } }
  return { drivers: { kafkajs: { Kafka } }, log };
}
test('kafka probe: reachability, consumer lag and DLQ volume with describe-only calls', async () => {
  const k = fakeKafka();
  const r = await kafkaProbe.run({ name: 'k', group: 'g', topics: ['orders.v1'], max_lag: 20, dlq_topic: 'orders.dlq', max_dlq_messages: 5 }, ctxOf({ MONITOR_KAFKA_BROKERS: 'b1:9092, b2:9092' }, { drivers: k.drivers }));
  assert.deepEqual(r.map((x) => [x.name, x.value, x.ok]), [['k.broker', r[0].value, true], ['k.consumer_lag', 10 + 15, false], ['k.dlq_messages', 7, false]]);   // lag: (100-90) + (25-10, offset -1 -> low)
  assert.deepEqual(k.log.filter((l) => !['new'].includes(l[0])).map((l) => l[0]), ['connect', 'fetchOffsets', 'fetchTopicOffsets', 'fetchTopicOffsets', 'disconnect']);
  const down = await kafkaProbe.run({ name: 'k' }, ctxOf({ MONITOR_KAFKA_BROKERS: 'b:1' }, { drivers: fakeKafka({ connectFails: true }).drivers }));
  assert.equal(down[0].ok, false); assert.equal(down[0].evidence.error, 'ECONNREFUSED');
  await assert.rejects(kafkaProbe.run({ name: 'k' }, ctxOf({ MONITOR_KAFKA_BROKERS: 'b:1' })), /"kafkajs" package is not installed/);
});
test('rabbitmq probe against a fake management API: depth, oldest age, redeliveries, DLQ, auth and missing queue', async () => {
  const seen = [];
  const srv = http.createServer((q, r) => {
    seen.push([q.method, q.url, q.headers.authorization]);
    if (q.headers.authorization !== `Basic ${Buffer.from('mon:pw').toString('base64')}`) { r.statusCode = 401; return r.end('no'); }
    const queues = { orders: { messages: 12, head_message_timestamp: 1_700_000_000 - 90, message_stats: { redeliver: 3 } }, 'orders.dlq': { messages: 2 } };
    const name = decodeURIComponent(q.url.split('/').pop());
    if (q.method !== 'GET' || !queues[name]) { r.statusCode = 404; return r.end('{}'); }
    r.end(JSON.stringify(queues[name]));
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${srv.address().port}`;
  try {
    const env = { MONITOR_MQ_URL: url, MONITOR_MQ_USER: 'mon', MONITOR_MQ_PASSWORD: 'pw' };
    const r = await mqProbe.run({ name: 'q', queue: 'orders', max_depth: 10, max_oldest_age_seconds: 60, max_redeliveries: 5, dlq: 'orders.dlq', max_dlq_depth: 0 }, ctxOf(env, { fetch: globalThis.fetch }));
    assert.deepEqual(r.map((x) => [x.name, x.value, x.ok]), [['q.depth', 12, false], ['q.oldest_age', 90, false], ['q.redeliveries', 3, true], ['q.dlq_depth', 2, false]]);
    assert.ok(seen.every(([m]) => m === 'GET'), 'only reads: no publish, purge or get-messages');
    assert.ok(seen.every(([, u]) => !/\/get|\/purge|\/publish/.test(u)));
    await assert.rejects(mqProbe.run({ name: 'q', queue: 'nope' }, ctxOf(env, { fetch: globalThis.fetch })), /not found/);
    await assert.rejects(mqProbe.run({ name: 'q', queue: 'orders' }, ctxOf({ ...env, MONITOR_MQ_PASSWORD: 'bad' }, { fetch: globalThis.fetch })), /refused the monitor's credentials/);
    const none = await mqProbe.run({ name: 'q', queue: 'orders.dlq', max_oldest_age_seconds: 5 }, ctxOf(env, { fetch: globalThis.fetch })); assert.equal(none[1].value, null); assert.equal(none[1].ok, true);
  } finally { srv.close(); }
});
function fakePg(rowsFor, { failConnect = false } = {}) {
  const sent = [];
  class Client { constructor(o) { sent.push(['opts', o.statement_timeout, o.application_name]); } async connect() { if (failConnect) { const e = new Error('x'); e.code = 'ECONNREFUSED'; throw e; } } async end() { sent.push(['end']); }
    async query(sql) { sent.push(['q', sql]); if (/^(BEGIN|ROLLBACK)/.test(sql)) return { rows: [] }; return { rows: rowsFor(sql) }; } }
  return { drivers: { pg: { Client } }, sent };
}
test('db probe: read-only transaction, named queries returning one number, thresholds, rollback, no rows kept', async () => {
  const p = fakePg((sql) => (/orders/.test(sql) ? [{ c: '7' }] : /max_connections/.test(sql) ? [{ v: 55.5 }] : [{ v: 1 }]));
  const r = await dbProbe.run({ name: 'd', max_latency_ms: 5000, max_pool_use_pct: 50, queries: [{ name: 'stuck-orders', sql: "SELECT count(*) AS c FROM orders WHERE status = 'STUCK'", max: 5 }] }, ctxOf({ MONITOR_DB_URL: 'postgres://ro@h/db' }, { drivers: p.drivers }));
  assert.deepEqual(r.map((x) => [x.name, x.ok]), [['d.connect', true], ['d.query_latency', true], ['d.pool_use', false], ['d.stuck-orders', false]]);
  assert.equal(r[3].value, 7);
  const kinds = p.sent.map((s) => s[0] === 'q' ? s[1].split(' ')[0] : s[0]);
  assert.equal(kinds[1], 'BEGIN'); assert.equal(kinds.at(-2), 'ROLLBACK'); assert.equal(kinds.at(-1), 'end');
  assert.deepEqual(p.sent[0], ['opts', 5000, 'sdlc-monitor']);
  assert.ok(!JSON.stringify(r).includes('STUCK'), 'query text and rows are not in the results');
  const down = await dbProbe.run({ name: 'd' }, ctxOf({ MONITOR_DB_URL: 'x' }, { drivers: fakePg(() => [], { failConnect: true }).drivers })); assert.equal(down[0].ok, false);
  await assert.rejects(dbProbe.run({ name: 'd' }, ctxOf({ MONITOR_DB_URL: 'x' })), /"pg" package is not installed/);
});
test('db probe refuses a write at run time even if monitor.yml validation was bypassed, and refuses multi-row or non-numeric results', async () => {
  const run = (sql, rows) => dbProbe.run({ name: 'd', queries: [{ name: 'q', sql }] }, ctxOf({ MONITOR_DB_URL: 'x' }, { drivers: fakePg(() => rows).drivers }));
  await assert.rejects(run('DELETE FROM t', [{ v: 1 }]), /must start with SELECT/);
  await assert.rejects(run('SELECT id FROM t', [{ v: 1 }, { v: 2 }]), /exactly one row/);
  await assert.rejects(run('SELECT a, b FROM t', [{ a: 1, b: 2 }]), /one column/);
  await assert.rejects(run('SELECT name FROM t', [{ name: 'alice@example.com' }]), (e) => /must return a number/.test(e.message) && !e.message.includes('alice'));
});

// ---------- runner ----------
test('runChecks: ok, tripped, probe_failed (not an outage), native (not run) and a hung probe times out', async () => {
  const cfg = cfgOf(BASE + '  - name: lag\n    probe: kafka\n    group: g\n    topics: [t]\n    max_lag: 1\n  - name: db-native\n    probe: db\n    source: native\n    max_pool_use_pct: 80\n');
  const o = await runChecks({ config: cfg, env: 'dev', ctx: ctxOf({ MONITOR_BASE_URL: 'https://a.example.com' }) });
  assert.deepEqual(o.map((x) => [x.check, x.status]), [['health', 'ok'], ['lag', 'probe_failed'], ['db-native', 'native']]);
  assert.match(o[1].error, /"kafkajs" package is not installed/);
  const slow = await runChecks({ config: cfg, env: 'dev', only: 'health', ctx: ctxOf({ MONITOR_BASE_URL: 'https://a.example.com' }, { fetch: () => new Promise(() => {}) }), timeoutMs: 50 });
  assert.equal(slow[0].status, 'probe_failed'); assert.match(slow[0].error, /timed out/);
  const trip = await runChecks({ config: cfg, env: 'dev', only: 'health', ctx: ctxOf({ MONITOR_BASE_URL: 'https://a.example.com' }, { fetch: async () => res(500, 'x') }) });
  assert.equal(trip[0].status, 'tripped');
  assert.deepEqual((await runChecks({ config: cfg, env: 'prod', ctx: ctxOf({}) })).map((x) => x.check), ['health', 'lag', 'db-native'], 'checks default to every environment');
});

// ---------- reporting: dedupe, caps, cooldown, redaction ----------
function fakeGh(seed = []) {
  const issues = seed.map((i, n) => ({ number: n + 1, state: 'open', labels: [], created_at: new Date(0).toISOString(), updated_at: new Date(0).toISOString(), ...i })); const comments = []; let nextNo = issues.length + 1; let runs = [];
  return { issues, comments, setRuns: (r) => { runs = r; },
    async listIssues({ labels, state = 'open', since }) { return issues.filter((i) => (state === 'all' || i.state === state) && (!labels || i.labels.includes(labels)) && (!since || new Date(i.updated_at) >= new Date(since))); },
    async createIssue(b) { const i = { number: nextNo++, state: 'open', title: b.title, body: b.body, labels: b.labels, created_at: new Date(NOW).toISOString(), updated_at: new Date(NOW).toISOString() }; issues.push(i); return i; },
    async comment(n, body) { comments.push([n, body]); issues.find((i) => i.number === n).updated_at = new Date(NOW).toISOString(); },
    async close(n) { const i = issues.find((x) => x.number === n); i.state = 'closed'; i.closed_at = new Date(NOW).toISOString(); },
    async listRuns() { return runs; } };
}
const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const tripped = (check = 'health', extra = {}) => ({ check, probe: 'http', severity: 'high', category: 'availability', status: 'tripped', results: [{ name: `${check}.status`, value: 503, unit: 'code', ok: false, evidence: { expected: 200 } }], ...extra });
const rep = (gh, outcomes, o = {}) => reportOutcomes({ config: cfgOf(BASE), env: 'prod', outcomes, gh, runId: '42', runUrl: 'https://github.com/o/r/actions/runs/42', now: NOW, ...o });

test('a tripped check opens ONE labelled issue with evidence, severity, environment, correlation ID and suspected category', async () => {
  const gh = fakeGh(); const a = await rep(gh, [tripped()]);
  assert.deepEqual(a, [{ check: 'health', action: 'created', issue: 1 }]);
  const i = gh.issues[0];
  assert.deepEqual(i.labels, ['monitor', 'severity:high', 'env:prod', 'category:availability']);
  for (const s of ['**Environment:** prod', '**Severity:** high', '**Suspected category:** availability', 'monitor-42-prod-health', 'health.status', '503', 'actions/runs/42', 'AGENT_ENABLED']) assert.ok(i.body.includes(s), s);
  assert.match(i.body, /<!-- monitor:fp=[0-9a-f]{12} -->/);
});
test('the same trip is deduplicated: no second issue, and a comment only after the cooldown', async () => {
  const gh = fakeGh(); await rep(gh, [tripped()]);
  assert.equal((await rep(gh, [tripped()], { now: NOW + 5 * 60000 }))[0].action, 'skipped');
  assert.equal(gh.issues.length, 1); assert.equal(gh.comments.length, 0);
  assert.equal((await rep(gh, [tripped()], { now: NOW + 61 * 60000 }))[0].action, 'commented');
  assert.equal(gh.issues.length, 1); assert.equal(gh.comments.length, 1);
});
test('a failing probe is its own kind of issue, labelled probe-failure, and says the app state is unknown', async () => {
  const gh = fakeGh(); const out = { check: 'lag', probe: 'kafka', severity: 'medium', category: 'messaging', status: 'probe_failed', error: 'MONITOR_KAFKA_BROKERS is not set', results: [] };
  await rep(gh, [out]); const i = gh.issues[0];
  assert.deepEqual(i.labels, ['monitor', 'probe-failure', 'env:prod']); assert.match(i.title, /probe "lag" failed/);
  assert.match(i.body, /monitoring \(not an application outage\)/); assert.match(i.body, /nothing is known about the application/);
  await rep(gh, [tripped('lag', { probe: 'kafka' })]); assert.equal(gh.issues.length, 2, 'a real trip of the same check is a different issue');
});
test('caps and cooldown: daily cap, open-issue cap, and no re-raise right after a close', async () => {
  const cfg = cfgOf(BASE); cfg.limits.max_issues_per_day = 2;
  const gh = fakeGh(); const acts = await reportOutcomes({ config: cfg, env: 'prod', outcomes: [tripped('a'), tripped('b'), tripped('c')], gh, runId: '1', now: NOW });
  assert.deepEqual(acts.map((x) => x.action), ['created', 'created', 'skipped']); assert.match(acts[2].reason, /daily issue cap \(2\)/); assert.equal(gh.issues.length, 2);
  const cfg2 = cfgOf(BASE); cfg2.limits.max_open_issues = 1;
  const g2 = fakeGh(); const a2 = await reportOutcomes({ config: cfg2, env: 'prod', outcomes: [tripped('a'), tripped('b')], gh: g2, runId: '1', now: NOW }); assert.match(a2[1].reason, /open issue cap/);
  const g3 = fakeGh(); await rep(g3, [tripped()]); await g3.close(1);
  const a3 = await rep(g3, [tripped()], { now: NOW + 10 * 60000 }); assert.equal(a3[0].action, 'skipped'); assert.match(a3[0].reason, /cooldown after a recent close/);
  assert.equal((await rep(g3, [tripped()], { now: NOW + 120 * 60000 }))[0].action, 'created', 'after the cooldown it may be raised again');
});
test('recovery comments on the open issue and closes it only when auto_close is on; verify-fix reports after a deploy', async () => {
  const gh = fakeGh(); await rep(gh, [tripped()]);
  const ok = { check: 'health', probe: 'http', severity: 'high', category: 'availability', status: 'ok', results: [] };
  assert.deepEqual((await rep(gh, [ok], { now: NOW + 1000 })).map((x) => x.action), ['commented']); assert.equal(gh.issues[0].state, 'open'); assert.match(gh.comments[0][1], /Recovered/);
  const cfg = cfgOf(BASE); cfg.limits.auto_close = true;
  const a = await reportOutcomes({ config: cfg, env: 'prod', outcomes: [ok], gh, runId: '9', now: NOW + 2000, verifySha: 'abcdef1234567' });
  assert.equal(a[0].action, 'closed'); assert.equal(gh.issues[0].state, 'closed'); assert.match(gh.comments.at(-1)[1], /Verified fixed after deploy abcdef1/);
  const g2 = fakeGh(); await rep(g2, [tripped()]);
  const still = await rep(g2, [tripped()], { verifySha: 'abcdef1234567' }); assert.equal(still[0].action, 'commented'); assert.match(g2.comments[0][1], /Still failing after deploy abcdef1/);
});
test('issues never carry secrets or personal data, even when evidence or an error message contains them', async () => {
  const gh = fakeGh();
  const o = tripped('health', { results: [{ name: 'health.status', value: 500, unit: 'code', ok: false, evidence: redactEvidence({ error: 'password=hunter2xyz jane@example.com github_pat_11ABCDEFGHIJKLMNOPQRSTUV' }) }] });
  const pf = { check: 'p', probe: 'db', severity: 'low', category: 'data', status: 'probe_failed', error: 'x', results: [] }; pf.error = redact('connect to postgres://user:pw@db/app failed, Bearer abcdefghijklmnopqrstuvwx');
  await rep(gh, [o, pf]);
  for (const i of gh.issues) for (const leak of ['hunter2xyz', 'jane@example', 'github_pat_', ':pw@', 'abcdefghijklmnopqrstuvwx']) assert.ok(!i.body.includes(leak), leak);
});
test('dry run (no GitHub token) reports what it would do and touches nothing', async () => {
  const a = await rep(null, [tripped()]); assert.deepEqual(a, [{ check: 'health', action: 'dry-run', reason: 'no GitHub token: would raise or update an issue' }]);
});
test('heartbeat: raises an issue when no monitor run succeeded recently, once, and recovers', async () => {
  const cfg = cfgOf(BASE); const gh = fakeGh();
  gh.setRuns([{ created_at: new Date(NOW - 5 * 3600000).toISOString(), display_title: 'monitor' }, { created_at: new Date(NOW - 10 * 60000).toISOString(), display_title: 'heartbeat' }]);
  const r1 = await heartbeat({ config: cfg, gh, now: NOW }); assert.equal(r1.stopped, true); assert.equal(r1.action, 'created');
  assert.deepEqual(gh.issues[0].labels, ['monitor-heartbeat', 'monitor', 'severity:high']); assert.match(gh.issues[0].body, /NOT being watched/);
  assert.equal((await heartbeat({ config: cfg, gh, now: NOW })).action, 'skipped');
  gh.setRuns([{ created_at: new Date(NOW - 10 * 60000).toISOString(), display_title: 'monitor' }]);
  const r2 = await heartbeat({ config: cfg, gh, now: NOW }); assert.equal(r2.stopped, false); assert.equal(r2.action, 'commented');
  assert.equal((await heartbeat({ config: cfg, gh: fakeGh(), now: NOW })).stopped, true, 'no run at all counts as stopped');
});

// ---------- the real GitHub client against a local fake GitHub ----------
test('GitHub client: calls the right endpoints with the token only in the header, and scrubs it from errors', async () => {
  const TOKEN = 'ghs_TESTTOKENTESTTOKENTESTTOKENTEST12'; const seen = [];
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => { seen.push([q.method, q.url, q.headers.authorization, b]); if (q.url.includes('/fail')) { r.statusCode = 500; return r.end(`bad ${TOKEN}`); } r.setHeader('content-type', 'application/json'); r.end(q.method === 'GET' ? JSON.stringify(q.url.includes('/runs') ? { workflow_runs: [{ id: 1 }] } : [{ number: 1 }, { number: 2, pull_request: {} }]) : '{"number":5}'); }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const gh = createGithub({ token: TOKEN, repo: 'o/r', api: `http://127.0.0.1:${srv.address().port}` });
    assert.deepEqual((await gh.listIssues({ labels: 'monitor', state: 'open' })).map((i) => i.number), [1], 'pull requests are filtered out');
    await gh.createIssue({ title: 't', body: 'b', labels: ['monitor'] }); await gh.comment(5, 'hi'); await gh.close(5); assert.equal((await gh.listRuns({ workflow: 'monitor.yml', status: 'success' })).length, 1);
    assert.deepEqual(seen.map((s) => [s[0], s[1].split('?')[0]]), [['GET', '/repos/o/r/issues'], ['POST', '/repos/o/r/issues'], ['POST', '/repos/o/r/issues/5/comments'], ['PATCH', '/repos/o/r/issues/5'], ['GET', '/repos/o/r/actions/workflows/monitor.yml/runs']]);
    assert.ok(seen.every((s) => s[2] === `Bearer ${TOKEN}`)); assert.ok(seen.every((s) => !s[1].includes(TOKEN) && !s[3].includes(TOKEN)));
    assert.match(seen[0][1], /labels=monitor&state=open&per_page=100&page=1/);
    await assert.rejects(createGithub({ token: TOKEN, repo: 'o/r', api: `http://127.0.0.1:${srv.address().port}/fail` }).comment(1, 'x'), (e) => !e.message.includes(TOKEN) && /\[token\]/.test(e.message));
  } finally { srv.close(); }
  assert.throws(() => createGithub({ token: '', repo: 'o/r' }), /required/); assert.throws(() => createGithub({ token: 'x', repo: 'bad' }), /required/);
});

// ---------- main: kill switch, audit log, observations, dry run ----------
const run = async (d, args, env = {}) => { const out = []; const err = []; const code = await main(args, { ...env }, { log: (s) => out.push(s), err: (s) => err.push(s) }); return { code, out: out.join('\n'), err: err.join('\n') }; };
test('main: the kill switch stops everything but still writes an audit record', async () => {
  const d = proj({ 'm.yml': BASE }); let fetched = 0;
  const r = await run(d, ['run', '--env', 'dev', '--config', join(d, 'm.yml'), '--out', join(d, 'out')], { AGENT_ENABLED: 'false', MONITOR_BASE_URL: 'http://127.0.0.1:1' });
  assert.equal(r.code, 0); assert.match(r.out, /monitor is paused/);
  const rec = JSON.parse(readFileSync(join(d, 'out/audit.jsonl'), 'utf8').trim()); assert.equal(rec.kill_switch, true); assert.deepEqual(rec.actions, []); assert.equal(fetched, 0);
  assert.ok(!existsSync(join(d, 'out/observations.json')), 'nothing was checked');
  assert.equal((await run(d, ['heartbeat', '--config', join(d, 'm.yml'), '--out', join(d, 'out')], { AGENT_ENABLED: 'FALSE' })).code, 0);
});
test('main: a real run against a local server writes numbers-only observations and an audit line, even when nothing is wrong (dry run, no token)', async () => {
  const srv = http.createServer((q, r) => r.end('{"status":"UP","email":"jane@example.com"}')); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const d = proj({ 'm.yml': BASE }); const args = ['run', '--env', 'dev', '--config', join(d, 'm.yml'), '--out', join(d, 'out')];
    const r = await run(d, args, { MONITOR_BASE_URL: `http://127.0.0.1:${srv.address().port}` });
    assert.equal(r.code, 0); assert.match(r.out, /OK\s+health\.status 200 code/); assert.match(r.out, /action: none/);
    const obs = JSON.parse(readFileSync(join(d, 'out/observations.json'), 'utf8'));
    assert.deepEqual(Object.keys(obs.results[0]).sort(), ['check', 'name', 'ok', 'unit', 'value']); assert.ok(!JSON.stringify(obs).includes('jane@example.com'));
    const audit = readFileSync(join(d, 'out/audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse); assert.equal(audit.length, 1); assert.deepEqual(audit[0].checks, [{ check: 'health', status: 'ok' }]); assert.deepEqual(audit[0].actions, []);
    await run(d, args, { MONITOR_BASE_URL: 'http://127.0.0.1:1' });
    const a2 = readFileSync(join(d, 'out/audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse); assert.equal(a2.length, 2, 'every run is audited'); assert.equal(a2[1].checks[0].status, 'tripped'); assert.equal(a2[1].actions[0].action, 'dry-run');
    assert.equal((await run(d, [...args, '--strict'], { MONITOR_BASE_URL: 'http://127.0.0.1:1' })).code, 1, '--strict fails on a trip');
  } finally { srv.close(); }
});
test('main: bad config, unknown environment and a failing GitHub call are reported with the right exit codes', async () => {
  const d = proj({ 'bad.yml': 'app: x\n', 'm.yml': BASE });
  assert.equal((await run(d, ['validate', '--config', join(d, 'bad.yml')])).code, 2);
  assert.equal((await run(d, ['validate', '--config', join(d, 'm.yml')])).code, 0);
  assert.equal((await run(d, ['run', '--env', 'moon', '--config', join(d, 'm.yml')])).code, 2);
  const r = await run(d, ['run', '--env', 'dev', '--config', join(d, 'm.yml'), '--out', join(d, 'o')], { MONITOR_BASE_URL: 'http://127.0.0.1:1', GITHUB_TOKEN: 'ghs_TESTTOKENTESTTOKENTESTTOKENTEST12', GITHUB_REPOSITORY: 'o/r' });
  assert.equal(r.code, 1); assert.ok(!r.err.includes('ghs_TEST')); assert.match(readFileSync(join(d, 'o/audit.jsonl'), 'utf8'), /report-failed/);
});

// ---------- applying approved check proposals ----------
test('apply: adds approved checks, never overwrites, refuses secrets, needs the verdict', () => {
  const cur = BASE; const prop = 'checks:\n  - name: hello\n    probe: http\n    path: /hello\n    expect_status: 200\n    severity: medium\n';
  const r = applyProposals({ configText: cur, proposalsText: `# c\n${prop}` });
  assert.deepEqual(r.added, ['hello']); assert.ok(validate(parse(r.merged)).errors.length === 0); assert.match(r.merged, /health[\s\S]*- name: hello/);
  assert.throws(() => applyProposals({ configText: cur, proposalsText: prop.replace('hello', 'health') }), /never overwritten/);
  assert.throws(() => applyProposals({ configText: cur, proposalsText: prop + '    description: password=hunter2xyz\n' }), /secret/);
  assert.throws(() => applyProposals({ configText: cur, proposalsText: prop.replace('/hello', 'hello') }), /invalid/);
  assert.throws(() => applyProposals({ configText: cur + 'heartbeat:\n  max_age_minutes: 5\n', proposalsText: prop }), /last section/);
  assert.match(applyProposals({ configText: cur, proposalsText: '# No new checks.\n' }).skipped, /no "checks:" list/);
  const d = proj({ 'm.yml': cur, 'p.yml': prop });
  return Promise.all([run(d, ['apply', '--verdict', 'reject', '--config', join(d, 'm.yml'), '--proposals', join(d, 'p.yml')]), run(d, ['apply', '--verdict', '', '--config', join(d, 'm.yml'), '--proposals', join(d, 'p.yml')])]).then(async ([a, b]) => {
    assert.match(a.out, /nothing applied/); assert.match(b.out, /empty/); assert.equal(readFileSync(join(d, 'm.yml'), 'utf8'), cur);
    const c = await run(d, ['apply', '--verdict', 'approve', '--check-only', '--config', join(d, 'm.yml'), '--proposals', join(d, 'p.yml')]); assert.match(c.out, /would be added/); assert.equal(readFileSync(join(d, 'm.yml'), 'utf8'), cur);
    const e = await run(d, ['apply', '--verdict', 'approve', '--config', join(d, 'm.yml'), '--proposals', join(d, 'p.yml')]); assert.equal(e.code, 0); assert.match(readFileSync(join(d, 'm.yml'), 'utf8'), /name: hello/);
    assert.equal((await run(d, ['apply', '--verdict', 'approve', '--config', join(d, 'm.yml'), '--proposals', join(d, 'p.yml')])).code, 1, 'a second apply refuses the duplicate');
  });
});

// ---------- the GitHub Actions workflow ----------
const wfOf = (text) => workflow(cfgOf(text));
const pyYaml = (text) => { const r = spawnSync('python3', ['-c', 'import sys,json,yaml;print(json.dumps(yaml.safe_load(sys.stdin)))'], { input: text, encoding: 'utf8' }); return r.status === 0 ? JSON.parse(r.stdout) : null; };
test('workflow: triggers, matrix per environment, concurrency, labels, permissions, heartbeat, pinned actions, no secrets in the file', () => {
  const text = wfOf(BASE + '  - name: lag\n    probe: kafka\n    group: g\n    topics: [t]\n    max_lag: 10\n');
  assert.ok(text.startsWith('# sdlc-generated'));
  for (const m of text.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) assert.match(m[1], /@[0-9a-f]{40}$/, m[1]);
  for (const e of [...text.matchAll(/\$\{\{([^}]*)\}\}/g)].map((m) => m[1]).concat(text.split('\n').filter((x) => /^\s*if:/.test(x)))) assert.doesNotMatch(e, /"/, `expressions use single-quoted strings only: ${e}`);
  assert.doesNotMatch(text, /pull_request/); assert.doesNotMatch(text, /github_pat_|ghp_|AKIA|password:\s*\S/);
  const y = pyYaml(text); if (!y) return;
  const on = y.on ?? y.true;
  assert.deepEqual(Object.keys(on).sort(), ['repository_dispatch', 'schedule', 'workflow_dispatch', 'workflow_run']);
  assert.deepEqual(on.schedule.map((s) => s.cron), ['*/15 * * * *', '23 * * * *']); assert.deepEqual(on.workflow_run.workflows, ['Deploy']); assert.deepEqual(on.workflow_run.types, ['completed']);
  assert.deepEqual(on.workflow_dispatch.inputs.environment.options, ['all', 'dev', 'prod']);
  assert.deepEqual(y.permissions, { contents: 'read' });
  const m = y.jobs.monitor; assert.equal(m.environment, '${{ matrix.env }}'); assert.equal(m.concurrency.group, 'monitor-${{ matrix.env }}'); assert.equal(m.concurrency['cancel-in-progress'], false);
  assert.deepEqual(m.permissions, { contents: 'read', issues: 'write', actions: 'read' });
  assert.deepEqual(m.strategy.matrix.include.map((x) => [x.env, JSON.parse(x.runs_on)]), [['dev', 'ubuntu-latest'], ['prod', ['self-hosted', 'linux', 'vpc']]]);
  assert.equal(m['runs-on'], '${{ fromJSON(matrix.runs_on) }}');
  assert.deepEqual(y.jobs.heartbeat.permissions, { contents: 'read', issues: 'write', actions: 'read' });
  const run = m.steps.find((s) => s.name === 'Run the checks');
  assert.deepEqual(Object.keys(run.env).sort(), ['AGENT_ENABLED', 'GITHUB_TOKEN', 'MONITOR_BASE_URL', 'MONITOR_KAFKA_BROKERS', 'MONITOR_KAFKA_SSL', 'MONITOR_VERIFY_SHA']);
  assert.ok(Object.entries(run.env).every(([k, v]) => /^\$\{\{ (secrets|vars)\./.test(v) || k === 'MONITOR_VERIFY_SHA'), 'every value comes from secrets or vars');
  assert.ok(m.steps.some((s) => /npm ci --omit=dev --ignore-scripts/.test(s.run || '')), 'kafka needs the drivers installed');
  assert.ok(m.steps.some((s) => s.name?.startsWith('Keep the audit log') && s.if.includes('always()')));
  assert.match(m.if, /workflow_run.*conclusion == 'success'/);
  assert.match(y['run-name'], /heartbeat/);
});
test('workflow: only the secrets the checks need are passed, no driver install without kafka or db, and natives need none', () => {
  assert.deepEqual(neededSecrets(cfgOf(BASE)), ['MONITOR_BASE_URL']);
  const t = wfOf(BASE); assert.doesNotMatch(t, /npm ci/); assert.doesNotMatch(t, /KAFKA|MQ_|DB_URL/);
  const n = cfgOf(BASE + '  - name: d\n    probe: db\n    source: native\n    max_pool_use_pct: 80\n'); assert.deepEqual(neededSecrets(n), ['MONITOR_BASE_URL']); assert.doesNotMatch(workflow(n), /npm ci/);
  assert.deepEqual(neededSecrets(cfgOf(BASE + '  - name: q\n    probe: mq\n    queue: q\n  - name: d\n    probe: db\n')), ['MONITOR_BASE_URL', 'MONITOR_DB_URL', 'MONITOR_MQ_PASSWORD', 'MONITOR_MQ_URL', 'MONITOR_MQ_USER']);
  assert.ok(Object.keys(SECRETS).every((k) => typeof SECRETS[k] === 'function'));
});

// ---------- install into a project ----------
test('install: copies the runner (not node_modules or the generator), writes a valid starter and the workflow, keeps your edits', () => {
  const d = proj({ 'build.gradle': '', '.github/workflows/ci.yml': 'x' });
  const r = install(d); assert.ok(!r.error, r.error); assert.deepEqual(r.secrets, ['MONITOR_BASE_URL']); assert.equal(r.drivers, false);
  const ext = join(d, '.specify/extensions/monitor');
  for (const f of ['run.mjs', 'lib/yaml.mjs', 'lib/config.mjs', 'probes/http.mjs', 'probes/kafka.mjs', 'probes/mq.mjs', 'probes/db.mjs', 'probes/ci.mjs', 'adapters/github-actions/workflow.mjs', 'adapters/aws-lambda/SPEC.md', 'adapters/azure-function/SPEC.md', 'adapters/NATIVE.md', 'package.json', 'package-lock.json', 'fixtures/docker-compose.yml']) assert.ok(existsSync(join(ext, f)), f);
  assert.ok(!existsSync(join(ext, 'generate.mjs')) && !existsSync(join(ext, 'node_modules')));
  const v = spawnSync(process.execPath, [join(ext, 'run.mjs'), 'validate'], { cwd: d, encoding: 'utf8' }); assert.equal(v.status, 0, v.stderr + v.stdout);
  assert.match(readFileSync(join(d, '.gitignore'), 'utf8'), /monitor-out\//);
  writeFileSync(join(d, '.specify/monitor.yml'), readFileSync(join(d, '.specify/monitor.yml'), 'utf8').replace('max_issues_per_day: 5', 'max_issues_per_day: 1'));
  writeFileSync(join(d, '.github/workflows/monitor.yml'), 'name: mine\n');
  const r2 = install(d); assert.equal(r2.configKept, true); assert.equal(r2.workflowKept, true);
  assert.match(readFileSync(join(d, '.specify/monitor.yml'), 'utf8'), /max_issues_per_day: 1/); assert.equal(readFileSync(join(d, '.github/workflows/monitor.yml'), 'utf8'), 'name: mine\n');
  const d2 = proj({ 'package.json': '{}' }); install(d2); const w1 = readFileSync(join(d2, '.github/workflows/monitor.yml'), 'utf8');
  writeFileSync(join(d2, '.specify/monitor.yml'), readFileSync(join(d2, '.specify/monitor.yml'), 'utf8') + '  - name: ping\n    probe: http\n    path: /ping\n');
  install(d2); assert.ok(readFileSync(join(d2, '.github/workflows/monitor.yml'), 'utf8').startsWith('# sdlc-generated'), 'a marked workflow is regenerated');
  assert.ok(w1.length > 0);
});
test('install reports an invalid monitor.yml instead of writing a workflow from it', () => {
  const d = proj({ '.specify/monitor.yml': 'app: x\nenvironments:\n  dev: {}\nchecks:\n  - name: a\n    probe: nope\n' });
  assert.match(install(d).error, /probe must be one of/); assert.ok(!existsSync(join(d, '.github/workflows/monitor.yml')));
});

// ---------- specified, not built ----------
test('AWS Lambda, Azure Function and native alarms are specified with documented interfaces and TODO markers, and nothing runs them', async () => {
  for (const f of ['adapters/aws-lambda/SPEC.md', 'adapters/azure-function/SPEC.md', 'adapters/NATIVE.md']) { const t = readFileSync(join(MON, f), 'utf8'); assert.match(t, /NOT IMPLEMENTED/); assert.match(t, /TODO/); }
  const aws = readFileSync(join(MON, 'adapters/aws-lambda/SPEC.md'), 'utf8'); for (const w of ['EventBridge', 'VPC', 'IAM', 'Secrets Manager', 'AGENT_ENABLED']) assert.ok(aws.includes(w), w);
  const az = readFileSync(join(MON, 'adapters/azure-function/SPEC.md'), 'utf8'); for (const w of ['Timer', 'VNet', 'managed identity', 'Key Vault', 'AGENT_ENABLED']) assert.ok(az.includes(w), w);
  const nat = readFileSync(join(MON, 'adapters/NATIVE.md'), 'utf8'); for (const w of ['CloudWatch', 'Azure Monitor', 'source: native']) assert.ok(nat.includes(w), w);
  await assert.rejects(async () => (await import('../speckit/org/monitor/adapters/aws-lambda/handler.mjs')).handler(), /specified but not implemented/);
  await assert.rejects(async () => (await import('../speckit/org/monitor/adapters/azure-function/index.mjs')).monitor(), /specified but not implemented/);
  const src = ['run.mjs', ...readdirSync(join(MON, 'lib')).map((f) => `lib/${f}`)].map((f) => readFileSync(join(MON, f), 'utf8')).join('\n');
  assert.doesNotMatch(src, /adapters\/(aws|azure)/, 'the runner never loads the unbuilt adapters');
});

// ---------- wiring ----------
test('the monitor command, overlay steps, installer flag and docs are wired like the existing steps', () => {
  const ext = readFileSync(join(ROOT, 'speckit/extension/extension.yml'), 'utf8'); assert.match(ext, /speckit\.sdlc\.monitor[\s\S]*monitor\.md/);
  const cmd = readFileSync(join(ROOT, 'speckit/extension/monitor.md'), 'utf8'); assert.match(cmd, /unattended/i); assert.match(cmd, /never edit that file/i); assert.match(cmd, /Never put a connection string/); assert.match(cmd, /--check-only/);
  const ov = readFileSync(join(ROOT, 'speckit/overlays/speckit.yml'), 'utf8');
  const at = (id) => ov.indexOf(`id: ${id}`);
  assert.ok(at('sdlc-deploy') < at('sdlc-monitor-propose') && at('sdlc-monitor-propose') < at('sdlc-memory-propose') && at('sdlc-memory-propose') < at('sdlc-approve-memory') && at('sdlc-approve-memory') < at('sdlc-memory-promote') && at('sdlc-memory-promote') < at('sdlc-monitor-apply'));
  assert.match(ov, /Edit neither \.specify\/monitor\.yml nor any workflow/);
  assert.match(ov, /\[ ! -f \.specify\/extensions\/monitor\/run\.mjs \] \|\| node/, 'a project without the monitor does not fail the run');
  const sh = readFileSync(join(ROOT, 'install.sh'), 'utf8'); assert.ok(sh.includes('--monitor') && sh.includes('speckit/org/monitor/generate.mjs'));
  assert.doesNotMatch(sh, /npm (ci|install)[^\n]*monitor/, 'install.sh does not install the drivers; the workflow and the app owner do');
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).dependencies, undefined, 'the framework itself stays dependency-free');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(MON, 'package.json'), 'utf8')).dependencies).sort(), ['kafkajs', 'pg']);
  assert.ok(typeof fingerprint('a', 'b') === 'string' && issueFor);
});

// ---------- end to end, with real processes: the app, a stand-in GitHub, and the installed runner ----------
function fakeGithubServer() {
  const issues = []; const comments = [];
  const srv = http.createServer((q, r) => { let b = ''; q.on('data', (c) => (b += c)); q.on('end', () => {
    const u = new URL(q.url, 'http://x'); const send = (o, code = 200) => { r.statusCode = code; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(o)); };
    if (q.headers.authorization !== 'Bearer ghs_E2ETOKENE2ETOKENE2ETOKENE2ETOKEN') return send({ message: 'bad credentials' }, 401);
    const m = u.pathname.match(/^\/repos\/o\/r\/issues(?:\/(\d+))?(\/comments)?$/);
    if (!m) return send({ message: 'not found' }, 404);
    if (q.method === 'GET') { const l = u.searchParams.get('labels'); const st = u.searchParams.get('state'); return send(issues.filter((i) => (st === 'all' || i.state === st) && (!l || i.labels.includes(l)))); }
    if (q.method === 'POST' && m[2]) { comments.push([+m[1], JSON.parse(b).body]); issues.find((i) => i.number === +m[1]).updated_at = new Date().toISOString(); return send({}); }
    if (q.method === 'POST') { const j = JSON.parse(b); const i = { number: issues.length + 1, state: 'open', created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...j }; issues.push(i); return send(i, 201); }
    if (q.method === 'PATCH') { Object.assign(issues.find((i) => i.number === +m[1]), JSON.parse(b), { closed_at: new Date().toISOString() }); return send({}); }
    send({}, 405);
  }); });
  return { srv, issues, comments };
}
test('end to end: a seeded fault is detected by the installed monitor, raised once as an issue, not duplicated, and reported recovered', async () => {
  let healthy = false;
  const app = http.createServer((q, r) => { r.statusCode = healthy ? 200 : 503; r.end(healthy ? '{"status":"UP"}' : '{"status":"DOWN"}'); });
  const gh = fakeGithubServer();
  await Promise.all([new Promise((ok) => app.listen(0, '127.0.0.1', ok)), new Promise((ok) => gh.srv.listen(0, '127.0.0.1', ok))]);
  try {
    const d = proj({ 'build.gradle': '' }); install(d);
    const runner = join(d, '.specify/extensions/monitor/run.mjs');
    const aspawn = (args, o) => new Promise((ok) => { const c = spawn(process.execPath, args, o); let out = '', err = ''; c.stdout.on('data', (x) => (out += x)); c.stderr.on('data', (x) => (err += x)); c.on('close', (status) => ok({ status, stdout: out, stderr: err })); });
    const go = (extra = {}) => aspawn([runner, 'run', '--env', 'dev'], { cwd: d, env: { PATH: process.env.PATH, MONITOR_BASE_URL: `http://127.0.0.1:${app.address().port}`, GITHUB_TOKEN: 'ghs_E2ETOKENE2ETOKENE2ETOKENE2ETOKEN', GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: `http://127.0.0.1:${gh.srv.address().port}`, GITHUB_RUN_ID: '77', ...extra } });
    const a = await go(); assert.equal(a.status, 0, a.stderr); assert.match(a.stdout, /TRIPPED health\.status 503/); assert.match(a.stdout, /action: created health #1/);
    assert.equal(gh.issues.length, 1); assert.deepEqual(gh.issues[0].labels, ['monitor', 'severity:high', 'env:dev', 'category:availability']); assert.match(gh.issues[0].body, /monitor-77-dev-health/);
    assert.ok(!gh.issues[0].body.includes('DOWN'), 'the response body is not copied into the issue');
    const b = await go(); assert.match(b.stdout, /skipped health \(already open/); assert.equal(gh.issues.length, 1, 'no duplicate');
    healthy = true;
    const c = await go({ MONITOR_VERIFY_SHA: 'abcdef1234567890' }); assert.match(c.stdout, /commented health \(verified after deploy/); assert.match(gh.comments.at(-1)[1], /Verified fixed after deploy abcdef1/);
    const audit = readFileSync(join(d, 'monitor-out/audit.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(audit.map((x) => x.actions[0].action), ['created', 'skipped', 'commented'], 'every run is in the audit log, including the one that did nothing new');
    assert.equal((await go({ AGENT_ENABLED: 'false' })).status, 0); assert.equal(gh.issues.length, 1);
    assert.equal((await aspawn([runner, 'run', '--env', 'dev'], { cwd: d, env: { PATH: process.env.PATH, MONITOR_BASE_URL: 'x', GITHUB_TOKEN: 'wrong', GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: `http://127.0.0.1:${gh.srv.address().port}` } })).status, 1, 'a bad token fails the run so it is not silently green');
  } finally { app.close(); gh.srv.close(); }
});

test('the scripts run when the project path goes through a symlink (macOS /tmp, a linked work folder)', () => {
  const real = proj({ 'build.gradle': '' }); install(real);
  const link = join(tmp(), 'linked'); symlinkSync(real, link);
  const r = spawnSync(process.execPath, [join(link, '.specify/extensions/monitor/run.mjs'), 'validate'], { cwd: link, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /monitor\.yml: ok/);
});

test('monitor install: the untouched older starter line "prod" becomes "production"; a customised one is left alone', async () => {
  const { install } = await import('../speckit/org/monitor/generate.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const mk = (envs) => { const d = mkdtempSync(join(tmpdir(), 'mig-')); mkdirSync(join(d, '.specify')); writeFileSync(join(d, '.specify/monitor.yml'), `app: x\nenvironments:\n${envs}checks:\n  - name: h\n    probe: http\n    path: /health\n`); return d; };
  let d = mk('  dev: {}\n  prod: {}\n'); const r = install(d); assert.match(r.migrated, /production/); const y = readFileSync(join(d, '.specify/monitor.yml'), 'utf8'); assert.match(y, /\n  production: \{\}\n/); assert.doesNotMatch(y, /prod: \{\}/);
  assert.equal(install(d).migrated, undefined, 'idempotent');
  d = mk('  dev: {}\n  prod:\n    note: mine\n'); assert.equal(install(d).migrated, undefined); assert.match(readFileSync(join(d, '.specify/monitor.yml'), 'utf8'), /prod:\n    note: mine/);
});

test('http probe: follows same-origin redirects (default 3), never off-origin, and a check that expects the redirect sees it', async () => {
  const { run } = await import('../speckit/org/monitor/probes/http.mjs'); const http = (await import('node:http')).default;
  const srv = http.createServer((q, s) => {
    if (q.url === '/swagger-ui.html') { s.writeHead(302, { Location: '/swagger-ui/index.html' }); return s.end(); }
    if (q.url === '/swagger-ui/index.html') { s.writeHead(200); return s.end('<html>Swagger UI</html>'); }
    if (q.url === '/away') { s.writeHead(302, { Location: 'http://example.invalid/x' }); return s.end(); }
    if (q.url === '/loop') { s.writeHead(302, { Location: '/loop' }); return s.end(); }
    s.writeHead(404); s.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const ctx = { getenv: (n) => (n === 'MONITOR_BASE_URL' ? base : undefined), fetch: globalThis.fetch, now: Date.now };
  const st = (r) => r.find((x) => x.name.endsWith('.status'));
  try {
    let r = await run({ name: 's', path: '/swagger-ui.html', expect_body: 'Swagger' }, ctx); assert.equal(st(r).value, 200); assert.ok(st(r).ok); assert.equal(st(r).evidence.redirects, 1); assert.ok(r.find((x) => x.name.endsWith('.body')).ok);
    r = await run({ name: 's', path: '/swagger-ui.html', max_redirects: 0 }, ctx); assert.equal(st(r).value, 302); assert.ok(!st(r).ok);
    r = await run({ name: 's', path: '/swagger-ui.html', expect_status: 302 }, ctx); assert.equal(st(r).value, 302); assert.ok(st(r).ok);
    r = await run({ name: 's', path: '/away' }, ctx); assert.equal(st(r).value, 302); assert.ok(!st(r).ok, 'an off-origin redirect is not followed');
    r = await run({ name: 's', path: '/loop' }, ctx); assert.equal(st(r).value, 302); assert.ok(!st(r).ok, 'a loop stops at the limit');
  } finally { srv.close(); }
});

test('generated monitor workflow runs the checks with --strict, so a tripped check turns the run red (the issue is still written first, the artifact still uploaded)', () => {
  const w = readFileSync(join(import.meta.dirname, '../speckit/org/monitor/adapters/github-actions/workflow.mjs'), 'utf8');
  assert.match(w, /run\.mjs run --env "\$\{\{ matrix\.env \}\}" --out monitor-out --strict/); assert.match(w, /if: always\(\)/);
});
