import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { generate, detectPackaging, detectBuild, MARKER } from '../speckit/org/deploy/generate.mjs';
import { setValue, validate, parse } from '../speckit/extension/deploy-config.mjs';
import { pickArtifact, buildCommand, containerName, readState, freePort } from '../speckit/extension/deploy-local.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => mkdtempSync(join(tmpdir(), 'sdlc-deploy-'));
const proj = (files) => { const d = tmp(); for (const [f, c] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), c); } return d; };
const WF = '.github/workflows/deploy.yml';
const yamlLoad = (file) => { // PyYAML, present because Spec Kit needs it; skip the structural checks when it is not
  const r = spawnSync('python3', ['-c', 'import sys,json,yaml;print(json.dumps(yaml.safe_load(open(sys.argv[1]))))', file], { encoding: 'utf8' });
  return r.status === 0 ? JSON.parse(r.stdout) : null;
};

test('packaging and build tool are detected from the build files', () => {
  assert.equal(detectPackaging(proj({ 'build.gradle': "plugins { id 'war' }" })), 'war');
  assert.equal(detectPackaging(proj({ 'build.gradle.kts': 'plugins { war }' })), 'war');
  assert.equal(detectPackaging(proj({ 'build.gradle': "plugins { id 'ear' }" })), 'ear');
  assert.equal(detectPackaging(proj({ 'build.gradle': "plugins { id 'org.springframework.boot' version '4.0.0' }" })), 'jar');
  assert.equal(detectPackaging(proj({ 'pom.xml': '<project><parent><packaging>pom</packaging></parent><packaging>war</packaging></project>' })), 'war');
  assert.equal(detectPackaging(proj({ 'pom.xml': '<project><artifactId>x</artifactId></project>' })), 'jar');
  assert.equal(detectBuild(proj({ 'pom.xml': '<project/>' })), 'maven');
  assert.equal(detectBuild(proj({ 'build.gradle': '' })), 'gradle');
  assert.equal(detectBuild(proj({ 'package.json': '{}' })), null);
});

for (const [packaging, from] of [['jar', 'eclipse-temurin'], ['war', 'tomcat:11'], ['ear', 'wildfly']]) {
  for (const build of ['gradle', 'maven']) {
    test(`pipeline for ${build} ${packaging}: both clouds, pinned actions, health checks, no secrets`, () => {
      const d = proj(build === 'maven' ? { 'pom.xml': '<project/>' } : { 'build.gradle': '' });
      const r = generate(d, { clouds: ['aws', 'azure'], packaging });
      assert.equal(r.status, 'written');
      const wf = readFileSync(join(d, WF), 'utf8');
      assert.ok(wf.startsWith(MARKER));
      assert.match(readFileSync(join(d, 'deploy/Dockerfile'), 'utf8'), new RegExp(from));
      assert.doesNotMatch(wf, /@@/, 'an unfilled placeholder is left');
      for (const m of wf.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)) assert.match(m[1], /@[0-9a-f]{40}$/, `unpinned: ${m[1]}`);
      assert.doesNotMatch(wf, /pull_request/);
      assert.doesNotMatch(wf, /AKIA[0-9A-Z]{12}|ghp_|github_pat_|password:\s*\S/i);
      assert.match(wf, new RegExp(`PACKAGING: ${packaging}`));
      const y = yamlLoad(join(d, WF));
      if (!y) return;
      assert.deepEqual(Object.keys(y.jobs), ['plan', 'build', 'deploy-aws-dev', 'deploy-aws-production', 'deploy-azure-dev', 'deploy-azure-production']);
      assert.deepEqual(y.permissions, { contents: 'read' });
      assert.equal(y.jobs.build.permissions['id-token'], undefined);
      for (const [name, j] of Object.entries(y.jobs).filter(([n]) => n.startsWith('deploy-'))) {
        assert.equal(j.permissions['id-token'], 'write', name);
        assert.equal(j.environment, name.endsWith('production') ? 'production' : 'dev');
        assert.ok(j.steps.some((s) => s.name === 'Health check'), `${name}: health check`);
        assert.ok(j.steps.some((s) => s.name?.startsWith('Roll back') && String(s.if).includes('failure()')), `${name}: rollback`);
      }
      assert.deepEqual(y.jobs['deploy-aws-production'].needs, ['plan', 'deploy-aws-dev']);
      assert.deepEqual(y.jobs['deploy-azure-production'].needs, ['plan', 'deploy-azure-dev']);
      assert.match(y.jobs['deploy-azure-dev'].if, /plan\.outputs\.deploy == 'true' && needs\.plan\.outputs\.azure == 'true'/);
      assert.match(y.jobs['deploy-aws-production'].if, /outputs\.production == 'true'/);
      assert.equal(y.jobs.plan.permissions['id-token'], undefined);
      assert.ok((y.on ?? y.true).push.tags.includes('v*'));
      assert.ok('workflow_dispatch' in (y.on ?? y.true));
    });
  }
}

