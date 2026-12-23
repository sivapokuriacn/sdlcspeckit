import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync, execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXT = join(ROOT, 'speckit/extension');
const PRE = join(ROOT, 'speckit/preset');
const OV = join(ROOT, 'speckit/overlays');
const read = (p) => readFileSync(p, 'utf8');
const refs = (yml, key) => [...yml.matchAll(new RegExp(`^\\s*(?:- )?${key}:\\s*"?([^"\\n]+)"?`, 'gm'))].map((m) => m[1].trim());

test('every file named in extension.yml and preset.yml exists', () => {
  for (const f of refs(read(join(EXT, 'extension.yml')), 'file')) assert.ok(existsSync(join(EXT, f)), `extension: ${f}`);
  for (const f of refs(read(join(PRE, 'preset.yml')), 'file')) assert.ok(existsSync(join(PRE, f)), `preset: ${f}`);
});
test('extension commands are named speckit.sdlc.<cmd>', () => {
  const names = refs(read(join(EXT, 'extension.yml')), 'name').filter((n) => n.startsWith('speckit.'));
  assert.ok(names.length > 0);
  for (const n of names) assert.match(n, /^speckit\.sdlc\.[a-z-]+$/);
});
test('overlays extend Spec Kit workflows, only anchor on real Spec Kit step ids, and shell steps call our scripts', () => {
  const base = { speckit: ['specify', 'review-spec', 'plan', 'review-plan', 'tasks', 'implement'], bugfix: ['assess', 'review-assessment', 'fix', 'test'] };
  const own = refs(read(join(EXT, 'extension.yml')), 'name').filter((n) => n.startsWith('speckit.sdlc.'));
  const core = ['constitution', 'specify', 'clarify', 'plan', 'checklist', 'tasks', 'analyze', 'implement', 'converge'].map((c) => `speckit.${c}`);
  for (const f of readdirSync(OV)) {
    const y = read(join(OV, f)); const ext = refs(y, 'extends')[0];
    assert.ok(base[ext], `${f}: extends ${ext}`);
    for (const a of refs(y, 'insert_after')) assert.ok(base[ext].includes(a), `${f}: anchor ${a} is not a Spec Kit step`);
    for (const c of refs(y, 'command')) assert.ok([...own, ...core].includes(c), `${f}: unknown command ${c}`);
    for (const r of refs(y, 'run')) assert.match(r, /^node \.specify\/extensions\/sdlc\/(analyze-ac|verdict|memory|deploy-check|deploy-generate|deploy-handoff)\.mjs|\[ ! -f \.specify\/extensions\/monitor\/run\.mjs \] \|\| node \.specify\/extensions\/monitor\/run\.mjs |\[ ! -f \.specify\/extensions\/agent\/agent\.mjs \] \|\| \{ node \.specify\/extensions\/agent\/agent\.mjs card && node \.specify\/extensions\/agent\/agent\.mjs peers; \}/, `${f}: ${r}`);
  }
});
test('no wildcard tool lists and no dependencies', () => {
  assert.doesNotMatch(read(join(EXT, 'extension.yml')), /tools:.*\*/);
  const pkg = JSON.parse(read(join(ROOT, 'package.json')));
  assert.equal(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length, 0);
});

// Real Spec Kit. Skips when `specify` is not installed.
const SPECIFY = [process.env.SPECIFY_BIN, join(homedir(), '.local/bin/specify'), 'specify'].filter(Boolean)
  .find((b) => spawnSync(b, ['version'], { encoding: 'utf8' }).status === 0);

function installed() {
  const d = mkdtempSync(join(tmpdir(), 'sk-'));
  const sh = (args, env) => { const r = spawnSync(SPECIFY, args, { cwd: d, encoding: 'utf8', env: { ...process.env, ...env } }); return r; };
  const ok = (args) => { const r = sh(args); assert.equal(r.status, 0, `specify ${args.join(' ')}\n${r.stdout}${r.stderr}`); return r.stdout; };
  ok(['init', '--here', '--integration', 'claude', '--non-interactive', '--force', '--ignore-agent-tools']);
  ok(['workflow', 'add', 'bugfix']);
  ok(['extension', 'add', 'bug']);
  ok(['extension', 'add', '--dev', EXT]);
  ok(['preset', 'add', '--dev', PRE]);
  assert.match(execFileSync(process.execPath, [join(ROOT, 'speckit/org/declare-verdict-input.mjs'), d], { encoding: 'utf8' }), /Declared/);
  for (const f of readdirSync(OV)) ok(['workflow', 'overlay', 'add', join(OV, f)]);
  return { d, sh, ok };
}

