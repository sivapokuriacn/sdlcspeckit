import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { provision, printOutputs, repoFromRemote, slug, resolveSubjectPrefix } from '../speckit/extension/provision-aws.mjs';
import { generate } from '../speckit/org/deploy/generate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATE = readFileSync(join(ROOT, 'speckit/org/deploy/aws/stack.yml'), 'utf8');
const STACK_T = readFileSync(join(ROOT, 'speckit/org/deploy/aws/stack.yml'), 'utf8');
const BOOT = readFileSync(join(ROOT, 'speckit/org/deploy/aws/bootstrap.yml'), 'utf8');
const proj = () => { const d = mkdtempSync(join(tmpdir(), 'prov-')); mkdirSync(join(d, 'deploy/aws'), { recursive: true }); writeFileSync(join(d, 'deploy/aws/stack.yml'), TEMPLATE); writeFileSync(join(d, 'deploy/aws/bootstrap.yml'), BOOT); return d; };
const OUTS = [['AwsRoleArn', 'arn:aws:iam::111122223333:role/demo-dev-github-deploy'], ['AwsRegion', 'us-east-1'], ['EcrRepository', 'demo'], ['EcsCluster', 'demo-dev'], ['EcsService', 'demo'], ['AppUrl', 'http://demo-1.elb.amazonaws.com']].map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue }));
function fakeAws(s = {}) {
  const calls = []; const fn = (args) => { calls.push(args); const j = args.join(' '); const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' }); const no = (stderr = 'nope') => ({ status: 255, stdout: '', stderr });
    if (j === '--version') return ok('aws-cli/2'); if (j.startsWith('sts get-caller-identity')) return s.signedOut ? no('Unable to locate credentials AKIAABCDEFGHIJKLMNOP') : ok('111122223333\n');
    if (j.startsWith('configure get region')) return ok('us-east-1\n');
    if (j.startsWith('cloudformation describe-stacks') && j.includes('Stacks[0].Outputs')) return ok(JSON.stringify(j.includes('-bootstrap') ? [{ OutputKey: 'ProvisionerRoleArn', OutputValue: 'arn:aws:iam::111122223333:role/demo-provisioner' }] : OUTS));
    if (j.startsWith('cloudformation describe-stacks')) return s.stack ? ok(JSON.stringify(s.stack)) : no('does not exist');
    if (j.startsWith('ec2 describe-vpcs')) return ok('vpc-1\n'); if (j.startsWith('ec2 describe-subnets')) return ok('subnet-a\tsubnet-b\n');
    if (j.startsWith('iam list-open-id-connect-providers')) return ok(s.oidc ? 'arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com\n' : '\n');
    if (j.startsWith('iam get-policy')) return s.boundary ? ok('{}') : no('NoSuchEntity');
    if (j.startsWith('ecr describe-repositories')) return s.ecr ? ok('{}') : no('RepositoryNotFoundException');
    if (j.startsWith('cloudformation deploy')) return ok('Successfully created/updated stack - demo-dev'); return no(`unexpected ${j}`); };
  return { fn, calls };
}
const run = async (o, s) => { const out = []; const f = fakeAws(s); const code = await provision({ root: o.root, env: 'dev', repo: 'acme/demo', app: 'demo', region: 'us-east-1', aws: f.fn, fetchJson: async () => { throw new Error('404'); }, log: (m) => out.push(m), err: (m) => out.push(m), ...o }); return { code, text: out.join('\n'), calls: f.calls, deploy: f.calls.find((c) => c[1] === 'deploy') }; };