test('one cloud only, and local only', () => {
  const d = proj({ 'build.gradle': '' });
  generate(d, { clouds: ['aws'], packaging: 'jar' });
  const wf = readFileSync(join(d, WF), 'utf8');
  assert.match(wf, /deploy-aws-production/); assert.doesNotMatch(wf, /deploy-azure|azure\/login/); assert.match(wf, /options: \[all, aws\]/);
  const l = proj({ 'build.gradle': '' });
  const r = generate(l, { clouds: [], packaging: 'war' });
  assert.equal(r.localOnly, true);
  assert.ok(existsSync(join(l, 'deploy/Dockerfile')));
  assert.ok(!existsSync(join(l, WF)), 'no workflow without a cloud');
  assert.match(readFileSync(join(l, '.specify/sdlc-deploy'), 'utf8'), /packaging=war\nclouds=\n/);
  assert.match(readFileSync(join(l, '.gitignore'), 'utf8'), /deploy\/app\./);
});

test('Artifactory publish and checked download are added only when asked', () => {
  const on = proj({ 'build.gradle': '' }); generate(on, { clouds: ['aws', 'azure'], packaging: 'war', artifactory: true });
  const w1 = readFileSync(join(on, WF), 'utf8');
  assert.match(w1, /Publish to Artifactory/); assert.equal((w1.match(/Download the published file from Artifactory/g) || []).length, 4);
  assert.match(w1, /sha256sum --check/);
  assert.match(w1, /secrets\.ARTIFACTORY_TOKEN/); assert.doesNotMatch(w1, /ARTIFACTORY_TOKEN:\s*[^$\s]/);
  const off = proj({ 'build.gradle': '' }); generate(off, { clouds: ['aws'], packaging: 'war' });
  assert.doesNotMatch(readFileSync(join(off, WF), 'utf8'), /Artifactory/);
  assert.match(readFileSync(join(on, '.specify/deploy-setup.md'), 'utf8'), /ARTIFACTORY_TOKEN/);
  const y = yamlLoad(join(on, WF)); if (y) assert.ok(y.jobs.build.steps.some((s) => s.name === 'Publish to Artifactory'));
});

test('a workflow or Dockerfile you took over (marker removed) is never rewritten', () => {
  const d = proj({ 'build.gradle': '' });
  generate(d, { clouds: ['aws'], packaging: 'jar' });
  writeFileSync(join(d, WF), 'name: mine\n'); writeFileSync(join(d, 'deploy/Dockerfile'), 'FROM scratch\n');
  const r = generate(d, { clouds: ['aws'], packaging: 'war' });
  assert.equal(r.workflowKept, true); assert.equal(r.dockerfileKept, true);
  assert.equal(readFileSync(join(d, WF), 'utf8'), 'name: mine\n');
  assert.equal(readFileSync(join(d, 'deploy/Dockerfile'), 'utf8'), 'FROM scratch\n');
  generate(proj({ 'build.gradle': '' }), { clouds: ['aws'] }); // a rerun with the marker rewrites (no throw)
});

test('non-Java projects and unsupported packaging write nothing', () => {
  const d = proj({ 'package.json': '{}' });
  assert.equal(generate(d, { clouds: ['aws'] }).status, 'skipped');
  assert.ok(!existsSync(join(d, '.github')));
  assert.equal(generate(proj({ 'build.gradle': '' }), { clouds: ['aws'], packaging: 'rar' }).status, 'skipped');
});