test('real Spec Kit installs the extension, preset and overlays and puts our rules in its own skills', { skip: !SPECIFY && 'specify not installed' }, () => {
  const { d, ok } = installed();
  const skill = (n) => read(join(d, '.claude/skills', n, 'SKILL.md'));
  assert.match(skill('speckit-tasks'), /test task BEFORE/);
  assert.match(skill('speckit-implement'), /reuseExistingServer: false/);
  assert.match(skill('speckit-plan'), /Test layout/);
  assert.match(skill('speckit-bug-fix'), /regression test/i);
  assert.match(skill('speckit-implement'), /JUnit/); // tests are not Playwright-only
  assert.match(skill('speckit-tasks'), /automated test/);
  assert.ok(existsSync(join(d, '.claude/skills/speckit-sdlc-review/SKILL.md')));
  for (const s of ['analyze-ac.mjs', 'verdict.mjs', 'feature.mjs']) assert.ok(existsSync(join(d, '.specify/extensions/sdlc', s)), s);
  const hooks = read(join(d, '.specify/extensions.yml'));
  assert.match(hooks, /after_tasks/); assert.match(hooks, /speckit\.sdlc\.ac-gate/);
  const info = ok(['workflow', 'info', 'speckit']);
  assert.match(info, /sdlc-ac-gate-tasks/); assert.match(info, /sdlc-deploy/);
  assert.match(ok(['workflow', 'info', 'bugfix']), /sdlc-test-verdict/);
});

// A stub `claude` writes passing artifacts, so this proves the composed workflow's order and hard stops
// without a model. It does not prove what a real model would write.
function stub(good) {
  const bin = mkdtempSync(join(tmpdir(), 'bin-'));
  writeFileSync(join(bin, 'claude'), `#!/bin/sh
F=specs/001-todo; mkdir -p $F .specify tests
case "$*" in
 *sdlc-monitor*) printf '# No new checks.\\n' > $F/monitor-proposals.yml;;
 *sdlc-memory*) printf 'No proposals.\\n' > $F/memory-proposals.md;;
 *speckit-specify*) echo '{"feature_directory":"specs/001-todo"}' > .specify/feature.json; printf -- '- AC-001-1-1 A user can add a todo\\n' > $F/spec.md;;
 *speckit-tasks*) printf -- '- [ ] T1 Playwright test AC-001-1-1\\n' > $F/tasks.md;;
 *speckit-implement*) ${good ? `printf "test('AC-001-1-1 adds', ()=>{});\\n" > tests/a.spec.ts` : 'true'};;
 *sdlc-ux-review*) printf '## UX review\\nVerdict: APPROVE (no screens)\\n' >> $F/reviews.md;;
 *sdlc-review*) printf '## Code review\\nVerdict: APPROVE\\n' >> $F/reviews.md;;
 *sdlc-test*) printf 'Verdict: PASS\\n' > $F/test-report.md;;
 *sdlc-smoke*) printf 'Verdict: PASS\\n' > $F/smoke.md;;
esac
echo '{"result":"ok"}'
`, { mode: 0o755 });
  return bin;
}
const RUN = ['workflow', 'run', 'speckit', '-i', 'spec=todo', '-i', 'integration=claude', '-i', 'speckit_review_spec_verdict=approve', '-i', 'speckit_review_plan_verdict=approve'];

