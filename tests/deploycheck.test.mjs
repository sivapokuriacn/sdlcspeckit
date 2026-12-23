import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { check, detect } from '../speckit/extension/deploy-check.mjs';
import { generate } from '../speckit/org/deploy/generate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GRADLE_JAR = "plugins {\n    id 'java'\n    id 'org.springframework.boot' version '4.2.1'\n}\n";
const GRADLE_WAR = "plugins {\n    id 'java'\n    id 'war'\n    id 'org.springframework.boot' version '4.2.1'\n}\n";
const proj = (build) => { const d = mkdtempSync(join(tmpdir(), 'dc-')); writeFileSync(join(d, 'build.gradle'), build); return d; };
const cli = (d) => spawnSync('node', [join(ROOT, 'speckit/extension/deploy-check.mjs')], { cwd: d, encoding: 'utf8' });

test('deploy-check: no deploy setup is skipped; a generated jar and a generated war project are consistent', () => {
  assert.match(check(proj(GRADLE_JAR)).skipped, /no deploy setup/);
  for (const [b, p] of [[GRADLE_JAR, 'jar'], [GRADLE_WAR, 'war']]) { const d = proj(b); generate(d, { clouds: [], packaging: 'auto' }); const r = check(d); assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.declared, p); assert.equal(r.image, p); assert.equal(cli(d).status, 0); }
});
test('deploy-check: the half-made war change (build.gradle war, setup and image still jar) is a mismatch with a fix', () => {
  const d = proj(GRADLE_JAR); generate(d, { clouds: [], packaging: 'auto' }); writeFileSync(join(d, 'build.gradle'), GRADLE_WAR);
  const r = check(d); assert.equal(r.ok, false); assert.match(r.problems.join(' '), /produces a WAR, but .specify\/sdlc-deploy says packaging=jar/);
  const c = cli(d); assert.equal(c.status, 1); assert.match(c.stderr, /--packaging war/); assert.match(c.stderr, /revert/);
  generate(d, { clouds: [], packaging: 'auto' }); assert.equal(check(d).ok, true, 'regenerating with the detected packaging makes it consistent'); assert.equal(cli(d).status, 0);
});
test('deploy-check: a Dockerfile you own is not compared, and an explicit packaging that disagrees with the build is caught', () => {
  const d = proj(GRADLE_WAR); generate(d, { clouds: [], packaging: 'war' }); writeFileSync(join(d, 'deploy/Dockerfile'), 'FROM tomcat\n'); const r = check(d); assert.equal(r.ok, true); assert.equal(r.ownedDockerfile, true);
  const e = proj(GRADLE_JAR); generate(e, { clouds: [], packaging: 'war' }); assert.equal(check(e).ok, false);
  assert.equal(detect(mkdtempSync(join(tmpdir(), 'none-'))), null);
});
test('wiring: the check is a hard-stop shell step before the review, and the review treats a passing check as the owner\'s decision', () => {
  const ov = readFileSync(join(ROOT, 'speckit/overlays/speckit.yml'), 'utf8'); const a = ov.indexOf('id: sdlc-deploy-check'); assert.ok(a > 0 && a < ov.indexOf('id: sdlc-review\n'));
  assert.match(ov.slice(a, a + 160), /type: shell[\s\S]*deploy-check\.mjs/);
  assert.match(readFileSync(join(ROOT, 'speckit/extension/review.md'), 'utf8'), /deploy-check\.mjs[\s\S]*owner's recorded decision[\s\S]*half made/);
  const g = spawnSync('node', [join(ROOT, 'speckit/org/deploy/generate.mjs'), proj(GRADLE_WAR), '--clouds', '', '--packaging', 'war'], { encoding: 'utf8' }); assert.match(g.stdout, /WAR packaging: .*Complexity Tracking/);
});

test('the deploy command tells the exact install flags and the AWS provisioning commands', () => {
  const d = readFileSync(join(ROOT, 'speckit/extension/deploy.md'), 'utf8');
  for (const x of ['<framework clone>/install.sh <this project folder> --deploy aws --packaging', 'deploy-config.mjs --deploy yes --targets aws', 'provision-aws.mjs --env dev', 'live-check.mjs', 'deploy/aws/stack.yml']) assert.ok(d.includes(x), x);
  assert.match(d, /not the project's own `sdlc-setup\.sh`/);
});
