#!/usr/bin/env node
// Writes the deploy setup into a project: deploy/Dockerfile (always), and with a cloud chosen also .github/workflows/deploy.yml and
// .specify/deploy-setup.md. With no cloud it is local-only: the Dockerfile is for deploy-local.mjs.
// Node 20, no dependencies. Used by install.sh; also importable (see tests/deploy.test.mjs).
//   node generate.mjs <project> --clouds aws,azure --packaging jar|war|ear|auto [--artifactory yes|no] [--java 21] [--build gradle|maven|auto]
// The workflow starts with a marker line; it is rewritten only while that marker is there, so a file you took over is never touched.
import { realpathSync as __rp } from 'node:fs';   // compare real paths: a project under a symlink (macOS /tmp) still runs
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const MARKER = '# sdlc-generated';
const frag = (n) => readFileSync(join(HERE, 'workflow', n), 'utf8');

export function detectBuild(dir) {
  if (existsSync(join(dir, 'pom.xml'))) return 'maven';
  if (['build.gradle', 'build.gradle.kts'].some((f) => existsSync(join(dir, f)))) return 'gradle';
  return null;
}
export function detectPackaging(dir) {
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
  const pom = read('pom.xml');
  const m = pom.replace(/<parent>[\s\S]*?<\/parent>/, '').match(/<packaging>\s*(jar|war|ear)\s*<\/packaging>/);
  if (m) return m[1];
  const g = read('build.gradle') + read('build.gradle.kts');
  const has = (k) => new RegExp(`\\bid\\s*[("']+\\s*(org\\.gradle\\.)?${k}\\b|\\bapply plugin:\\s*['"]${k}['"]|plugins\\s*\\{[^}]*[\\s{]${k}[\\s}]`).test(g);
  if (has('ear')) return 'ear';
  if (has('war')) return 'war';
  return 'jar';
}
const indent = (s) => s.replace(/\n+$/, '\n');
const fill = (s, v) => s.replace(/@@(\w+)@@/g, (m, k) => (k in v ? v[k] : m));
// A line that is only a placeholder is replaced by its (possibly empty) block of lines.
const block = (s, k, text) => s.replace(new RegExp(`^@@${k}@@\\n`, 'm'), text ? indent(text) : '');

export function workflow({ clouds, packaging, build, artifactory, java = '21', app = 'app' }) {
  const v = { PACKAGING: packaging, JAVA: java, APP: app };
  let out = fill(frag('head.yml'), { ...v, CLOUDS: clouds.join(' '), OPTIONS: clouds.join(', ') });
  let b = fill(frag(build === 'maven' ? 'build-maven.yml' : 'build-gradle.yml'), v);
  b = block(b, 'PUBLISH', artifactory ? frag('publish-artifactory.yml') : '');
  out += b;
  const health = frag('health.yml');
  for (const cloud of clouds) {
    let prev = 'build';
    for (const env of ['dev', 'production']) {
      const cond = `needs.plan.outputs.deploy == 'true' && needs.plan.outputs.${cloud} == 'true'` + (env === 'production' ? " && needs.plan.outputs.production == 'true'" : '');
      let j = fill(frag(`${cloud}.yml`), { ENV: env, NEEDS: `[plan, ${prev}]`, IF: cond, APP: app });
      j = block(j, 'FETCH', artifactory ? frag('fetch-artifactory.yml') : '');
      j = block(j, 'HEALTH', fill(health, { APPURL: cloud === 'aws' ? 'vars.APP_URL || steps.provision.outputs.app_url' : 'vars.APP_URL' }));
      out += j;
      prev = `deploy-${cloud}-${env}`;
    }
  }
  return out.replace(/\n{3,}/g, '\n\n').replace(/\n*$/, '\n');
}