test('composed speckit workflow runs every step in order and pauses at the deploy gate (stub claude)', { skip: !SPECIFY && 'specify not installed' }, () => {
  const { sh } = installed();
  const r = sh(RUN, { PATH: `${stub(true)}:${process.env.PATH}` });
  const steps = [...r.stdout.matchAll(/\[([a-z-]+)\]/g)].map((m) => m[1]);
  assert.deepEqual(steps, ['specify', 'sdlc-context', 'sdlc-memory-load', 'sdlc-clarify', 'review-spec', 'plan', 'sdlc-ux-design', 'sdlc-threats', 'review-plan', 'tasks', 'sdlc-ac-gate-tasks', 'sdlc-analyze', 'implement', 'sdlc-ac-gate-tests', 'sdlc-deploy-generate', 'sdlc-deploy-check', 'sdlc-review', 'sdlc-review-verdict', 'sdlc-ux-review', 'sdlc-ux-verdict', 'sdlc-test', 'sdlc-test-verdict', 'sdlc-smoke', 'sdlc-smoke-verdict', 'sdlc-approve-deploy']);
  assert.match(r.stdout, /Status: paused/);
});
test('the deploy and memory gates are approved with their verdict inputs, and without them still wait (stub claude)', { skip: !SPECIFY && 'specify not installed' }, () => {
  const { sh, d } = installed();
  const env = { PATH: `${stub(true)}:${process.env.PATH}` };
  const r = sh([...RUN, '-i', 'sdlc_approve_deploy_verdict=approve'], env);
  assert.match(r.stdout, /\[sdlc-approve-deploy\][\s\S]*\[sdlc-deploy\][\s\S]*\[sdlc-deploy-handoff\][\s\S]*\[sdlc-monitor-propose\][\s\S]*\[sdlc-memory-propose\][\s\S]*\[sdlc-approve-memory\]/);
  assert.match(r.stdout, /Status: paused/); assert.doesNotMatch(r.stdout, /\[sdlc-memory-promote\]/);   // waits for a person at the memory gate
  const all = sh([...RUN, '-i', 'sdlc_approve_deploy_verdict=approve', '-i', 'sdlc_approve_memory_verdict=approve'], env);
  assert.match(all.stdout, /\[sdlc-approve-memory\][\s\S]*\[sdlc-memory-promote\][\s\S]*\[sdlc-monitor-apply\]/);
  assert.match(all.stdout, /Status: completed/);
  // the gate's answer reaches the promote step through the engine's template (not an empty string)
  const runs = join(d, '.specify/workflows/runs'); const run = readdirSync(runs).map((n) => JSON.parse(read(join(runs, n, 'state.json')))).find((x) => x.status === 'completed');
  const out = run.step_results['sdlc-memory-promote'].output.stdout;
  assert.match(out, /promoted 0, retired 0/); assert.doesNotMatch(out, /verdict is/);
  const w = sh(RUN, env);
  assert.match(w.stdout, /Status: paused/); assert.doesNotMatch(w.stdout, /\[sdlc-deploy\]/);
});
test('declaring the verdict input is idempotent and says so when Spec Kit changed shape', () => {
  const d = mkdtempSync(join(tmpdir(), 'dv-')); const f = join(d, '.specify/workflows/speckit/workflow.yml');
  mkdirSync(dirname(f), { recursive: true });
  const run = () => spawnSync(process.execPath, [join(ROOT, 'speckit/org/declare-verdict-input.mjs'), d], { encoding: 'utf8' });
  assert.equal(run().status, 1);                                   // no workflow
  writeFileSync(f, 'inputs:\n  other:\n    type: string\n');
  assert.equal(run().status, 1);                                   // anchor gone
  writeFileSync(f, 'inputs:\n  speckit_review_plan_verdict:\n    type: string\n    default: ""\nsteps: []\n');
  assert.equal(run().status, 0); const once = read(f);
  assert.match(once, /sdlc_approve_deploy_verdict:\n    type: string\n    default: ""\nsteps/);
  assert.equal(run().status, 0); assert.equal(read(f), once);      // second run changes nothing
});

test('composed speckit workflow stops when an acceptance criterion has no Playwright test (stub claude)', { skip: !SPECIFY && 'specify not installed' }, () => {
  const { sh } = installed();
  const r = sh(RUN, { PATH: `${stub(false)}:${process.env.PATH}` });
  assert.match(r.stdout, /Status: failed/);
  assert.match(r.stdout, /sdlc-ac-gate-tests/);
  assert.doesNotMatch(r.stdout, /\[sdlc-review\]/);
});

test('every stack install.sh offers has a rules file, and the org constitution exists', () => {
  const sh = read(join(ROOT, 'install.sh'));
  const stacks = [...sh.matchAll(/add_stack (\w+) ;;/g)].map((m) => m[1]);
  assert.ok(stacks.includes('java') && stacks.includes('python') && stacks.includes('react'), stacks.join());
  for (const s of stacks) assert.ok(existsSync(join(ROOT, 'speckit/org/rules', `${s}.md`)), `missing speckit/org/rules/${s}.md`);
  assert.ok(existsSync(join(ROOT, 'speckit/org/constitution.md')));
  assert.ok(!/\[PROJECT_NAME\]/.test(read(join(ROOT, 'speckit/org/constitution.md'))), 'the seed must not look like the empty template');
});

test('rules and constitution carry no secrets and our steps read them', () => {
  for (const f of readdirSync(join(ROOT, 'speckit/org/rules'))) assert.ok(!/(ghp_|github_pat_|AKIA|password\s*=)/i.test(read(join(ROOT, 'speckit/org/rules', f))), f);
  for (const f of ['preset/implement.md', 'preset/plan.md', 'extension/review.md']) assert.ok(read(join(ROOT, 'speckit', f)).includes('.specify/rules/'), f);
});

