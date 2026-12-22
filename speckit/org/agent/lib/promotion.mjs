// Promotion: lower environments deploy on their own after green CI (deploy.conf ON_PUSH=yes does that). Production needs a NAMED person:
// the real lock is the GitHub environment's required reviewers, which this module only CHECKS and ASKS; it cannot approve for anyone.
import { redact } from '../../monitor/lib/redact.mjs';

export async function verifyProtection({ gh, env, approvers }) {
  let e;
  try { e = await gh.getEnvironment(env); }
  catch (err) { return { status: /404/.test(err.message) ? 'missing' : 'unverified', detail: /404/.test(err.message) ? `the environment "${env}" does not exist yet` : `could not read the environment (${err.message.slice(0, 80)}); the token may lack admin read access` }; }
  const rule = (e.protection_rules || []).find((r) => r.type === 'required_reviewers');
  if (!rule) return { status: 'unprotected', detail: `"${env}" has no required reviewers: anyone with write access could deploy to it` };
  const logins = (rule.reviewers || []).map((r) => r.reviewer?.login).filter(Boolean).map((x) => x.toLowerCase());
  const missing = approvers.filter((a) => !logins.includes(a.toLowerCase()));
  if (!logins.length) return { status: 'unprotected', detail: `"${env}" has required reviewers rule but no named people (teams only?): name the people` };
  if (missing.length) return { status: 'mismatch', detail: `these named approvers are not required reviewers of "${env}": ${missing.join(', ')}`, reviewers: logins };
  return { status: 'protected', detail: `required reviewers of "${env}": ${logins.join(', ')}${rule.prevent_self_review || e.prevent_self_review ? ' (self-review prevented)' : ''}`, reviewers: logins, preventSelfReview: !!(rule.prevent_self_review || e.prevent_self_review) };
}
export function approvalRequest({ app, pr, env, approvers, evidence, files, rollback, runUrl, lower }) {
  const L = [`## Production approval request: ${app}`, '', `**Change:** ${pr.html_url || `#${pr.number}`} — ${redact(pr.title, 150)}`, `**Environment:** ${env}`,
    `**Who must approve:** ${approvers.length ? approvers.map((a) => `@${a}`).join(', ') : '(nobody is named: set approvals.production in .specify/agent.yml)'} — through the "${env}" environment's required-reviewer gate in the Deploy workflow. This comment is a request, not an approval.`, '',
    '### Evidence', ...(evidence.length ? evidence.map((x) => `- ${redact(x, 300)}`) : ['- (none recorded)']), '', '### Lower-environment results', ...(lower.length ? lower.map((x) => `- ${redact(x, 300)}`) : ['- (none recorded)']), '',
    '### Diff summary', ...(files.length ? files.slice(0, 30).map((f) => `- ${f.filename} (+${f.additions} -${f.deletions})`) : ['- (no files)']), ...(files.length > 30 ? [`- … and ${files.length - 30} more`] : []), '',
    '### Rollback plan', ...rollback.map((x) => `- ${x}`), '', `Run: ${runUrl || '(local)'}`, '', 'To release: push a version tag or start the Deploy workflow with production enabled; the run then waits for the named reviewer.'];
  return L.join('\n');
}
export const ROLLBACK_STEPS = ['The Deploy workflow restores the previous task definition (AWS) or image (Azure) automatically when the post-deploy health check fails.', 'To roll back later: re-run the Deploy workflow on the previous version tag; production waits for the named reviewer again.', 'Revert the pull request on main if the code itself must go (a new pull request; the agent does not revert on its own).'];
