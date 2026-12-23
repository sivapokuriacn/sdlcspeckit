// Generating the pipeline from inside a project (workflow step) and the opt-in pull-request hand-off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, cpSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { generate } from '../speckit/org/deploy/generate.mjs';
import { run as genStep } from '../speckit/extension/deploy-generate.mjs';
import { handoff } from '../speckit/extension/deploy-handoff.mjs';
import { setValue, validate } from '../speckit/extension/deploy-config.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const quiet = () => { const o = []; return { o, log: (m) => o.push(m), err: (m) => o.push(m) }; };
const empty = () => { const d = mkdtempSync(join(tmpdir(), 'ho-')); mkdirSync(join(d, '.specify'), { recursive: true }); return d; };
const install = (d) => cpSync(join(ROOT, 'speckit/org/deploy'), join(d, '.specify/deploy-gen'), { recursive: true });

test('deploy-generate: no cloud chosen is a no-op; a cloud chosen before the app exists is remembered, then written after implement', async () => {
  const d = empty(); const q = quiet(); assert.equal(await genStep(d, {}, q.log, q.err), 0); assert.match(q.o.join(), /No cloud was chosen/); assert.ok(!existsSync(join(d, '.github')));
  // install.sh time: no build file yet -> intent recorded, nothing written
  assert.equal(generate(d, { clouds: ['aws'], packaging: 'auto' }).status, 'skipped'); assert.match(readFileSync(join(d, '.specify/sdlc-deploy-want'), 'utf8'), /clouds=aws/);
  install(d);
  const q2 = quiet(); assert.equal(await genStep(d, {}, q2.log, q2.err), 1, 'still no build file: a hard stop'); assert.match(q2.o.join(), /build file/);
  writeFileSync(join(d, 'build.gradle'), "plugins { id 'java'; id 'war' }\n");   // the app now exists (a war)
  const q3 = quiet(); assert.equal(await genStep(d, {}, q3.log, q3.err), 0, q3.o.join());
  for (const f of ['.github/workflows/deploy.yml', 'deploy/Dockerfile', 'deploy/aws/stack.yml', 'deploy/aws/bootstrap.yml', 'deploy/deploy.conf']) assert.ok(existsSync(join(d, f)), f);
  assert.match(readFileSync(join(d, '.specify/sdlc-deploy'), 'utf8'), /packaging=war/); assert.ok(!existsSync(join(d, '.specify/sdlc-deploy-want')));
  assert.match(q3.o.join('\n'), /nothing was created/i);
  assert.equal(await genStep(d, {}, () => {}, () => {}), 0, 'idempotent');
});
test('deploy-generate: missing .specify/deploy-gen is a clear hard stop', async () => {
  const d = empty(); writeFileSync(join(d, '.specify/sdlc-deploy-want'), 'clouds=aws\n'); const q = quiet(); assert.equal(await genStep(d, {}, q.log, q.err), 1); assert.match(q.o.join(), /install\.sh/);
});