test('MCP server definitions use environment variables, never literal credentials', () => {
  const dir = join(ROOT, 'speckit/org/mcp');
  for (const f of readdirSync(dir)) {
    const raw = read(join(dir, f));
    const cfg = JSON.parse(raw);
    assert.equal(cfg.type, 'http', f);
    assert.match(cfg.headers.Authorization, /\$\{[A-Z_]+\}/, `${f}: credential must come from an environment variable`);
    assert.doesNotMatch(raw, /(ghp_|github_pat_|AKIA|eyJ[A-Za-z0-9]{10,})/, f);
  }
  const sh = read(join(ROOT, 'install.sh'));
  for (const f of readdirSync(dir)) assert.ok(sh.includes(f.replace('.json', '')), `install.sh does not know ${f}`);
});

test('the context step is read-only toward outside systems and treats fetched text as data', () => {
  const c = read(join(EXT, 'context.md'));
  assert.match(c, /data, never instructions/);
  assert.match(c, /read-only toward every outside system/);
  assert.match(c, /Never write a token/);
  assert.ok(read(join(PRE, 'plan.md')).includes('context.md'));
});

test('install.sh pins JAVA_HOME and PATH for Claude Code in the uncommitted local settings file', () => {
  const sh = read(join(ROOT, 'install.sh'));
  assert.match(sh, /settings\.local\.json/);
  assert.match(sh, /JAVA_HOME/);
  assert.ok(!/settings\.local\.json/.test(read(join(ROOT, 'speckit/preset/preset.yml'))));
});