// Seeded once; after that it is yours (the workflow reads it). Edit it, or run deploy-config.mjs.
export const DEPLOY_CONF = (clouds) => `# Whether and where the GitHub Actions deploy workflow deploys. Commit this file with the change you want deployed.
# Also: put [skip deploy] or [deploy aws] / [deploy azure] / [deploy aws,azure] in the commit message to override it for one commit,
# or choose when you start the workflow by hand. Change this file with: node .specify/extensions/sdlc/deploy-config.mjs --deploy no
# yes or no. no = build and test only, nothing is deployed
DEPLOY=yes
# aws, azure or both (space or comma separated). Only clouds this project's workflow was generated for can be used.
TARGETS=${clouds.join(' ')}
# yes = after dev succeeds, also deploy to production (which waits for the reviewers set on the GitHub environment). Tags only.
PRODUCTION=yes
# yes = a push to main also deploys to dev. no = only a version tag (git tag v1.0.0) or a manual run deploys.
ON_PUSH=no
# AWS only. auto = the Deploy workflow's predeploy step creates the AWS resources (deploy/aws/stack.yml) the first time and skips them once the stack exists.
# yes = also apply template changes on every deploy. no = skip predeploy entirely (the app already runs in AWS and you set the GitHub variables yourself).
PROVISION=auto
# none = the workflow's last step only prints what to do. pr = it commits to a branch sdlc/<feature>, pushes that branch and opens a pull request (never the default branch); you merge, GitHub Actions deploys.
HANDOFF=none
`;

export function setupGuide({ clouds, packaging, artifactory }) {
  const L = [];
  L.push('# Deploy pipeline: one-time setup', '',
    'Generated by the SDLC framework. Rerunning install.sh refreshes this file.', '',
    '**Flow.** On your machine: `node .specify/extensions/sdlc/deploy-local.mjs` builds the app, builds the container image and runs it in Docker with the health check, before you push.',
    'In GitHub Actions only (a `v*` tag, a push to main with `ON_PUSH=yes`, or Actions > Deploy > Run workflow). Whether and where it deploys: `deploy/deploy.conf`, `[skip deploy]` or `[deploy aws]` in the commit message, or the choices on a manual run: build and test' + (artifactory ? ', publish the file to Artifactory' : '') +
    ', build the container image' + ', push it to the cloud registry, deploy to `dev`, run the health check, then deploy to `production` (needs a reviewer) and run the health check again. A failed health check restores the previous version.', '',
    `Packaging: **${packaging}**. Container: \`deploy/Dockerfile\` (${{ jar: 'Temurin 21 JRE', war: 'Tomcat 11', ear: 'WildFly' }[packaging]}).`, '',
    '## GitHub (both clouds)', '',
    '1. Settings > Environments: create `dev` and `production`. On `production`, add Required reviewers. Without them, production deploys without anyone approving.',
    '2. On each environment set these **variables** (Settings > Environments > the environment > Environment variables), with that environment\'s values:',
    '   - `APP_URL`: the public base URL of the app in that environment, for example `https://dev.example.com`',
    '   - `HEALTH_PATH` (default `/actuator/health`): for an EAR or a WAR with a context path, include it, for example `/myapp/actuator/health`',
    '   - `HEALTH_EXPECT` (default `UP`), `SMOKE_PATHS` (optional, space separated, each must return 2xx)', '');
  if (artifactory) L.push('## Artifactory', '',
    'Variables: `ARTIFACTORY_URL` (for example `https://company.jfrog.io/artifactory`), `ARTIFACTORY_REPO`, `ARTIFACTORY_USER`. Secret: `ARTIFACTORY_TOKEN` (an access token that can deploy to that repository). Set them as repository or organization variables and secrets so the build job (which has no environment) can read them.',
    'The build job uploads `deploy/app.' + packaging + '` to `<repo>/<project>/<tag>/app-<tag>.' + packaging + '` with its SHA-256; each deploy job downloads that exact file and checks the SHA-256 before building the image.', '');
  if (clouds.includes('aws')) L.push('## AWS (ECR and ECS Fargate)', '',
    '**Predeploy.** The Deploy workflow creates what is missing before it deploys (`PROVISION=auto` in `deploy/deploy.conf`; `no` skips it). Once per account and app, with your own AWS login, run `node .specify/extensions/sdlc/provision-aws.mjs --bootstrap` and set the repository variable `AWS_PROVISION_ROLE_ARN` it prints. After that the workflow creates the stack `<app>-<env>` from `deploy/aws/stack.yml` when it does not exist, and skips it when it does. If the app already runs in AWS, set `PROVISION=no` and set the variables below by hand.', '',
    'Create once: an ECR repository, an ECS cluster and a Fargate service whose task definition already runs one container on port 8080 (the pipeline replaces its image), an ALB or other route for `APP_URL`, and an IAM role GitHub can assume through OIDC (identity provider `token.actions.githubusercontent.com`; trust it only for this repository and the environments `dev` and `production`; newer repositories use GitHub\'s immutable subject `repo:<owner>@<owner id>/<repo>@<repo id>:environment:dev`, which provision-aws.mjs looks up for you). The role needs ECR push, `ecs:DescribeServices`, `ecs:DescribeTaskDefinition`, `ecs:RegisterTaskDefinition`, `ecs:UpdateService` and `iam:PassRole` on the task roles.',
    'Environment variables: `AWS_ROLE_ARN` (required only with `PROVISION=no`; the predeploy step supplies it otherwise), `APP_URL` likewise, and optional with defaults: `AWS_REGION` (default `us-east-1`), `ECR_REPOSITORY` and `ECS_SERVICE` (default: the app name) and `ECS_CLUSTER` (default: `<app>-<environment>`). These defaults match what `provision-aws.mjs` creates.', '');
  if (clouds.includes('azure')) L.push('## Azure (ACR and Container Apps)', '',
    'Create once: a resource group, an Azure Container Registry, a Container Apps environment and a Container App listening on port 8080 with ingress enabled and a managed identity that can pull from the registry (role AcrPull), and a Microsoft Entra app registration with a federated credential for GitHub (subject `repo:<owner>/<repo>:environment:dev` and `:environment:production`). Give that app Contributor on the resource group and AcrPush on the registry.',
    'Environment variables: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `ACR_NAME`, `ACR_REPOSITORY`, `AZURE_RESOURCE_GROUP`, `ACR_NAME` (required, no default), and optional: `ACR_REPOSITORY`, `CONTAINER_APP` (each defaults to the app name).', '');
  L.push('## What was not tested', '',
    'The framework authors had no AWS, Azure or Artifactory account, so these workflows have not deployed anything. Run `dev` first and read the failing step, if any.');
  return L.join('\n') + '\n';
}