test('the generator CLI writes the files', () => {
  const d = proj({ 'pom.xml': '<project><packaging>war</packaging></project>' });
  const r = spawnSync(process.execPath, [join(ROOT, 'speckit/org/deploy/generate.mjs'), d, '--clouds', 'aws,azure'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /maven, war, aws\+azure/);
  assert.ok(existsSync(join(d, WF)));
});

test('local deploy: finds the built file, picks the build command, names the container', async () => {
  const g = proj({ 'build/libs/app-1.0.jar': 'x', 'build/libs/app-1.0-plain.jar': 'x', 'build/libs/app-1.0.war': 'x' });
  assert.match(pickArtifact(g, 'gradle', 'jar'), /app-1\.0\.jar$/);
  assert.match(pickArtifact(g, 'gradle', 'war'), /app-1\.0\.war$/);
  assert.equal(pickArtifact(g, 'gradle', 'ear'), null);
  const m = proj({ 'target/a.war.original': 'x', 'target/a.war': 'x' });
  assert.match(pickArtifact(m, 'maven', 'war'), /a\.war$/);
  assert.deepEqual(buildCommand(proj({ gradlew: '' }), 'gradle')[0], './gradlew');
  assert.deepEqual(buildCommand(proj({}), 'gradle')[0], 'gradle');
  assert.deepEqual(buildCommand(proj({ mvnw: '' }), 'maven')[0], './mvnw');
  assert.ok(buildCommand(proj({}), 'maven')[1].includes('-DskipTests'));
  assert.match(containerName('/x/My App'), /^sdlc-local-my-app$/);
  assert.deepEqual(readState(proj({ '.specify/sdlc-deploy': 'build=maven\npackaging=ear\nclouds=aws\n' })), { build: 'maven', packaging: 'ear', clouds: 'aws' });
  assert.ok((await freePort(18000)) >= 18000);
});

test('local deploy refuses a war without Docker, and stops via docker rm', () => {
  const d = proj({ 'build.gradle': '', '.specify/sdlc-deploy': 'build=gradle\npackaging=war\nclouds=\n' });
  const script = join(ROOT, 'speckit/extension/deploy-local.mjs');
  const r = spawnSync(process.execPath, [script, '--no-docker'], { cwd: d, encoding: 'utf8' });
  assert.equal(r.status, 1); assert.match(r.stderr, /needs Docker/);
  const bin = proj({ docker: '#!/bin/sh\necho "$@" >> "$0.log"\nexit 0\n' });
  spawnSync('chmod', ['+x', join(bin, 'docker')]);
  const s = spawnSync(process.execPath, [script, '--stop'], { cwd: d, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(s.status, 0); assert.match(readFileSync(join(bin, 'docker.log'), 'utf8'), /rm -f sdlc-local-/);
});

test('install.sh wires the deploy flags and never installs a cloud CLI', () => {
  const sh = readFileSync(join(ROOT, 'install.sh'), 'utf8');
  for (const f of ['--deploy', '--packaging', '--artifactory']) assert.ok(sh.includes(f), f);
  assert.ok(sh.includes('speckit/org/deploy/generate.mjs'));
  assert.doesNotMatch(sh, /(brew|apt-get|dnf|pip3?|npm) install[^\n]*(awscli|azure-cli|aws-cli)/);
  assert.doesNotMatch(sh, /Bash\(docker:/, 'the agent is not given docker; a person runs deploy-local');
  assert.ok(readdirSync(join(ROOT, 'speckit/org/deploy')).filter((f) => f.startsWith('Dockerfile.')).length === 3);
});

// Run the generated "Decide whether and where to deploy" script for real, in a throwaway git repo.
function plan({ conf, message = 'change', event = 'push', refType = 'tag', inputs = {}, clouds = ['aws', 'azure'], withProvision = false }) {
  const d = proj({ 'build.gradle': '' }); generate(d, { clouds, packaging: 'war' });
  if (conf === null) spawnSync('rm', [join(d, 'deploy/deploy.conf')]); else if (conf) writeFileSync(join(d, 'deploy/deploy.conf'), conf);
  const wf = readFileSync(join(d, WF), 'utf8');
  const step = wf.split('      - name: Decide whether and where to deploy\n')[1].split('        run: |\n')[1].split(/\n  build:\n/)[0];
  const script = step.split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
  const git = (...a) => spawnSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', message);
  const out = join(d, 'out.txt');
  const r = spawnSync('sh', ['-c', script], { cwd: d, encoding: 'utf8', env: { ...process.env, EVENT: event, REF_TYPE: refType, IN_DEPLOY: inputs.deploy ?? '', IN_TARGET: inputs.target ?? '', IN_PRODUCTION: inputs.production ?? '', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(d, 'sum.txt') } });
  assert.equal(r.status, 0, r.stderr);
  const o = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').map((l) => l.split('='))); if (!withProvision) delete o.provision; return o;
}
const ALL = { deploy: 'true', aws: 'true', azure: 'true', production: 'true' };

test('plan: the committed flag file decides, and the default is to deploy to every generated cloud on a tag', () => {
  assert.deepEqual(plan({ conf: null }), ALL);
  assert.deepEqual(plan({}), ALL);
  assert.deepEqual(plan({ conf: 'DEPLOY=no\nTARGETS=aws\n' }), { deploy: 'false', aws: 'false', azure: 'false', production: 'true' });
  assert.deepEqual(plan({ conf: 'DEPLOY=yes\nTARGETS=azure\nPRODUCTION=no\n' }), { deploy: 'true', aws: 'false', azure: 'true', production: 'false' });
  assert.equal(plan({ conf: 'DEPLOY=yes\r\nTARGETS=aws,azure\r\n' }).azure, 'true', 'comma list and CRLF');
});
test('plan: the commit message can skip or pick a target for one commit', () => {
  assert.equal(plan({ message: 'fix typo [skip deploy]' }).deploy, 'false');
  const o = plan({ message: 'ship it [deploy aws]' });
  assert.equal(o.aws, 'true'); assert.equal(o.azure, 'false');
  assert.equal(plan({ message: 'x [deploy aws,azure]' }).azure, 'true');
});
test('plan: a push to main builds and tests but deploys only with ON_PUSH=yes, and never to production', () => {
  assert.deepEqual(plan({ event: 'push', refType: 'branch' }), { deploy: 'false', aws: 'false', azure: 'false', production: 'false' });
  assert.deepEqual(plan({ event: 'push', refType: 'branch', conf: 'ON_PUSH=yes\nTARGETS=aws\n' }), { deploy: 'true', aws: 'true', azure: 'false', production: 'false' });
});
test('plan: a manual run uses what was chosen, not the file', () => {
  const m = (inputs, conf) => plan({ event: 'workflow_dispatch', refType: 'branch', inputs, conf });
  assert.deepEqual(m({ deploy: 'true', target: 'azure', production: 'false' }, 'DEPLOY=no\n'), { deploy: 'true', aws: 'false', azure: 'true', production: 'false' });
  assert.deepEqual(m({ deploy: 'true', target: 'all', production: 'true' }), ALL);
  assert.equal(m({ deploy: 'false', target: 'all', production: 'true' }).aws, 'false');
});
test('plan with one cloud generated never turns the other on', () => {
  assert.equal(plan({ clouds: ['aws'] }).aws, 'true');
});

test('deploy.conf is seeded once and then belongs to you; deploy-config edits it and keeps the comments', () => {
  const d = proj({ 'build.gradle': '' }); generate(d, { clouds: ['aws'], packaging: 'jar' });
  const f = join(d, 'deploy/deploy.conf');
  writeFileSync(f, readFileSync(f, 'utf8').replace('DEPLOY=yes', 'DEPLOY=no'));
  generate(d, { clouds: ['aws'], packaging: 'jar' });
  assert.match(readFileSync(f, 'utf8'), /DEPLOY=no/, 'a rerun did not overwrite your choice');
  const cli = (...a) => spawnSync(process.execPath, [join(ROOT, 'speckit/extension/deploy-config.mjs'), ...a], { cwd: d, encoding: 'utf8' });
  assert.equal(cli('--deploy', 'yes', '--production', 'no').status, 0);
  const t = readFileSync(f, 'utf8');
  assert.match(t, /^DEPLOY=yes$/m); assert.match(t, /^PRODUCTION=no$/m); assert.match(t, /^# yes or no/m);
  const bad = cli('--targets', 'azure');
  assert.equal(bad.status, 2); assert.match(bad.stderr, /not set up/);
  assert.equal(cli('--deploy', 'maybe').status, 2);
  assert.equal(cli().status, 0);
  assert.equal(setValue('A=1\n', 'ON_PUSH', 'yes'), 'A=1\nON_PUSH=yes\n');
  assert.equal(validate('TARGETS', 'aws, azure', ['aws', 'azure']), 'aws azure');
  assert.deepEqual(parse('DEPLOY=yes\n#x\n'), { DEPLOY: 'yes' });
});

test('plan: PROVISION is auto by default, accepts yes and no, and falls back to auto for anything else', () => {
  assert.equal(plan({ withProvision: true }).provision, 'auto'); assert.equal(plan({ conf: null, withProvision: true }).provision, 'auto');
  assert.equal(plan({ conf: 'PROVISION=no\n', withProvision: true }).provision, 'no'); assert.equal(plan({ conf: 'PROVISION=yes\n', withProvision: true }).provision, 'yes'); assert.equal(plan({ conf: 'PROVISION=maybe\n', withProvision: true }).provision, 'auto');
});