test('provision: an existing stack is skipped (no deploy call) and its values are printed', async () => {
  const r = await run({ root: proj(), yes: true }, { stack: { StackStatus: 'CREATE_COMPLETE', Outputs: OUTS, Parameters: [] } });
  assert.equal(r.code, 0); assert.equal(r.deploy, undefined); assert.match(r.text, /already exists .*provisioning skipped/); assert.match(r.text, /AWS_ROLE_ARN\s+arn:aws:iam::111122223333/); assert.match(r.text, /gh variable set ECS_CLUSTER --env dev --repo acme\/demo/); assert.match(r.text, /gh secret set MONITOR_BASE_URL/);
});
test('provision: a first run reads the default VPC, creates the stack with the right parameters, and prints the GitHub values', async () => {
  const r = await run({ root: proj(), yes: true }, {});
  assert.equal(r.code, 0, r.text); const p = r.deploy.join(' ');
  for (const x of ['AppName=demo', 'EnvironmentName=dev', 'GitHubRepository=acme/demo', 'VpcId=vpc-1', 'SubnetIds=subnet-a,subnet-b', 'EcrRepositoryName=demo', 'CreateRepository=true', 'OidcProviderArn= ', 'CAPABILITY_NAMED_IAM', '--no-fail-on-empty-changeset', 'managed-by=sdlc-framework']) assert.ok(`${p} `.includes(x), `${x} in ${p}`);
  assert.match(r.text, /a new GitHub OIDC provider/); assert.match(r.text, /APP_URL\s+http:\/\/demo-1/);
});
test('provision: reuses an existing OIDC provider and, for a later environment, an existing ECR repository', async () => {
  const r = await run({ root: proj(), env: 'production', yes: true }, { oidc: true, ecr: true }); const p = r.deploy.join(' ');
  assert.match(p, /CreateRepository=false/); assert.match(p, /OidcProviderArn=arn:aws:iam::111122223333:oidc-provider\/token\.actions\.githubusercontent\.com/); assert.match(r.text, /reusing ECR repository demo/);
});
test('provision: nothing is created without confirmation; --dry-run only prints; a failed first stack is explained', async () => {
  let r = await run({ root: proj() }, {}); assert.equal(r.code, 1); assert.equal(r.deploy, undefined); assert.match(r.text, /Not confirmed/);
  r = await run({ root: proj(), confirm: async () => true }, {}); assert.equal(r.code, 0); assert.ok(r.deploy);
  r = await run({ root: proj(), dryRun: true }, {}); assert.equal(r.code, 0); assert.equal(r.deploy, undefined); assert.match(r.text, /Dry run/);
  r = await run({ root: proj(), yes: true }, { stack: { StackStatus: 'ROLLBACK_COMPLETE', Parameters: [] } }); assert.equal(r.code, 1); assert.match(r.text, /delete-stack/);
});
test('provision: --update keeps the stack\'s own CreateRepository value; sign-in errors never show a key', async () => {
  const r = await run({ root: proj(), update: true, yes: true }, { stack: { StackStatus: 'CREATE_COMPLETE', Parameters: [{ ParameterKey: 'CreateRepository', ParameterValue: 'true' }], Outputs: OUTS }, ecr: true }); assert.match(r.deploy.join(' '), /CreateRepository=true/);
  const o = await run({ root: proj(), yes: true }, { signedOut: true }); assert.equal(o.code, 2); assert.match(o.text, /Not signed in/); assert.ok(!o.text.includes('AKIAABCDEFGHIJKLMNOP'));
  assert.equal((await run({ root: mkdtempSync(join(tmpdir(), 'x-')), yes: true }, {})).code, 2);
});
test('helpers', () => { assert.equal(repoFromRemote('git@github.com:acme/app.git'), 'acme/app'); assert.equal(repoFromRemote('https://github.com/acme/app.git\n'), 'acme/app', 'git prints a trailing newline'); assert.equal(slug('My App_1'), 'my-app-1'); const o = []; printOutputs([], { env: 'dev', repo: 'a/b', log: (m) => o.push(m) }); assert.match(o[0], /no outputs/); });

