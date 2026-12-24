#!/usr/bin/env node
// First-time AWS setup for one environment, from your machine, with YOUR AWS login. Node 20, no dependencies; needs the AWS CLI.
//   node .specify/extensions/sdlc/provision-aws.mjs --bootstrap          ONE TIME per account and app: the provisioner role the Deploy workflow's predeploy step uses
//   node .specify/extensions/sdlc/provision-aws.mjs --env dev [--update] [--yes] [--dry-run]
//        [--subject-prefix repo:owner@id/name@id]   (normally looked up from GitHub; see resolveSubjectPrefix)
//        [--region r] [--repo owner/name] [--app name] [--vpc-id v --subnet-ids a,b] [--certificate arn] [--ecr-repository name]
// It deploys deploy/aws/stack.yml as the CloudFormation stack "<app>-<env>": ECR repository (first environment only), ECS cluster, Fargate service,
// load balancer, and the IAM role GitHub Actions assumes (limited to this repository and this GitHub environment). If that stack already exists it is
// SKIPPED (use --update to apply template changes) and its values are printed. If the app already runs in AWS some other way, do not run this:
// set the GitHub variables by hand. Credentials come from the AWS CLI's own login (profile, SSO or environment); this script never reads or prints them.
// The Deploy workflow's predeploy step runs this same script (with --yes) as the bootstrap's provisioner role, so creation happens once and later
// deploys skip an existing stack. The deploy role itself cannot create IAM roles. Nothing is committed or pushed.
import { realpathSync as __rp, existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const OUT = { AwsRoleArn: 'AWS_ROLE_ARN', AwsRegion: 'AWS_REGION', EcrRepository: 'ECR_REPOSITORY', EcsCluster: 'ECS_CLUSTER', EcsService: 'ECS_SERVICE', AppUrl: 'APP_URL' };
const mask = (t) => String(t).replace(/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '[aws-key]').replace(/(aws_secret_access_key|SecretAccessKey|SessionToken)["':= ]+[A-Za-z0-9/+=]{16,}/gi, '$1=[redacted]');
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'app';
export const repoFromRemote = (u) => (String(u).trim().match(/github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?$/) || []).slice(1, 3).join('/') || null;
// GitHub's OIDC subject for newer repositories is immutable: repo:<owner>@<owner id>/<name>@<repo id>:environment:<env>. The repository's own setting says which form it uses.
// Public repositories answer without a token; a private one needs GITHUB_TOKEN (admin) or --subject-prefix. Unknown: the older form repo:owner/name is trusted.
export async function resolveSubjectPrefix(repo, { fetchJson = defaultFetchJson, token = process.env.GITHUB_TOKEN } = {}) {
  try {
    const j = await fetchJson(`https://api.github.com/repos/${repo}/actions/oidc/customization/sub`, token);
    if (j && j.use_immutable_subject && typeof j.sub_claim_prefix === 'string' && /^repo:[^\s:]+$/.test(j.sub_claim_prefix)) return { prefix: j.sub_claim_prefix, known: true };
    if (j && j.use_default === false && Array.isArray(j.include_claim_keys)) return { prefix: '', known: false, custom: true };
    return { prefix: '', known: !!j };
  } catch { return { prefix: '', known: false }; }
}
const defaultFetchJson = async (url, token) => { const r = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'sdlc-framework', ...(token ? { Authorization: `Bearer ${token}` } : {}) } }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
// On an update keep the stack's own OidcProviderArn: an empty value means THIS stack created the provider, and re-detecting it would flip the condition and delete it.
const oidcParam = (existing, detected) => { const p = existing && (existing.Parameters || []).find((x) => x.ParameterKey === 'OidcProviderArn'); return p ? p.ParameterValue : detected; };
const defaultAws = (args) => { const r = spawnSync('aws', args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }); return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.error ? 'the aws CLI was not found' : r.stderr || '' }; };

