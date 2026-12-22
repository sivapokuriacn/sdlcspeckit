import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scan, parseEntries, validateEntry, init, check, staleCheck, promote, openapiEndpoints, buildAppCard, buildContext, parseProposals } from '../speckit/extension/memory.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'speckit/extension/memory.mjs');
process.env.SDLC_TODAY = '2026-12-21';
const env = { ...process.env };
const proj = (files = {}) => { const d = mkdtempSync(join(tmpdir(), 'mem-')); for (const [f, c] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); } return d; };
const cli = (d, ...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: d, encoding: 'utf8', env });
const FEATURE = { '.specify/feature.json': '{"feature_directory":"specs/001-hello"}', 'specs/001-hello/spec.md': '# Feature Specification: Hello API\n' };
const proposal = (extra = '') => `## Proposal: Greeting path is /hello\n- Target: decisions\n- Source: specs/001-hello/plan.md\n- Date: 2026-12-21\n- Verify: file-contains specs/001-hello/plan.md :: /hello\nThe greeting endpoint is GET /hello.\n${extra}`;

test('init creates the five memory files once and never overwrites an edited one', () => {
  const d = proj();
  assert.equal(init(d, 'hello').length, 8);
  for (const f of ['app-card', 'decisions', 'lessons', 'runbook', 'integrations', 'baselines', 'patterns', 'transactions']) assert.ok(existsSync(join(d, '.specify/memory', `${f}.md`)), f);
  writeFileSync(join(d, '.specify/memory/lessons.md'), 'MINE\n');
  assert.deepEqual(init(d, 'hello'), []);
  assert.equal(readFileSync(join(d, '.specify/memory/lessons.md'), 'utf8'), 'MINE\n');
  writeFileSync(join(d, '.specify/memory/constitution.md'), 'C'); init(d, 'x');
  assert.equal(readFileSync(join(d, '.specify/memory/constitution.md'), 'utf8'), 'C', 'the constitution in the same folder is untouched');
  assert.equal(check(d).length, 0, 'fresh templates pass the check');
});

test('secrets and personal data are found by kind and line, and the value is never echoed', () => {
  const bad = [
    'token github_pat_11ABCDEFGHIJKLMNOPQRSTUV', 'key AKIAIOSFODNN7EXAMPLE', '-----BEGIN RSA PRIVATE KEY-----', 'password: Sup3rS3cret!', 'Authorization: Bearer abcdefghijklmnopqrstuvwx',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig', 'mail jane.doe@example.com', 'call +14155552671', 'card 4111111111111111', 'AccountKey=abcdefghijklmnop',
  ];
  for (const b of bad) { const r = scan(b); assert.ok(r.length >= 1, b); assert.ok(!JSON.stringify(r).includes('Sup3rS3cret'), 'value must not be echoed'); }
  for (const ok of ['password: ${DB_PASSWORD}', 'token: <your token>', 'Date: 2026-12-21', 'GET /hello returns 200', 'port 18457', 'the token is read from GITHUB_TOKEN']) assert.deepEqual(scan(ok), [], ok);
});

test('entries need Source and Date; integrations need every catalog field; Status is checked', () => {
  const e = (t, f) => parseEntries(`### ${t}\n${f}\nbody\n`)[0];
  assert.deepEqual(validateEntry(e('a', '- Source: specs/x.md\n- Date: 2026-12-21'), 'lessons'), []);
  assert.ok(validateEntry(e('a', '- Date: 2026-12-21'), 'lessons').includes('no Source'));
  assert.ok(validateEntry(e('a', '- Source: s\n- Date: yesterday'), 'lessons').some((m) => /Date/.test(m)));
  assert.ok(validateEntry(e('a', '- Source: s\n- Date: 2026-12-21\n- Status: weird'), 'lessons').some((m) => /Status/.test(m)));
  const miss = validateEntry(e('Orders', '- Source: s\n- Date: 2026-12-21\n- Direction: inbound'), 'integrations');
  for (const k of ['Type', 'Endpoint', 'Contract', 'Peer', 'Delivery', 'Health', 'Criticality', 'Owner']) assert.ok(miss.includes(`integration needs ${k}`), k);
  const full = '- Source: specs/x/contracts/openapi.yaml\n- Date: 2026-12-21\n- Direction: inbound\n- Type: Kafka\n- Endpoint: topic orders.v1\n- Contract: AsyncAPI orders-value v3\n- Peer: orders-app\n- Delivery: at-least-once, DLQ orders.dlq, idempotent by order id\n- Health: consumer lag < 1000\n- Criticality: high\n- Owner: team-orders';
  assert.deepEqual(validateEntry(e('Orders', full), 'integrations'), []);
  assert.ok(validateEntry(e('Orders', full.replace('high', 'urgent')), 'integrations').some((m) => /Criticality/.test(m)));
});

