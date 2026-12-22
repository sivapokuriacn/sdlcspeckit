#!/usr/bin/env node
// Deploy the app on THIS machine, the same way the pipeline will deploy it, before you push. Node 20, no dependencies.
//   node .specify/extensions/sdlc/deploy-local.mjs [--packaging jar|war|ear] [--port 8080] [--no-build] [--no-docker] [--stop]
// Builds the app (tests are skipped here; CI runs them), copies the file to deploy/app.<packaging>, builds deploy/Dockerfile into an
// image, runs it as container `sdlc-local-<folder>`, waits for the health URL and prints the address. --stop removes the container.
// Without Docker a jar can still run with `java -jar` (--no-docker); a war or ear needs Docker (Tomcat or WildFly).
import { realpathSync as __rp } from 'node:fs';   // compare real paths: a project under a symlink (macOS /tmp) still runs
import { existsSync, readFileSync, readdirSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

export function readState(root) {
  const f = join(root, '.specify', 'sdlc-deploy');
  const s = {};
  if (existsSync(f)) for (const l of readFileSync(f, 'utf8').split('\n')) { const m = l.match(/^(\w+)=(.*)$/); if (m) s[m[1]] = m[2].trim(); }
  return s;
}
// The file the build made: Gradle build/libs, Maven target. Never the `-plain` or `.original` helper files.
export function pickArtifact(root, build, packaging) {
  const dirs = build === 'maven' ? ['target'] : ['build/libs'];
  for (const d of dirs) {
    const dir = join(root, d);
    if (!existsSync(dir)) continue;
    const hits = readdirSync(dir).filter((n) => n.endsWith(`.${packaging}`) && !n.includes('-plain.') && !n.endsWith('.original'))
      .sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
    if (hits.length) return join(dir, hits[0]);
  }
  return null;
}
export function buildCommand(root, build) {
  if (build === 'maven') return existsSync(join(root, 'mvnw')) ? ['./mvnw', ['-B', '-q', 'package', '-DskipTests']] : ['mvn', ['-B', '-q', 'package', '-DskipTests']];
  return existsSync(join(root, 'gradlew')) ? ['./gradlew', ['assemble', '-q']] : ['gradle', ['assemble', '-q']];
}
export const containerName = (root) => `sdlc-local-${basename(resolve(root)).toLowerCase().replace(/[^a-z0-9_.-]/g, '-')}`;
export function freePort(start) {
  return new Promise((ok, no) => {
    const t = (p) => { const s = createServer(); s.once('error', () => (p < start + 50 ? t(p + 1) : no(new Error('no free port')))); s.listen(p, '127.0.0.1', () => s.close(() => ok(p))); };
    t(start);
  });
}
const run = (cmd, args, o = {}) => spawnSync(cmd, args, { stdio: 'inherit', ...o });
const quiet = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });

async function main() {
  const a = process.argv.slice(2);
  const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const root = process.cwd();
  const st = readState(root);
  const packaging = opt('--packaging', st.packaging || 'jar');
  const build = st.build || (existsSync(join(root, 'pom.xml')) ? 'maven' : 'gradle');
  const name = containerName(root);
  const hasDocker = !a.includes('--no-docker') && quiet('docker', ['version', '--format', '{{.Server.Version}}']).status === 0;
  if (a.includes('--stop')) {
    if (hasDocker) { quiet('docker', ['rm', '-f', name]); console.log(`Removed container ${name} (if it existed).`); }
    else console.log('Docker is not available; a `java -jar` run stops with Ctrl+C.');
    return 0;
  }
  if (!['jar', 'war', 'ear'].includes(packaging)) { console.error(`unsupported packaging ${packaging}`); return 2; }
  if (!hasDocker && packaging !== 'jar') { console.error(`A ${packaging} needs Docker here (it runs on ${packaging === 'war' ? 'Tomcat' : 'WildFly'}). Start Docker Desktop or install Docker, then rerun.`); return 1; }
  if (!a.includes('--no-build')) {
    const [cmd, args] = buildCommand(root, build);
    console.log(`Building: ${cmd} ${args.join(' ')}`);
    if (run(cmd, args, { cwd: root }).status !== 0) { console.error('The build failed; nothing was deployed.'); return 1; }
  }
  const art = pickArtifact(root, build, packaging);
  if (!art) { console.error(`No .${packaging} file in ${build === 'maven' ? 'target' : 'build/libs'}. Check the packaging (cat .specify/sdlc-deploy).`); return 1; }
  mkdirSync(join(root, 'deploy'), { recursive: true });
  copyFileSync(art, join(root, 'deploy', `app.${packaging}`));
  const port = await freePort(Number(opt('--port', 8080)));
  const healthPath = process.env.HEALTH_PATH || '/actuator/health';
  const url = `http://localhost:${port}${healthPath}`;
  let child = null;
  if (hasDocker) {
    if (!existsSync(join(root, 'deploy', 'Dockerfile'))) { console.error('deploy/Dockerfile is missing. Rerun install.sh with --deploy aws,azure.'); return 1; }
    const image = `${name}:dev`;
    if (run('docker', ['build', '-f', 'deploy/Dockerfile', '-t', image, '.'], { cwd: root }).status !== 0) { console.error('docker build failed.'); return 1; }
    quiet('docker', ['rm', '-f', name]);
    const r = quiet('docker', ['run', '-d', '--name', name, '-p', `127.0.0.1:${port}:8080`, image]);
    if (r.status !== 0) { console.error(`docker run failed: ${r.stderr}`); return 1; }
  } else {
    child = spawn('java', ['-jar', join(root, 'deploy', 'app.jar'), `--server.port=${port}`], { stdio: 'inherit' });
  }
  console.log(`Waiting for ${url} ...`);
  const check = spawnSync(process.execPath, [join(fileURLToPath(new URL('.', import.meta.url)), 'http-check.mjs'), url, '--wait', '180'], { encoding: 'utf8' });
  process.stdout.write(check.stdout);
  const expect = process.env.HEALTH_EXPECT || 'UP';
  const ok = check.status === 0 && /^2\d\d /.test(check.stdout) && check.stdout.includes(expect);
  if (!ok) {
    console.error(`HEALTH CHECK FAILED: ${url} did not answer 2xx with "${expect}".`);
    if (hasDocker) { console.error(`Logs: docker logs ${name}`); } else child?.kill();
    return 1;
  }
  console.log(`\nHEALTH CHECK PASSED. The app is running at http://localhost:${port}`);
  console.log(hasDocker ? `Stop it: node .specify/extensions/sdlc/deploy-local.mjs --stop    Logs: docker logs -f ${name}` : 'Running with java -jar: press Ctrl+C to stop.');
  if (child) await new Promise((r) => child.on('exit', r));
  return 0;
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) main().then((c) => process.exit(c));