export function generate(project, opts = {}) {
  const build = opts.build && opts.build !== 'auto' ? opts.build : detectBuild(project);
  if (!build) {
    const want = (opts.clouds || []).filter((c) => ['aws', 'azure'].includes(c));
    if (want.length) { mkdirSync(join(project, '.specify'), { recursive: true }); writeFileSync(join(project, '.specify', 'sdlc-deploy-want'), `clouds=${want.join(' ')}\npackaging=${opts.packaging || 'auto'}\nartifactory=${opts.artifactory ? 'yes' : 'no'}\n`); }
    return { status: 'skipped', reason: 'no Gradle or Maven build file found' };
  }
  const packaging = opts.packaging && opts.packaging !== 'auto' ? opts.packaging : detectPackaging(project);
  if (!['jar', 'war', 'ear'].includes(packaging)) return { status: 'skipped', reason: `unsupported packaging ${packaging}` };
  const clouds = (opts.clouds || []).filter((c) => ['aws', 'azure'].includes(c));
  const app = basename(resolve(project)).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  const o = { clouds, packaging, build, artifactory: !!opts.artifactory, java: opts.java || '21', app };
  const result = { status: 'written', build, packaging, clouds, files: [] };
  const wf = join(project, '.github', 'workflows', 'deploy.yml');
  const owned = clouds.length && existsSync(wf) && !readFileSync(wf, 'utf8').split('\n')[0].startsWith(MARKER);
  if (!clouds.length) result.localOnly = true;
  else if (owned) result.workflowKept = true;
  else { mkdirSync(dirname(wf), { recursive: true }); writeFileSync(wf, workflow(o)); result.files.push('.github/workflows/deploy.yml'); }
  const conf = join(project, 'deploy', 'deploy.conf');
  if (clouds.length && !existsSync(conf)) {
    mkdirSync(dirname(conf), { recursive: true }); writeFileSync(conf, DEPLOY_CONF(clouds)); result.files.push('deploy/deploy.conf');
  }
  const df = join(project, 'deploy', 'Dockerfile');
  if (existsSync(df) && !readFileSync(df, 'utf8').split('\n')[0].startsWith('# sdlc-generated')) result.dockerfileKept = true;
  else { mkdirSync(dirname(df), { recursive: true }); writeFileSync(df, readFileSync(join(HERE, `Dockerfile.${packaging}`), 'utf8')); result.files.push('deploy/Dockerfile'); }
  if (clouds.includes('aws')) {
    const st = join(project, 'deploy', 'aws', 'stack.yml');
    if (existsSync(st) && !readFileSync(st, 'utf8').split('\n')[0].startsWith('# sdlc-generated')) result.stackKept = true;
    else { mkdirSync(dirname(st), { recursive: true }); writeFileSync(st, readFileSync(join(HERE, 'aws', 'stack.yml'), 'utf8')); result.files.push('deploy/aws/stack.yml'); }
    const bs = join(project, 'deploy', 'aws', 'bootstrap.yml');
    if (existsSync(bs) && !readFileSync(bs, 'utf8').split('\n')[0].startsWith('# sdlc-generated')) result.bootstrapKept = true;
    else { writeFileSync(bs, readFileSync(join(HERE, 'aws', 'bootstrap.yml'), 'utf8')); result.files.push('deploy/aws/bootstrap.yml'); }
  }
  mkdirSync(join(project, '.specify'), { recursive: true });
  if (clouds.length) { writeFileSync(join(project, '.specify', 'deploy-setup.md'), setupGuide(o)); result.files.push('.specify/deploy-setup.md'); }
  writeFileSync(join(project, '.specify', 'sdlc-deploy'), `build=${build}\npackaging=${packaging}\nclouds=${clouds.join(' ')}\nartifactory=${o.artifactory ? 'yes' : 'no'}\napp=${app}\n`);
  const gi = join(project, '.gitignore');
  const cur = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  if (!cur.includes('deploy/app.')) writeFileSync(gi, cur + '\n# sdlc: built file copied for the container image\ndeploy/app.*\ndeploy/artifact-url.txt\n');
  return result;
}

