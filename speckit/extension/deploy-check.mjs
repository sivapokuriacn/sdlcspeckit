#!/usr/bin/env node
// Do the build file, .specify/sdlc-deploy and deploy/Dockerfile agree on how the app is packaged (jar, war or ear)? Node 20, no dependencies. Reads only.
//   node .specify/extensions/sdlc/deploy-check.mjs
// Exit 1 on a mismatch, because deploy-local.mjs and the pipeline would then fail ("No .jar file in build/libs"). Exit 0 when they agree, or when no
// deploy setup exists. A consistent choice is the owner's recorded decision (it lives in .specify/sdlc-deploy); a half-made change is not.
import { realpathSync as __rp, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const read = (root, f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : null);
export function detect(root) {
  const pom = read(root, 'pom.xml'); const m = pom && pom.replace(/<parent>[\s\S]*?<\/parent>/, '').match(/<packaging>\s*(jar|war|ear)\s*<\/packaging>/); if (m) return m[1];
  const g = (read(root, 'build.gradle') || '') + (read(root, 'build.gradle.kts') || ''); if (!g && !pom) return null;
  const has = (k) => new RegExp(`\\bid\\s*[("']+\\s*(org\\.gradle\\.)?${k}\\b|\\bapply plugin:\\s*['"]${k}['"]|plugins\\s*\\{[^}]*[\\s{]${k}[\\s}]`).test(g);
  return has('ear') ? 'ear' : has('war') ? 'war' : 'jar';
}
export function check(root) {
  const dep = read(root, '.specify/sdlc-deploy'); if (dep === null) return { ok: true, skipped: 'no .specify/sdlc-deploy: no deploy setup to check', problems: [] };
  const declared = (dep.match(/^packaging=(\w+)$/m) || [])[1]; const built = detect(root); const problems = [];
  const df = read(root, 'deploy/Dockerfile'); let image = null;
  if (df && df.split('\n')[0].startsWith('# sdlc-generated')) image = /for a WAR/i.test(df.split('\n')[0]) ? 'war' : /for an? EAR/i.test(df.split('\n')[0]) ? 'ear' : 'jar';
  if (built && declared && built !== declared) problems.push(`the build file produces a ${built.toUpperCase()}, but .specify/sdlc-deploy says packaging=${declared}`);
  if (image && declared && image !== declared) problems.push(`deploy/Dockerfile is the ${image.toUpperCase()} image, but .specify/sdlc-deploy says packaging=${declared}`);
  if (image && built && image !== built && !problems.length) problems.push(`the build file produces a ${built.toUpperCase()}, but deploy/Dockerfile is the ${image.toUpperCase()} image`);
  return { ok: !problems.length, declared, built, image, problems, ownedDockerfile: df !== null && image === null };
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = check(process.cwd());
  if (r.skipped) { console.log(r.skipped); process.exit(0); }
  if (r.ok) { console.log(`Packaging is consistent: ${r.built ?? '?'} (build file), ${r.declared} (.specify/sdlc-deploy), ${r.image ?? 'your own Dockerfile'} (deploy/Dockerfile).`); process.exit(0); }
  console.error(`Packaging is inconsistent:\n  - ${r.problems.join('\n  - ')}\nFix it one way or the other: run ./install.sh <app> --packaging ${r.built || 'jar'} (updates .specify/sdlc-deploy and deploy/Dockerfile to match the build), or revert the build change.`);
  process.exit(1);
}