export async function provision({ root, env, region, repo, app, update = false, yes = false, dryRun = false, vpcId, subnetIds, certificate = '', ecrRepository, aws = defaultAws, log = console.log, err = console.error, confirm, githubOutput, bootstrap = false, lower = 'dev', higher = 'production', subjectPrefix, fetchJson }) {
  const A = (args, quiet) => { const r = aws([...args, '--region', region]); if (r.status !== 0 && !quiet) err(mask(r.stderr.trim().split('\n').slice(-3).join('\n'))); return r; };
  const template = join(root, 'deploy', 'aws', bootstrap ? 'bootstrap.yml' : 'stack.yml');
  if (!existsSync(template)) { err(`deploy/aws/${bootstrap ? 'bootstrap' : 'stack'}.yml is missing: run install.sh with --deploy aws first.`); return 2; }
  if (!bootstrap && !/^[a-z][a-z0-9-]{0,20}$/.test(env || '')) { err('--env is required (for example dev or production), or --bootstrap.'); return 2; }
  if (!repo) { err('Could not find the GitHub repository (owner/name) from the origin remote: pass --repo.'); return 2; }
  if (aws(['--version']).status !== 0) { err('The AWS CLI is not installed or not on PATH. Install it and sign in (aws configure, or aws sso login).'); return 2; }
  const who = aws(['sts', 'get-caller-identity', '--query', 'Account', '--output', 'text']); if (who.status !== 0) { err(`Not signed in to AWS: ${mask(who.stderr.trim().split('\n').pop())}`); return 2; }
  if (!region) { const r = aws(['configure', 'get', 'region']); region = r.stdout.trim(); }
  if (!region) { err('No region: pass --region or set one with aws configure.'); return 2; }
  if (subjectPrefix === undefined) {
    const s = await resolveSubjectPrefix(repo, { fetchJson }); subjectPrefix = s.prefix;
    if (s.prefix) log(`GitHub subject for ${repo}: ${s.prefix} (immutable form, from the repository's OIDC setting)`);
    else if (!s.known) log(`Could not read ${repo}'s OIDC subject setting (a private repository needs GITHUB_TOKEN with admin read): trusting the older form repo:${repo}. If Deploy later says "Not authorized to perform sts:AssumeRoleWithWebIdentity", rerun with --subject-prefix repo:<owner>@<id>/<name>@<id> (see GitHub: Settings > Actions or the API repos/${repo}/actions/oidc/customization/sub) and --update.`);
  }
  const stack = bootstrap ? `${app}-bootstrap` : `${app}-${env}`; ecrRepository ||= app; const account = who.stdout.trim();
  log(`AWS account ${account}, region ${region}, stack ${stack}, GitHub repository ${repo}${bootstrap ? '' : `, GitHub environment ${env}`}`);
  const ds = A(['cloudformation', 'describe-stacks', '--stack-name', stack, '--query', 'Stacks[0]', '--output', 'json'], true);
  let existing = null; if (ds.status === 0) { try { existing = JSON.parse(ds.stdout); } catch { /* none */ } }
  if (existing && /ROLLBACK_COMPLETE|CREATE_FAILED|DELETE_FAILED/.test(existing.StackStatus) && !/UPDATE_ROLLBACK_COMPLETE/.test(existing.StackStatus)) { err(`Stack ${stack} is in ${existing.StackStatus} (a failed first create). Delete it in the CloudFormation console (or aws cloudformation delete-stack --stack-name ${stack}) and run this again.`); return 1; }
  if (existing && !update) { log(`Stack ${stack} already exists (${existing.StackStatus}): provisioning skipped. Use --update to apply template changes.`); return printOutputs(existing.Outputs || [], { env, repo, log, githubOutput, bootstrap }); }
  const op = A(['iam', 'list-open-id-connect-providers', '--query', 'OpenIDConnectProviderList[].Arn', '--output', 'text'], true);
  const oidc = op.stdout.split(/\s+/).find((a) => a.endsWith('oidc-provider/token.actions.githubusercontent.com')) || '';
  if (bootstrap) {
    const bp = { AppName: app, GitHubRepository: repo, LowerEnvironment: lower, HigherEnvironment: higher, OidcProviderArn: oidcParam(existing, oidc), GitHubSubjectPrefix: subjectPrefix };
    const bargs = ['cloudformation', 'deploy', '--stack-name', stack, '--template-file', template, '--capabilities', 'CAPABILITY_NAMED_IAM', '--no-fail-on-empty-changeset', '--tags', 'managed-by=sdlc-framework', `app=${app}`, '--parameter-overrides', ...Object.entries(bp).map(([k, v]) => `${k}=${v}`)];
    log(`Plan: ${existing ? 'UPDATE' : 'CREATE'} the one-time bootstrap stack ${stack}: ${oidc ? 'the existing GitHub OIDC provider is reused' : 'a GitHub OIDC provider'}, a permissions boundary policy ${app}-boundary, and the role ${app}-provisioner that only ${repo} (environments ${lower} and ${higher}) can assume, limited to stacks named ${app}-* and the resources of deploy/aws/stack.yml.`);
    if (dryRun) { log(`Dry run. Would run: aws ${bargs.join(' ')} --region ${region}`); return 0; }
    if (!yes) { const ok = confirm ? await confirm() : false; if (!ok) { err('Not confirmed: nothing was created. Rerun with --yes (or answer y at a terminal).'); return 1; } }
    if (A(bargs).status !== 0) return 1;
    const bo = A(['cloudformation', 'describe-stacks', '--stack-name', stack, '--query', 'Stacks[0].Outputs', '--output', 'json']); if (bo.status !== 0) return 1;
    return printOutputs(JSON.parse(bo.stdout || '[]'), { env, repo, log, githubOutput, bootstrap: true });
  }
  // inputs
  if (!vpcId) { const v = A(['ec2', 'describe-vpcs', '--filters', 'Name=isDefault,Values=true', '--query', 'Vpcs[0].VpcId', '--output', 'text']); vpcId = v.status === 0 ? v.stdout.trim() : ''; if (!vpcId || vpcId === 'None') { err('No default VPC: pass --vpc-id and --subnet-ids (two public subnets in different zones).'); return 2; } }
  if (!subnetIds) { const s = A(['ec2', 'describe-subnets', '--filters', `Name=vpc-id,Values=${vpcId}`, 'Name=default-for-az,Values=true', '--query', 'Subnets[].SubnetId', '--output', 'text']); subnetIds = s.stdout.trim().split(/\s+/).filter(Boolean).join(','); }
  if (subnetIds.split(',').filter(Boolean).length < 2) { err('Two subnets in different availability zones are needed: pass --subnet-ids a,b.'); return 2; }
  let createRepo = 'true';
  if (existing) createRepo = (existing.Parameters || []).find((p) => p.ParameterKey === 'CreateRepository')?.ParameterValue || 'true';
  else if (A(['ecr', 'describe-repositories', '--repository-names', ecrRepository], true).status === 0) createRepo = 'false';
  const bnd = `arn:aws:iam::${account}:policy/${app}-boundary`; const boundary = A(['iam', 'get-policy', '--policy-arn', bnd], true).status === 0 ? bnd : '';
  const params = { AppName: app, EnvironmentName: env, GitHubRepository: repo, VpcId: vpcId, SubnetIds: subnetIds, EcrRepositoryName: ecrRepository, CreateRepository: createRepo, OidcProviderArn: oidcParam(existing, oidc), CertificateArn: certificate, PermissionsBoundaryArn: boundary, GitHubSubjectPrefix: subjectPrefix };
  const args = ['cloudformation', 'deploy', '--stack-name', stack, '--template-file', template, '--capabilities', 'CAPABILITY_NAMED_IAM', '--no-fail-on-empty-changeset', '--tags', 'managed-by=sdlc-framework', `app=${app}`, `environment=${env}`, '--parameter-overrides', ...Object.entries(params).map(([k, v]) => `${k}=${v}`)];
  log(`Plan: ${existing ? 'UPDATE' : 'CREATE'} stack ${stack}: ${createRepo === 'true' ? `ECR repository ${ecrRepository}, ` : `(reusing ECR repository ${ecrRepository}), `}ECS cluster and Fargate service (0 tasks until the first deploy), load balancer in VPC ${vpcId}, ${oidc ? 'the existing GitHub OIDC provider' : 'a new GitHub OIDC provider'}, and an IAM role trusted only for ${repo} environment ${env}.`);
  if (dryRun) { log(`Dry run. Would run: aws ${args.join(' ')} --region ${region}`); return 0; }
  if (!yes) { const ok = confirm ? await confirm() : false; if (!ok) { err('Not confirmed: nothing was created. Rerun with --yes (or answer y at a terminal).'); return 1; } }
  const r = A(args); if (r.status !== 0) return 1; if (r.stdout.trim()) log(mask(r.stdout.trim().split('\n').slice(-4).join('\n')));
  const o = A(['cloudformation', 'describe-stacks', '--stack-name', stack, '--query', 'Stacks[0].Outputs', '--output', 'json']); if (o.status !== 0) return 1;
  return printOutputs(JSON.parse(o.stdout || '[]'), { env, repo, log, githubOutput });
}
export function printOutputs(outputs, { env, repo, log, githubOutput, bootstrap = false }) {
  if (bootstrap) {
    const m = Object.fromEntries(outputs.map((o) => [o.OutputKey, o.OutputValue])); if (!m.ProvisionerRoleArn) { log('The bootstrap stack has no outputs.'); return 0; }
    log(`\nBootstrap done. Set this ONE repository variable (Settings > Secrets and variables > Actions > Variables):\n  AWS_PROVISION_ROLE_ARN  ${m.ProvisionerRoleArn}\n  gh variable set AWS_PROVISION_ROLE_ARN --repo ${repo} --body '${m.ProvisionerRoleArn}'`);
    log('\nThen create the GitHub environments (required reviewers on the higher one) and run the Deploy workflow: its predeploy step creates the stack the first time. You do not need to run this again.'); return 0;
  }
  const vals = Object.fromEntries(outputs.map((o) => [OUT[o.OutputKey], o.OutputValue]).filter(([k]) => k)); if (!Object.keys(vals).length) { log('The stack has no outputs.'); return 0; }
  if (githubOutput) appendFileSync(githubOutput, `${Object.entries({ role_arn: vals.AWS_ROLE_ARN, app_url: vals.APP_URL, region: vals.AWS_REGION, cluster: vals.ECS_CLUSTER, service: vals.ECS_SERVICE }).filter(([, v]) => v).map(([k, v]) => `${k}=${String(v).replace(/[\r\n]/g, '')}`).join('\n')}\n`);
  log(`\nValues for the GitHub environment "${env}" (Settings > Environments > ${env}); with the Deploy workflow's predeploy step you do not have to set them:`); for (const [k, v] of Object.entries(vals)) log(`  ${k.padEnd(15)} ${v}`);
  log('\nWith the GitHub CLI (variables, then the monitor secret):'); for (const [k, v] of Object.entries(vals)) log(`  gh variable set ${k} --env ${env} --repo ${repo} --body '${v}'`);
  if (vals.APP_URL) log(`  gh secret set MONITOR_BASE_URL --env ${env} --repo ${repo} --body '${vals.APP_URL}'`);
  log('\nNext: create the GitHub environment (with required reviewers for production) if needed, then run the Deploy workflow. The first deploy replaces the placeholder image and starts one task.'); return 0;
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2); const o = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined); const root = process.cwd();
  let app = o('--app'); if (!app) { const d = join(root, '.specify', 'sdlc-deploy'); const dm = existsSync(d) && readFileSync(d, 'utf8').match(/^app=([a-z0-9-]+)$/m); if (dm) app = dm[1]; }
  if (!app) { const f = join(root, '.specify', 'agent.yml'); const m = existsSync(f) && readFileSync(f, 'utf8').match(/^app:\s*([a-z0-9-]+)/m); app = m ? m[1] : slug(basename(resolve(root))); }
  const remote = spawnSync('git', ['-C', root, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout;
  const confirm = process.stdin.isTTY ? () => new Promise((res) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); rl.question('Create or update these AWS resources now? [y/N] ', (x) => { rl.close(); res(/^y/i.test(x)); }); }) : undefined;
  process.exit(await provision({ root, bootstrap: a.includes('--bootstrap'), lower: o('--lower') || 'dev', higher: o('--higher') || 'production', githubOutput: process.env.GITHUB_OUTPUT, env: o('--env'), region: o('--region') || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION, repo: o('--repo') || repoFromRemote(remote), app, update: a.includes('--update'), yes: a.includes('--yes'), dryRun: a.includes('--dry-run'), vpcId: o('--vpc-id'), subnetIds: o('--subnet-ids'), certificate: o('--certificate') || '', ecrRepository: o('--ecr-repository'), subjectPrefix: o('--subject-prefix'), confirm }));
}