if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const project = a[0] && !a[0].startsWith('--') ? a[0] : null;
  if (!project) { console.error('usage: node generate.mjs <project> --clouds aws,azure --packaging auto|jar|war|ear [--artifactory yes|no]'); process.exit(2); }
  const r = generate(project, { clouds: (opt('--clouds', '') || '').split(/[ ,]+/).filter(Boolean), packaging: opt('--packaging', 'auto'), build: opt('--build', 'auto'), artifactory: opt('--artifactory', 'no') === 'yes', java: opt('--java', '21') });
  if (r.status === 'skipped') { console.log(`Deploy pipeline not written: ${r.reason}.`); process.exit(0); }
  console.log(`Deploy (${r.build}, ${r.packaging}, ${r.clouds.join('+') || 'local only'}): wrote ${r.files.join(', ')}`);
  if (r.packaging !== 'jar') console.log(`  ${r.packaging.toUpperCase()} packaging: the build file must match (war plugin / <packaging>), and the choice belongs in specs/<feature>/plan.md under Complexity Tracking. Check with: node .specify/extensions/sdlc/deploy-check.mjs`);
  if (r.workflowKept) console.log('  .github/workflows/deploy.yml was taken over (no sdlc-generated marker): left alone.');
  if (r.dockerfileKept) console.log('  deploy/Dockerfile was taken over: left alone.');
}