const repoWithRemote = (conf) => {
  const bare = mkdtempSync(join(tmpdir(), 'bare-')); spawnSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const d = mkdtempSync(join(tmpdir(), 'wt-')); const g = (...a) => spawnSync('git', a, { cwd: d, encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@example.com'); g('config', 'user.name', 't'); g('remote', 'add', 'origin', bare);
  writeFileSync(join(d, 'README.md'), 'x\n'); g('add', '-A'); g('commit', '-q', '-m', 'init'); g('push', '-q', 'origin', 'main');
  mkdirSync(join(d, 'deploy'), { recursive: true }); writeFileSync(join(d, 'deploy/deploy.conf'), conf); mkdirSync(join(d, '.specify'), { recursive: true });
  writeFileSync(join(d, '.specify/feature.json'), JSON.stringify({ feature_directory: 'specs/001-hello' })); writeFileSync(join(d, 'App.java'), 'class App {}\n');
  return { d, bare, g };
};
const fakeGh = (ok = true) => (cmd, args, cwd) => (cmd === 'gh' ? (calls.push(args), args[0] === 'auth' ? { status: ok ? 0 : 1, out: '', err: 'not logged in' } : { status: 0, out: 'https://github.com/acme/demo/pull/7', err: '' }) : (() => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' }); return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() }; })());
let calls = [];

test('hand-off: HANDOFF=none (the default) changes nothing and says what to do', () => {
  const { d, g } = repoWithRemote('DEPLOY=yes\n'); const q = quiet(); assert.equal(handoff(d, { run: fakeGh(), ...q }), 0); assert.match(q.o.join(), /Hand-off is off/); assert.equal(g('branch', '--show-current').stdout.trim(), 'main'); assert.ok(g('status', '--porcelain').stdout.includes('App.java'));
});
test('hand-off: HANDOFF=pr pushes only a sdlc/<feature> branch, never main, and opens a pull request', () => {
  calls = []; const { d, bare } = repoWithRemote('HANDOFF=pr\n'); const q = quiet(); assert.equal(handoff(d, { run: fakeGh(), ...q }), 0, q.o.join());
  const heads = spawnSync('git', ['-C', bare, 'branch', '--list'], { encoding: 'utf8' }).stdout; assert.match(heads, /sdlc\/001-hello/);
  assert.equal(spawnSync('git', ['-C', bare, 'log', '--oneline', 'main'], { encoding: 'utf8' }).stdout.trim().split('\n').length, 1, 'main on the remote is untouched');
  const pr = calls.find((a) => a[0] === 'pr'); assert.ok(pr && pr.includes('--head') && pr.includes('sdlc/001-hello') && pr.includes('--base') && pr.includes('main')); assert.match(q.o.join(), /pull\/7/);
  assert.ok(!calls.some((a) => a.includes('merge')), 'never merges');
});
test('hand-off: secrets stop it before any commit; missing gh sign-in, origin or repo are named', () => {
  let r = repoWithRemote('HANDOFF=pr\n'); writeFileSync(join(r.d, '.env'), 'A=1\n'); let q = quiet(); assert.equal(handoff(r.d, { run: fakeGh(), ...q }), 1); assert.match(q.o.join(), /look like secrets/); assert.equal(r.g('log', '--oneline').stdout.trim().split('\n').length, 1, 'nothing committed');
  r = repoWithRemote('HANDOFF=pr\n'); writeFileSync(join(r.d, 'Config.java'), 'String t = "' + 'ghp_' + 'a'.repeat(36) + '";\n'); q = quiet(); assert.equal(handoff(r.d, { run: fakeGh(), ...q }), 1); assert.match(q.o.join(), /token or key/);
  r = repoWithRemote('HANDOFF=pr\n'); q = quiet(); assert.equal(handoff(r.d, { run: fakeGh(false), ...q }), 1); assert.match(q.o.join(), /gh auth login/);
  const n = empty(); mkdirSync(join(n, 'deploy')); writeFileSync(join(n, 'deploy/deploy.conf'), 'HANDOFF=pr\n'); q = quiet(); assert.equal(handoff(n, { run: fakeGh(), ...q }), 1); assert.match(q.o.join(), /git repository/);
});
test('config: HANDOFF is none or pr, and --handoff none is accepted', () => {
  assert.equal(validate('HANDOFF', 'pr', []), 'pr'); assert.throws(() => validate('HANDOFF', 'push', []), /none or pr/);
  assert.match(setValue('DEPLOY=yes\n', 'HANDOFF', 'pr'), /HANDOFF=pr/);
  const d = mkdtempSync(join(tmpdir(), 'cf-')); mkdirSync(join(d, 'deploy')); writeFileSync(join(d, 'deploy/deploy.conf'), 'DEPLOY=yes\nHANDOFF=pr\n');
  const r = spawnSync('node', [join(ROOT, 'speckit/extension/deploy-config.mjs'), '--handoff', 'none'], { cwd: d, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); assert.match(readFileSync(join(d, 'deploy/deploy.conf'), 'utf8'), /HANDOFF=none/);
});
test('overlay and installer: generate runs before the packaging check; hand-off comes after the deploy notes; install.sh ships the generator into the project', () => {
  const ov = readFileSync(join(ROOT, 'speckit/overlays/speckit.yml'), 'utf8'); const at = (s) => ov.indexOf(`id: ${s}\n`);
  assert.ok(at('sdlc-deploy-generate') > at('sdlc-ac-gate-tests') && at('sdlc-deploy-generate') < at('sdlc-deploy-check')); assert.ok(at('sdlc-deploy-handoff') > at('sdlc-deploy'));
  assert.match(readFileSync(join(ROOT, 'install.sh'), 'utf8'), /cp -R "\$HERE\/speckit\/org\/deploy\/\." \.specify\/deploy-gen\//);
});