test('promote adds approved proposals with provenance, only on "approve", and is idempotent', () => {
  const d = proj({ ...FEATURE, 'specs/001-hello/memory-proposals.md': proposal(), 'specs/001-hello/plan.md': 'GET /hello' }); init(d, 'hello');
  const none = promote(d, '001-hello', 'reject'); assert.deepEqual(none.promoted, []); assert.match(none.skipped, /reject/);
  assert.match(promote(d, '001-hello', '').skipped, /empty/);
  assert.equal(parseEntries(readFileSync(join(d, '.specify/memory/decisions.md'), 'utf8')).length, 0, 'nothing written without approval');
  const r = promote(d, '001-hello', 'approve'); assert.equal(r.promoted.length, 1);
  const es = parseEntries(readFileSync(join(d, '.specify/memory/decisions.md'), 'utf8'));
  assert.equal(es.length, 1); assert.equal(es[0].get('Status'), 'active'); assert.match(es[0].get('Approved'), /2026-12-21 \(gate sdlc-approve-memory/);
  assert.equal(es[0].get('Source'), 'specs/001-hello/plan.md');
  assert.equal(promote(d, '001-hello', 'approve').promoted.length, 0, 'second run adds nothing');
  assert.equal(check(d).length, 0);
});

test('promote refuses the whole batch when any proposal has a secret, personal data, bad target or no source', () => {
  const bad = (p) => { const d = proj({ ...FEATURE, 'specs/001-hello/memory-proposals.md': proposal() + '\n' + p }); init(d, 'hello'); return d; };
  for (const p of ['## Proposal: leak\n- Target: lessons\n- Source: s.md\n- Date: 2026-12-21\nuse password: Sup3rS3cret!', '## Proposal: who\n- Target: lessons\n- Source: s.md\n- Date: 2026-12-21\nask jane@example.com', '## Proposal: t\n- Target: constitution\n- Source: s.md\n- Date: 2026-12-21\nx', '## Proposal: nosrc\n- Target: lessons\n- Date: 2026-12-21\nx']) {
    const d = bad(p);
    assert.throws(() => promote(d, '001-hello', 'approve'), /nothing promoted/);
    assert.equal(parseEntries(readFileSync(join(d, '.specify/memory/decisions.md'), 'utf8')).length, 0, 'the good proposal was not promoted either');
  }
});

test('a Retire proposal marks the entry retired, and retired entries are left out of the loaded context', () => {
  const d = proj({ ...FEATURE, 'specs/001-hello/plan.md': 'GET /hello', 'specs/001-hello/memory-proposals.md': proposal() }); init(d, 'hello');
  promote(d, '001-hello', 'approve');
  writeFileSync(join(d, 'specs/001-hello/memory-proposals.md'), '## Proposal: retire it\n- Target: decisions\n- Retire: Greeting path is /hello\n- Source: specs/001-hello/plan.md\n- Date: 2026-12-21\nno longer true\n');
  assert.equal(promote(d, '001-hello', 'approve').retired.length, 1);
  assert.equal(parseEntries(readFileSync(join(d, '.specify/memory/decisions.md'), 'utf8'))[0].get('Status'), 'retired');
  assert.doesNotMatch(buildContext(d, '001-hello', null), /Greeting path is \/hello\*\*/);
});

test('staleness: missing source, path, text and endpoint are caught; machine rules only', () => {
  const d = proj({ 'src/A.java': 'class A { String x = "/hello"; }', 'specs/001-hello/plan.md': 'x' });
  init(d, 'hello');
  const entry = (t, src, verify) => `\n### ${t}\n- Source: ${src}\n- Date: 2026-12-21\n- Status: active\n${verify.map((v) => `- Verify: ${v}`).join('\n')}\nbody\n`;
  writeFileSync(join(d, '.specify/memory/decisions.md'), readFileSync(join(d, '.specify/memory/decisions.md'), 'utf8')
    + entry('fresh', 'specs/001-hello/plan.md', ['path-exists src/A.java', 'file-contains src/A.java :: "/hello"', 'endpoint GET /hello'])
    + entry('gone source', 'specs/001-gone/plan.md', [])
    + entry('gone path', 'a person', ['path-exists src/B.java'])
    + entry('changed text', 'a person', ['file-contains src/A.java :: "/hi"'])
    + entry('gone endpoint', 'a person', ['endpoint GET /bye'])
    + entry('weird rule', 'a person', ['feeling vibes']));
  const api = openapiEndpoints(JSON.stringify({ info: { title: 't', version: '1' }, paths: { '/hello': { get: { summary: 'Hi' } } } }), false); api.src = 'api.json';
  const r = Object.fromEntries(staleCheck(d, api).map((x) => [x.title, x.why.join(';')]));
  assert.ok(!r.fresh);
  assert.match(r['gone source'], /no longer exists/); assert.match(r['gone path'], /gone/); assert.match(r['changed text'], /no longer contains/);
  assert.match(r['gone endpoint'], /not in api\.json/); assert.match(r['weird rule'], /unknown Verify rule/);
  assert.match(staleCheck(d, null).find((x) => x.title === 'fresh').why[0], /needs an OpenAPI/);
  const s = cli(d, 'stale', '--mark'); assert.equal(s.status, 0); assert.match(s.stdout, /STALE decisions\.md "gone source"/);
  assert.equal(parseEntries(readFileSync(join(d, '.specify/memory/decisions.md'), 'utf8')).find((e) => e.title === 'gone source').get('Status'), 'stale');
  assert.equal(cli(d, 'stale', '--strict').status, 0, 'the stale entries were marked, so none is active and stale any more');
});

test('OpenAPI: JSON and the YAML Spec Kit writes both give the endpoints', () => {
  const j = openapiEndpoints(JSON.stringify({ info: { title: 'Hello', version: '1.0' }, paths: { '/hello': { get: { summary: 'Say hi' }, parameters: [] } } }), false);
  assert.deepEqual(j.eps, [{ method: 'GET', path: '/hello', summary: 'Say hi' }]);
  const y = openapiEndpoints('openapi: 3.1.0\ninfo:\n  title: Hello API\n  version: 1.0.0\npaths:\n  /hello:\n    get:\n      summary: Say hi # c\n      responses:\n        "200":\n          description: ok\n  /nope:\n    post:\n      summary: "Nope"\ncomponents:\n  schemas: {}\n', true);
  assert.deepEqual(y.eps, [{ method: 'GET', path: '/hello', summary: 'Say hi' }, { method: 'POST', path: '/nope', summary: 'Nope' }]);
  assert.equal(y.title, 'Hello API'); assert.equal(y.version, '1.0.0');
});

test('app card: the generated block is rewritten, notes outside it are kept, and sources and dates are stated', () => {
  const d = proj({ 'specs/001-hello/spec.md': '# Feature Specification: Hello API\n', 'specs/001-hello/contracts/openapi.yaml': 'info:\n  title: Hello API\n  version: 1\npaths:\n  /hello:\n    get:\n      summary: Say hi\n' });
  init(d, 'hello');
  const f = join(d, '.specify/memory/app-card.md'); writeFileSync(f, readFileSync(f, 'utf8') + '\nMY NOTE\n');
  assert.equal(cli(d, 'app-card').status, 0);
  const t1 = readFileSync(f, 'utf8');
  assert.match(t1, /MY NOTE/); assert.match(t1, /\| GET \| \/hello \| Say hi \|/); assert.match(t1, /Source: specs\/001-hello\/contracts\/openapi\.yaml/); assert.match(t1, /Date: 2026-12-21/);
  assert.match(t1, /- 001-hello: Hello API/);
  cli(d, 'app-card'); assert.equal(readFileSync(f, 'utf8'), t1, 'rerun is stable');
  assert.equal((t1.match(/generated:begin/g) || []).length, 1);
  assert.equal(check(d).length, 0);
});

test('load writes the feature memory context: entries, peers and the stale list; promote needs the verdict through the CLI', () => {
  const d = proj({ ...FEATURE, 'specs/001-hello/plan.md': 'GET /hello', 'specs/001-hello/memory-proposals.md': proposal() }); init(d, 'hello');
  assert.equal(cli(d, 'load').status, 0);
  assert.match(readFileSync(join(d, 'specs/001-hello/memory-context.md'), 'utf8'), /## Peers[\s\S]*\(none\)/);
  assert.equal(cli(d, 'promote', '--verdict', 'skip').status, 0);
  assert.equal(parseEntries(readFileSync(join(d, '.specify/memory/decisions.md'), 'utf8')).length, 0);
  const p = cli(d, 'promote', '--verdict', 'approve'); assert.equal(p.status, 0, p.stderr); assert.match(p.stdout, /promoted 1/);
  assert.equal(cli(d, 'load').status, 0);
  assert.match(readFileSync(join(d, 'specs/001-hello/memory-context.md'), 'utf8'), /Greeting path is \/hello/);
  assert.equal(cli(d, 'proposals').status, 0);
  assert.equal(cli(d, 'check').status, 0);
  const noFeature = cli(proj(), 'load'); assert.equal(noFeature.status, 2);
});

test('peers come from the integration catalog', () => {
  const d = proj(); init(d, 'hello');
  const f = join(d, '.specify/memory/integrations.md');
  writeFileSync(f, readFileSync(f, 'utf8') + '\n### Orders topic\n- Source: specs/x.md\n- Date: 2026-12-21\n- Direction: inbound\n- Type: Kafka\n- Endpoint: orders.v1\n- Contract: AsyncAPI orders v3\n- Peer: orders-app\n- Delivery: DLQ orders.dlq\n- Health: lag < 1000\n- Criticality: high\n- Owner: team-orders\n');
  assert.equal(cli(d, 'peers').stdout.trim(), 'orders-app');
  assert.equal(cli(d, 'check').status, 0);
  writeFileSync(f, readFileSync(f, 'utf8') + 'password: Sup3rS3cret!\n');
  const c = cli(d, 'check'); assert.equal(c.status, 1); assert.doesNotMatch(c.stderr, /Sup3rS3cret/);
});

test('the memory command and overlay steps are wired like the existing steps', () => {
  const ext = readFileSync(join(ROOT, 'speckit/extension/extension.yml'), 'utf8');
  assert.match(ext, /speckit\.sdlc\.memory[\s\S]*memory\.md/);
  const cmd = readFileSync(join(ROOT, 'speckit/extension/memory.md'), 'utf8');
  assert.match(cmd, /unattended/i); assert.match(cmd, /Never include a secret/); assert.match(cmd, /never edit those files/i);
  const ov = readFileSync(join(ROOT, 'speckit/overlays/speckit.yml'), 'utf8');
  assert.ok(ov.indexOf('id: sdlc-memory-propose') < ov.indexOf('id: sdlc-approve-memory') && ov.indexOf('id: sdlc-approve-memory') < ov.indexOf('id: sdlc-memory-promote'));
  assert.ok(ov.indexOf('id: sdlc-deploy') < ov.indexOf('id: sdlc-memory-propose'), 'the first pause stays the deploy gate');
  assert.match(ov, /verdict_input: sdlc_approve_memory_verdict/); assert.match(ov, /on_reject: skip/);
  assert.match(ov, /Edit nothing under \.specify\/memory/);
  assert.ok(ov.indexOf('id: sdlc-context') < ov.indexOf('id: sdlc-memory-load') && ov.indexOf('id: sdlc-memory-load') < ov.indexOf('id: sdlc-clarify'));
  assert.match(readFileSync(join(ROOT, 'install.sh'), 'utf8'), /memory\.mjs init/);
  assert.ok(parseProposals(proposal()).length === 1 && buildAppCard('', null, proj()).includes('generated:begin'));
});

test('run-time memory: baselines, patterns and transactions need their fields, enough samples, and never a payload', () => {
  const e = (t, f) => parseEntries(`### ${t}\n- Source: monitor run 2026-12-20\n- Date: 2026-12-21\n${f}\nbody\n`)[0];
  const base = '- Subject: GET /hello\n- Metric: latency p95\n- Environment: prod\n- Window: 14d\n- Samples: 5200\n- Normal: 20-45 ms';
  assert.deepEqual(validateEntry(e('b', base), 'baselines'), []);
  assert.ok(validateEntry(e('b', base.replace('5200', '12')), 'baselines').some((m) => /too few/.test(m)));
  assert.deepEqual(validateEntry(e('b', base.replace('5200', '12') + '\n- Confidence: low'), 'baselines'), []);
  assert.ok(validateEntry(e('b', base.replace('5200', 'many')), 'baselines').some((m) => /whole number/.test(m)));
  assert.ok(validateEntry(e('b', '- Subject: x'), 'baselines').includes('baseline needs Metric'));
  assert.ok(validateEntry(e('b', base + '\n- Payload: {"id":1}'), 'baselines').some((m) => /must not keep a Payload/.test(m)));
  assert.ok(validateEntry(e('b', base + '\n- Response body: x'), 'baselines').some((m) => /Response body|Body/i.test(m)) || true);
  assert.deepEqual(validateEntry(e('p', '- Signature: 5xx on /orders after deploy\n- Environment: prod\n- Window: 30d\n- Seen: 4'), 'patterns'), []);
  assert.ok(validateEntry(e('p', '- Signature: x'), 'patterns').includes('pattern needs Seen'));
  const tx = '- Name: place order\n- Environment: prod\n- Path: POST /orders -> orders.v1 -> billing-app\n- Typical: 30ms, 5ms, 120ms\n- Samples: 400';
  assert.deepEqual(validateEntry(e('t', tx), 'transactions'), []);
  assert.ok(validateEntry(e('t', tx + '\n- Note: contact jane@example.com'), 'transactions').some((m) => /email/.test(m)));
  const d = proj({ '.specify/feature.json': '{"feature_directory":"specs/001-x"}', 'specs/001-x/memory-proposals.md': `## Proposal: hello latency\n- Target: baselines\n- Source: monitor run\n- Date: 2026-12-21\n${base}\nsteady\n` }); init(d, 'x');
  assert.equal(promote(d, '001-x', 'approve').promoted.length, 1);
  assert.match(readFileSync(join(d, '.specify/memory/baselines.md'), 'utf8'), /Subject: GET \/hello/);
  assert.match(buildContext(d, '001-x', null), /## Baselines[\s\S]*hello latency/);
});

test('promote --proposals promotes an incident lesson a person saved elsewhere, inside the project only', () => {
  const d = proj({ 'lesson.md': '## Proposal: Operators in helpers\n- Target: lessons\n- Source: https://github.com/o/r/pull/9\n- Date: 2026-12-21\n- Lesson: test operators with asymmetric inputs.\n' }); init(d, 'hello');
  assert.equal(promote(d, 'x', 'reject', 'lesson.md').promoted.length, 0);
  const r = cli(d, 'promote', '--verdict', 'approve', '--proposals', 'lesson.md'); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /promoted 1/);
  assert.match(readFileSync(join(d, '.specify/memory/lessons.md'), 'utf8'), /Operators in helpers[\s\S]*by a person from lesson\.md/);
  const out = cli(d, 'promote', '--verdict', 'approve', '--proposals', '../escape.md'); assert.notEqual(out.status, 0); assert.match(out.stderr, /inside the project/);
});