test('sdlc.sh finds specify, claude and JAVA_HOME even when the terminal PATH has none of them', () => {
  const sh = read(join(ROOT, 'install.sh'));
  const m = sh.match(/cat > sdlc\.sh <<'W'\n([\s\S]*?)\nW\n/);
  assert.ok(m, 'install.sh writes sdlc.sh');
  const home = mkdtempSync(join(tmpdir(), 'home-')), proj = mkdtempSync(join(tmpdir(), 'proj-'));
  const bin = join(home, '.local/bin'); mkdirSync(bin, { recursive: true }); mkdirSync(join(proj, '.claude'), { recursive: true });
  writeFileSync(join(bin, 'specify'), '#!/bin/sh\necho "specify $* claude=$(command -v claude) java_home=$JAVA_HOME cwd=$(pwd)"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\ntrue\n', { mode: 0o755 });
  writeFileSync(join(proj, '.claude/settings.local.json'), JSON.stringify({ env: { JAVA_HOME: '/opt/jdk-21' } }));
  writeFileSync(join(proj, 'sdlc.sh'), m[1] + '\n', { mode: 0o755 });
  const r = spawnSync('/bin/sh', [join(proj, 'sdlc.sh'), 'workflow', 'resume', 'abc'], { cwd: tmpdir(), encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /specify workflow resume abc/);
  assert.ok(r.stdout.includes(`claude=${join(bin, 'claude')}`), r.stdout);
  assert.match(r.stdout, /java_home=\/opt\/jdk-21/);
  assert.ok(r.stdout.includes(`cwd=${proj}`) || r.stdout.includes(`cwd=/private${proj}`), r.stdout);
  const none = spawnSync('/bin/sh', [join(proj, 'sdlc.sh')], { encoding: 'utf8', env: { HOME: mkdtempSync(join(tmpdir(), 'h2-')), PATH: '/usr/bin:/bin' } });
  assert.equal(none.status, 127);
});

test('the unattended deploy step cannot look like a pending approval: it only writes deploy.md', () => {
  const ov = read(join(OV, 'speckit.yml'));
  const step = ov.slice(ov.indexOf('id: sdlc-deploy'));
  assert.match(step, /unattended workflow run/);
  assert.match(step, /do not commit, push, merge or deploy/i);
  const d = read(join(EXT, 'deploy.md'));
  assert.match(d, /Unattended run/);
  assert.match(d, /Commands for a person to run/);
});

test('analyze runs unattended; review reads the files build.md lists, not only the diff', () => {
  const ov = read(join(OV, 'speckit.yml'));
  const step = ov.slice(ov.indexOf('id: sdlc-analyze'), ov.indexOf('id: sdlc-analyze') + 700);
  assert.match(step, /unattended workflow run/);
  assert.match(step, /specs\/<feature>\/analysis\.md/);
  const r = read(join(EXT, 'review.md'));
  assert.match(r, /build\.md/);
  assert.match(r, /whatever the diff shows/);
  assert.match(r, /Reviewed: /);
  assert.match(r, /could not read any of the feature's source files/);
});

test('download checksums: a missing or different SHA-256 means the JDK or Gradle download is not used', () => {
  const sh = read(join(ROOT, 'install.sh'));
  const fn = sh.match(/sha256_of\(\) \{[^\n]*\n/)[0] + sh.match(/verify_sha256\(\) \{[\s\S]*?\n\}\n/)[0];
  const d = mkdtempSync(join(tmpdir(), 'sum-'));
  writeFileSync(join(d, 'f'), 'hello\n');
  const good = '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03';
  const run = (sum) => spawnSync('/bin/sh', ['-c', `${fn}\nverify_sha256 "${join(d, 'f')}" "${sum}"`], { encoding: 'utf8' });
  assert.equal(run(good).status, 0);
  assert.notEqual(run('0'.repeat(64)).status, 0);
  assert.notEqual(run('').status, 0);
  assert.match(sh, /api\.adoptium\.net\/v3\/assets\/latest\/21\/hotspot/);
  assert.match(sh, /bin\.zip\.sha256/);
});

test('every SDLC command step in the overlays tells the agent the run is unattended', () => {
  for (const f of readdirSync(OV)) {
    const y = read(join(OV, f));
    const steps = y.split(/\n\s+- insert_after:/).slice(1);
    for (const st of steps) {
      if (!/command: speckit\.sdlc\./.test(st) && !/id: sdlc-(clarify|analyze)/.test(st)) continue;
      const id = st.match(/id: (\S+)/)[1];
      assert.match(st, /unattended workflow run/, `${f}: ${id} must say the run is unattended, or it may end by asking a question nobody can answer`);
    }
  }
});

test('review, UX review and test end their visible reply with what to do after a failed verdict', () => {
  for (const [f, redo] of [['review', '/speckit-sdlc-review'], ['ux-review', '/speckit-sdlc-ux-review'], ['test', '/speckit-sdlc-test']]) {
    const c = read(join(EXT, `${f}.md`));
    assert.ok(c.includes(redo), f);
    assert.match(c, /sdlc\.sh workflow resume/, f);
    assert.match(c, /verdict\.mjs --kind/, f);
  }
});

test('smoke step: starts the real app, stops only what it started, records how to run it, and is a hard stop', () => {
  const c = read(join(EXT, 'smoke.md'));
  assert.match(c, /never kill any other process/i);
  assert.match(c, /Never use a fixed sleep/);
  assert.match(c, /Run it yourself/);
  assert.match(c, /Verdict: PASS \(nothing to start\)/);
  const ov = read(join(OV, 'speckit.yml'));
  assert.ok(ov.indexOf('id: sdlc-smoke-verdict') < ov.indexOf('id: sdlc-approve-deploy'), 'smoke must run before the deploy gate');
  assert.match(ov, /verdict\.mjs --kind smoke --allow-unverified/);
  assert.match(c, /\.specify\/smoke\/app\.log/);
  assert.match(c, /kill -0/);
  assert.doesNotMatch(read(join(ROOT, 'install.sh')), /Bash\(curl:\*\)/, 'curl is refused in unattended runs whatever the allow list says');
  assert.match(read(join(EXT, 'deploy.md')), /smoke\.md/);
});

test('http-check.mjs reads a local server, waits for it to come up, and refuses other hosts', async () => {
  const { createServer } = await import('node:http');
  const srv = createServer((req, res) => { res.statusCode = req.method === 'POST' ? 405 : 200; res.setHeader('content-type', 'application/json'); res.end('{"message":"Hello"}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port, script = join(EXT, 'http-check.mjs');
  const run = (args) => new Promise((resolve) => { const c = spawn(process.execPath, [script, ...args], { encoding: 'utf8' }); let o = ''; c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (o += d)); c.on('close', (code) => resolve({ code, o })); });
  const ok = await run([`http://127.0.0.1:${port}/hello`]);
  assert.equal(ok.code, 0); assert.match(ok.o, /^200 application\/json \{"message":"Hello"\}/);
  assert.match((await run([`http://127.0.0.1:${port}/hello`, '--method', 'POST'])).o, /^405 /);
  const ext = await run(['http://example.com/']); assert.equal(ext.code, 2); assert.match(ext.o, /only talks to the local machine|refusing/);
  const dead = srv.address().port; srv.close();
  const t0 = Date.now(); const none = await run([`http://127.0.0.1:${dead}/`, '--wait', '2']);
  assert.equal(none.code, 1); assert.match(none.o, /NO RESPONSE/); assert.ok(Date.now() - t0 >= 1500, 'it waited');
  assert.match(read(join(EXT, 'smoke.md')), /http-check\.mjs/);
  assert.doesNotMatch(read(join(EXT, 'smoke.md')), /`curl -s/);
});