test('template: the role trusts only this repository and environment, the service starts at 0, outputs match what the script prints', () => {
  assert.match(TEMPLATE, /token\.actions\.githubusercontent\.com:sub.*repo:\$\{GitHubRepository\}:environment:\$\{EnvironmentName\}/); assert.match(TEMPLATE, /DesiredCount: 0/);
  assert.match(TEMPLATE, /DeletionPolicy: Retain\n\s+UpdateReplacePolicy: Retain/); assert.ok(!/Resource: '\*'[\s\S]{0,60}iam:/.test(TEMPLATE)); assert.ok(!/AdministratorAccess|iam:\*|cloudformation:/i.test(TEMPLATE), 'the deploy role has no admin, IAM or CloudFormation rights');
  for (const k of ['AwsRoleArn', 'AwsRegion', 'EcrRepository', 'EcsCluster', 'EcsService', 'AppUrl']) assert.match(TEMPLATE, new RegExp(`^  ${k}:`, 'm'));
  assert.match(TEMPLATE, /ServiceName: !Ref AppName/); assert.match(TEMPLATE, /service\/\$\{AppName\}-\$\{EnvironmentName\}\/\$\{AppName\}/); assert.match(TEMPLATE, /ClusterName: !Sub '\$\{AppName\}-\$\{EnvironmentName\}'/);
});
test('templates pass cfn-lint when it is available (scratch install only, never a dependency)', () => {
  const lint = process.env.CFN_LINT || '/private/tmp/claude-502/s/707336594693/scratchpad/cfn/bin/cfn-lint'; if (!existsSync(lint)) return;
  const r = spawnSync(lint, [join(ROOT, 'speckit/org/deploy/aws/stack.yml'), join(ROOT, 'speckit/org/deploy/aws/bootstrap.yml')], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr);
});
test('deploy generator copies the template for aws only, keeps an owned copy, and the workflow starts a service with 0 tasks', () => {
  const d = mkdtempSync(join(tmpdir(), 'gen-')); writeFileSync(join(d, 'build.gradle'), ''); generate(d, { clouds: ['aws'], packaging: 'jar' });
  assert.equal(readFileSync(join(d, 'deploy/aws/stack.yml'), 'utf8'), TEMPLATE); assert.match(readFileSync(join(d, '.github/workflows/deploy.yml'), 'utf8'), /--desired-count "\$count"/); assert.match(readFileSync(join(d, '.specify/deploy-setup.md'), 'utf8'), /provision-aws\.mjs --bootstrap/);
  writeFileSync(join(d, 'deploy/aws/stack.yml'), '# mine\n'); const r = generate(d, { clouds: ['aws'], packaging: 'jar' }); assert.equal(r.stackKept, true); assert.equal(readFileSync(join(d, 'deploy/aws/stack.yml'), 'utf8'), '# mine\n');
  const e = mkdtempSync(join(tmpdir(), 'gen-')); writeFileSync(join(e, 'build.gradle'), ''); generate(e, { clouds: ['azure'], packaging: 'jar' }); assert.ok(!existsSync(join(e, 'deploy/aws/stack.yml')));
});

