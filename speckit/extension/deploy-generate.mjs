#!/usr/bin/env node
// Writes the deploy pipeline (GitHub Actions workflow, Dockerfile, CloudFormation templates) from inside the project, as a workflow step. Node 20, no dependencies.
//   node .specify/extensions/sdlc/deploy-generate.mjs [--clouds aws,azure] [--packaging auto|jar|war|ear] [--artifactory yes|no]
// Without flags it uses what install.sh recorded: .specify/sdlc-deploy (after an earlier run) or .specify/sdlc-deploy-want (chosen before the build file existed).
// No cloud chosen: nothing to do, exit 0. A cloud chosen but no build file: exit 1 (it runs after implement, so the app must exist). It never touches AWS or Docker.
import { realpathSync as __rp, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const kv = (t) => Object.fromEntries(String(t).split('\n').map((l) => l.match(/^(\w+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
export async function run(root, flags = {}, log = console.log, err = console.error) {
  const read = (f) => (existsSync(join(root, f)) ? kv(readFileSync(join(root, f), 'utf8')) : null);
  const want = read('.specify/sdlc-deploy-want'); const have = read('.specify/sdlc-deploy'); const s = { ...(have || {}), ...(want || {}) };
  const clouds = (flags.clouds ?? s.clouds ?? '').split(/[ ,]+/).filter(Boolean);
  if (!clouds.length) { log('No cloud was chosen for this project (install.sh --deploy aws,azure): no deploy pipeline to write.'); return 0; }
  const gen = join(root, '.specify', 'deploy-gen', 'generate.mjs');
  if (!existsSync(gen)) { err('.specify/deploy-gen/generate.mjs is missing: run the framework\'s install.sh on this project once to install it.'); return 1; }
  const { generate } = await import(pathToFileURL(gen).href);
  const r = generate(root, { clouds, packaging: flags.packaging || s.packaging || 'auto', artifactory: (flags.artifactory ?? s.artifactory) === 'yes' });
  if (r.status === 'skipped') { err(`Deploy pipeline not written: ${r.reason}. The app must have a build file (build.gradle or pom.xml) before this step.`); return 1; }
  if (existsSync(join(root, '.specify', 'sdlc-deploy-want'))) rmSync(join(root, '.specify', 'sdlc-deploy-want'));
  log(`Deploy pipeline (${r.build}, ${r.packaging}, ${r.clouds.join('+')}): wrote ${r.files.join(', ') || 'nothing new (your own files were kept)'}.`);
  if (r.clouds.includes('aws')) log('AWS: nothing was created. Once per account: node .specify/extensions/sdlc/provision-aws.mjs --bootstrap, then set AWS_PROVISION_ROLE_ARN; the Deploy workflow does the rest in GitHub Actions.');
  return 0;
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2); const o = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined);
  process.exit(await run(process.cwd(), { clouds: o('--clouds'), packaging: o('--packaging'), artifactory: o('--artifactory') }));
}