test('predeploy path: the boundary policy is passed when the bootstrap created it, and outputs go to GITHUB_OUTPUT for the later deploy steps', async () => {
  const d = proj(); const out = join(d, 'gh-output'); writeFileSync(out, '');
  const r = await run({ root: d, yes: true, githubOutput: out }, { boundary: true, oidc: true }); assert.equal(r.code, 0, r.text);
  assert.match(r.deploy.join(' '), /PermissionsBoundaryArn=arn:aws:iam::111122223333:policy\/demo-boundary/);
  const o = readFileSync(out, 'utf8'); assert.match(o, /^role_arn=arn:aws:iam::111122223333:role\/demo-dev-github-deploy$/m); assert.match(o, /^app_url=http:\/\/demo-1\.elb\.amazonaws\.com$/m);
  const none = await run({ root: proj(), yes: true }, {}); assert.match(none.deploy.join(' '), /PermissionsBoundaryArn= /);
  // an existing stack still reports its outputs to GITHUB_OUTPUT, so a second run needs no provisioning but the deploy steps still get the role and URL
  const d2 = proj(); const o2 = join(d2, 'gh2'); writeFileSync(o2, ''); const sk = await run({ root: d2, yes: true, githubOutput: o2 }, { stack: { StackStatus: 'UPDATE_COMPLETE', Outputs: OUTS, Parameters: [] } });
  assert.equal(sk.deploy, undefined); assert.match(readFileSync(o2, 'utf8'), /^app_url=/m);
});
test('bootstrap: one stack per app creates the provisioner role, prints the one variable, and is skipped when it exists', async () => {
  const r = await run({ root: proj(), bootstrap: true, yes: true, repo: 'acme/demo', lower: 'dev', higher: 'production' }, { oidc: true }); assert.equal(r.code, 0, r.text); const p = r.deploy.join(' ');
  for (const x of ['--stack-name demo-bootstrap', 'bootstrap.yml', 'GitHubRepository=acme/demo', 'LowerEnvironment=dev', 'HigherEnvironment=production', 'OidcProviderArn=arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com', 'CAPABILITY_NAMED_IAM']) assert.ok(p.includes(x), x);
  assert.match(r.text, /AWS_PROVISION_ROLE_ARN\s+arn:aws:iam::111122223333:role\/demo-provisioner/); assert.match(r.text, /gh variable set AWS_PROVISION_ROLE_ARN --repo acme\/demo/);
  const again = await run({ root: proj(), bootstrap: true, yes: true }, { stack: { StackStatus: 'CREATE_COMPLETE', Outputs: [{ OutputKey: 'ProvisionerRoleArn', OutputValue: 'arn:x' }], Parameters: [] } }); assert.equal(again.deploy, undefined); assert.match(again.text, /provisioning skipped/);
  const dry = await run({ root: proj(), bootstrap: true, dryRun: true }, {}); assert.match(dry.text, /Dry run/); assert.equal(dry.deploy, undefined);
});
test('bootstrap template: the provisioner is limited to this repository and two environments, to app-named stacks, and IAM only with the boundary', () => {
  assert.match(BOOT, /repo:\$\{GitHubRepository\}:environment:\$\{LowerEnvironment\}/); assert.match(BOOT, /repo:\$\{GitHubRepository\}:environment:\$\{HigherEnvironment\}/); assert.ok(!/environment:\*/.test(BOOT));
  assert.match(BOOT, /stack\/\$\{AppName\}-\*\/\*/); assert.match(BOOT, /Sid: IamCreateOnlyWithBoundary[\s\S]*iam:PermissionsBoundary/); assert.match(BOOT, /iam:PolicyARN/);
  assert.ok(!/AdministratorAccess|PowerUserAccess|iam:\*|Action: '\*'|Action: \['\*'\]/.test(BOOT), 'no admin, power-user or IAM wildcard');
  assert.equal((TEMPLATE.match(/PermissionsBoundary: !If \[HasBoundary/g) || []).length, 3, 'every role the stack creates carries the boundary');
});
test('workflow: predeploy steps run only unless PROVISION=no, as the provisioner role, then the deploy role; the generator writes bootstrap.yml and the app name', () => {
  const d = mkdtempSync(join(tmpdir(), 'wf-')); writeFileSync(join(d, 'build.gradle'), ''); generate(d, { clouds: ['aws'], packaging: 'jar' });
  const wf = readFileSync(join(d, '.github/workflows/deploy.yml'), 'utf8'); const dev = wf.split('deploy-aws-dev:')[1].split('deploy-aws-production:')[0];
  assert.match(dev, /Predeploy, sign in as the provisioner\n\s+if: needs\.plan\.outputs\.provision != 'no' && vars\.AWS_PROVISION_ROLE_ARN != ''[\s\S]*AWS_PROVISION_ROLE_ARN/); assert.match(dev, /id: provision\n\s+if: needs\.plan\.outputs\.provision != 'no'/);
  assert.ok(dev.indexOf('AWS_PROVISION_ROLE_ARN') < dev.indexOf('vars.AWS_ROLE_ARN || steps.provision.outputs.role_arn')); assert.match(dev, /provision-aws\.mjs --env dev --yes \$update/); assert.match(dev, /vars\.APP_URL \|\| steps\.provision\.outputs\.app_url/);
  assert.match(wf.split('deploy-aws-production:')[1], /provision-aws\.mjs --env production/);
  assert.equal(readFileSync(join(d, 'deploy/aws/bootstrap.yml'), 'utf8'), BOOT); assert.match(readFileSync(join(d, '.specify/sdlc-deploy'), 'utf8'), /^app=/m); assert.match(readFileSync(join(d, 'deploy/deploy.conf'), 'utf8'), /^PROVISION=auto$/m);
  const az = mkdtempSync(join(tmpdir(), 'wf-')); writeFileSync(join(az, 'build.gradle'), ''); generate(az, { clouds: ['azure'], packaging: 'jar' }); const aw = readFileSync(join(az, '.github/workflows/deploy.yml'), 'utf8'); assert.ok(!aw.includes('provision') || /PROVISION|provision: /.test(aw)); assert.ok(!aw.includes('steps.provision'), 'no AWS step in an Azure-only pipeline'); assert.ok(!existsSync(join(az, 'deploy/aws/bootstrap.yml')));
});
test('review fixes: service-linked roles, no self-edit of the provisioner, and the predeploy step is skipped (with a clear stop) when no provisioner role is set', () => {
  assert.match(BOOT, /iam:CreateServiceLinkedRole/); assert.match(BOOT, /Effect: Deny[\s\S]*role\/\$\{AppName\}-provisioner/);
  const d = mkdtempSync(join(tmpdir(), 'wf-')); writeFileSync(join(d, 'build.gradle'), ''); generate(d, { clouds: ['aws'], packaging: 'jar' });
  const wf = readFileSync(join(d, '.github/workflows/deploy.yml'), 'utf8');
  assert.equal(wf.split("vars.AWS_PROVISION_ROLE_ARN != ''").length - 1, 4); assert.match(wf, /No AWS role to use/);
});

test('GitHub immutable OIDC subject: the prefix is read from the repository setting, passed to the stack, and the older form is the fallback', async () => {
  const imm = { use_default: true, use_immutable_subject: true, sub_claim_prefix: 'repo:acme@42/demo@7' };
  assert.deepEqual(await resolveSubjectPrefix('acme/demo', { fetchJson: async () => imm }), { prefix: 'repo:acme@42/demo@7', known: true });
  assert.equal((await resolveSubjectPrefix('acme/demo', { fetchJson: async () => ({ use_default: true, use_immutable_subject: false }) })).prefix, '');
  assert.equal((await resolveSubjectPrefix('acme/demo', { fetchJson: async () => { throw new Error('404'); } })).known, false);
  assert.equal((await resolveSubjectPrefix('acme/demo', { fetchJson: async () => ({ use_immutable_subject: true, sub_claim_prefix: 'repo:a b' }) })).prefix, '', 'a malformed prefix is never trusted');
  const r = await run({ root: proj(), yes: true, fetchJson: async () => imm }, {}); assert.equal(r.code, 0, r.text); assert.ok(r.deploy.join(' ').includes('GitHubSubjectPrefix=repo:acme@42/demo@7')); assert.match(r.text, /immutable form/);
  const old = await run({ root: proj(), yes: true }, {}); assert.match(old.text, /Could not read acme\/demo's OIDC subject/); assert.ok(old.deploy.join(' ').includes('GitHubSubjectPrefix= ') || old.deploy.join(' ').endsWith('GitHubSubjectPrefix='));
  const b = await run({ root: proj(), bootstrap: true, yes: true, fetchJson: async () => imm }, {}); assert.ok(b.deploy.join(' ').includes('GitHubSubjectPrefix=repo:acme@42/demo@7'));
  const m = await run({ root: proj(), yes: true, subjectPrefix: 'repo:x@1/y@2' }, {}); assert.ok(m.deploy.join(' ').includes('GitHubSubjectPrefix=repo:x@1/y@2'), '--subject-prefix wins');
  assert.match(STACK_T, /HasSubjectPrefix[\s\S]*GitHubSubjectPrefix/); assert.match(BOOT, /\$\{GitHubSubjectPrefix\}:environment:\$\{LowerEnvironment\}/);
});

test('update never flips the stack-owned OIDC provider: the stack keeps its own OidcProviderArn and the provider is retained on deletion', async () => {
  for (const tpl of [STACK_T, BOOT]) assert.match(tpl, /GitHubProvider:[\s\S]*?DeletionPolicy: Retain\s+UpdateReplacePolicy: Retain/);
  // the stack created the provider itself (parameter empty); the provider now exists in the account: the update must still pass empty
  const own = { StackStatus: 'CREATE_COMPLETE', Outputs: [], Parameters: [{ ParameterKey: 'OidcProviderArn', ParameterValue: '' }, { ParameterKey: 'CreateRepository', ParameterValue: 'true' }] };
  const r = await run({ root: proj(), yes: true, update: true, subjectPrefix: '' }, { stack: own, oidc: true }); assert.equal(r.code, 0, r.text); assert.match(r.deploy.join(' '), /OidcProviderArn=(\s|$)/);
  const ext = { ...own, Parameters: [{ ParameterKey: 'OidcProviderArn', ParameterValue: 'arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com' }, { ParameterKey: 'CreateRepository', ParameterValue: 'true' }] };
  const e = await run({ root: proj(), yes: true, update: true, subjectPrefix: '' }, { stack: ext }); assert.ok(e.deploy.join(' ').includes('OidcProviderArn=arn:aws:iam::111122223333:oidc-provider'));
});
test('deploy step: a missing or inactive ECS service stops early with a clear message instead of describing the task definition "None"', () => {
  const d = mkdtempSync(join(tmpdir(), 'wf-')); writeFileSync(join(d, 'build.gradle'), ''); generate(d, { clouds: ['aws'], packaging: 'jar' });
  const wf = readFileSync(join(d, '.github/workflows/deploy.yml'), 'utf8');
  assert.equal(wf.split("services[0].[status,taskDefinition]").length - 1, 2); assert.equal(wf.split('is not usable (status:').length - 1, 2);
  assert.ok(wf.indexOf('is not usable') < wf.indexOf('aws ecs describe-task-definition'), 'checked before the task definition is read');
});
