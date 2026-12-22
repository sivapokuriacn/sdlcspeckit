#!/usr/bin/env node
// Application agent: the DETERMINISTIC half. A model run sits between `preflight` and `finish` and can only write local files and commit locally;
// everything with a consequence (caps, the kill switch, guarding the diff, proving the reproduction, pushing, opening the pull request, asking a
// peer, asking for production approval) happens here, in code that can be tested.
//   agent.mjs validate | preflight | guard | finish | card | verify-protection | approval-request
// Environment: GITHUB_REPOSITORY, GITHUB_TOKEN or AGENT_GITHUB_TOKEN (scoped token), GITHUB_API_URL, GITHUB_RUN_ID, GITHUB_SERVER_URL, AGENT_ENABLED=false (kill switch),
// AGENT_PEER_TOKEN (token for peer repositories, only ever used to open an issue there), GITHUB_OUTPUT (Actions sets it).
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync, realpathSync as __rp } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './lib/config.mjs';
import { checkDiff, gitDiff } from './lib/guard.mjs';
import { verifyRepro } from './lib/repro.mjs';
import { idOk, branchFor, parseMonitorIssue, countAttempts, attemptComment, incidentMarkdown, writeIncident, readResult, validateResult } from './lib/incident.mjs';
import { readCatalog, resolvePeer, peerRequest, dispatchPayload } from './lib/peers.mjs';
import { verifyProtection, approvalRequest, ROLLBACK_STEPS } from './lib/promotion.mjs';
import { findSpec, loadSpec, operations } from './lib/openapi.mjs';
import { buildCard, buildTools } from './lib/card.mjs';
import { createGithub } from '../monitor/lib/github.mjs';
import { redact } from '../monitor/lib/redact.mjs';

const NEVER_TRIGGER = ['agent-filed', 'needs-human', 'probe-failure'];
const flag = (a, n, d) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : d; };
const flags = (a, n) => a.flatMap((x, i) => (x === n ? [a[i + 1]] : []));
const git = (root, args, o = {}) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', ...o });

export async function main(argv = process.argv.slice(2), { env = process.env, io = { log: console.log, err: console.error }, root = process.cwd(), ghFactory } = {}) {
  const [cmd, ...a] = argv;
  const out = join(root, 'agent-out'); const cfgFile = flag(a, '--config', join(root, '.specify', 'agent.yml'));
  const today = env.SDLC_TODAY || new Date().toISOString().slice(0, 10);
  const runUrl = env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : '';
  const audit = (rec) => { mkdirSync(out, { recursive: true }); appendFileSync(join(out, 'audit.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), run_id: env.GITHUB_RUN_ID || 'local', command: cmd, ...rec })}\n`); };
  const emit = (k, v) => { const line = `${k}=${String(v).replace(/[\r\n]+/g, ' ')}`; io.log(line); if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${line}\n`); };
  const mkGh = (repo, token) => (ghFactory ? ghFactory(token, repo) : createGithub({ token, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) }));
  const token = env.AGENT_GITHUB_TOKEN || env.GITHUB_TOKEN;
  if (!['validate', 'peers', 'preflight', 'guard', 'finish', 'card', 'verify-protection', 'approval-request'].includes(cmd)) { io.err('usage: agent.mjs validate|peers|preflight|guard|finish|card|verify-protection|approval-request'); return 2; }
  let cfg;
  try { cfg = loadConfig(cfgFile); } catch (e) { io.err(redact(e.message, 1500)); return 2; }
  if (cmd === 'validate') { io.log(`agent.yml is valid (app ${cfg.app}, ${cfg.enabled ? 'enabled' : 'DISABLED'})`); return 0; }

  if (cmd === 'peers') {
    const names = [...new Set(readCatalog(root).filter((e) => e.active && e.Peer).map((e) => e.Peer))];
    for (const n of names) io.log(`peer ${n}: ${cfg.peers[n] ?? cfg.peers[n.toLowerCase()] ? 'repository set' : 'NO repository in .specify/agent.yml peers (incidents caused by it are handed to a person)'}`);
    if (!names.length) io.log('no peers in the integration catalog'); return 0;
  }
  if (cmd === 'card') {
    const rel = findSpec(root, cfg); mkdirSync(join(root, '.specify', 'agent'), { recursive: true });
    if (!rel) { io.log('no OpenAPI document found (openapi.json/yaml, src/main/resources/openapi.*): card written without API tools'); }
    let ops = []; try { if (rel) ops = operations(loadSpec(root, rel)); } catch (e) { io.err(`could not read ${rel}: ${redact(e.message, 200)}`); return 1; }
    const tools = buildTools(ops, cfg);
    writeFileSync(join(root, '.specify', 'agent', 'agent-card.json'), `${JSON.stringify(buildCard({ cfg, ops }), null, 2)}\n`);
    writeFileSync(join(root, '.specify', 'agent', 'mcp-tools.json'), `${JSON.stringify({ generated_from: rel || null, tools }, null, 2)}\n`);
    writeFileSync(join(root, '.specify', 'agent', 'mcp.json'), `${JSON.stringify({ mcpServers: { 'app-api': { command: 'node', args: ['.specify/extensions/agent/mcp-server.mjs', '.specify/agent/mcp-tools.json'], env: { MCP_BASE_URL: `\${${cfg.mcp.base_url_env}:-}`, MCP_BEARER: '${MCP_BEARER:-}' } } } }, null, 2)}\n`);
    io.log(`card and ${tools.length} MCP tool(s) written to .specify/agent/ (${cfg.mcp.allow_write ? 'writes allowed' : 'read-only'})`); return 0;
  }
  if (cmd === 'guard') {
    const base = flag(a, '--base'); if (!base) { io.err('guard needs --base <sha>'); return 2; }
    const r = checkDiff({ diffText: gitDiff(root, base), cfg });
    for (const v of r.violations) io.err(`${v.rule}: ${v.path || '(whole change)'} - ${v.reason}`);
    io.log(r.violations.length ? 'guard: STOP' : `guard: ok (${r.files.length} files, ${r.lines} lines)`); return r.violations.length ? 1 : 0;
  }
  const killed = String(env.AGENT_ENABLED ?? '').toLowerCase() === 'false' || !cfg.enabled;
  if (cmd === 'verify-protection' || cmd === 'approval-request') {
    if (!token || !env.GITHUB_REPOSITORY) { io.err('needs GITHUB_REPOSITORY and a token'); return 2; }
    const gh = mkGh(env.GITHUB_REPOSITORY, token); const envName = flag(a, '--env', cfg.promotion.higher_environments[0] || 'production');
    const prot = await verifyProtection({ gh, env: envName, approvers: cfg.approvals.production });
    if (cmd === 'verify-protection') { io.log(`${envName}: ${prot.status.toUpperCase()} - ${prot.detail}`); return prot.status === 'protected' ? 0 : 1; }
    if (killed) { io.log('agent disabled: no approval request posted'); return 0; }
    let n = Number(flag(a, '--pr'));
    if (!n && flag(a, '--sha')) { const ps = await gh.commitPulls(flag(a, '--sha')); const m = ps.find((p) => String(p.head?.ref).startsWith('agent/') && p.merged_at); if (!m) { io.log('the deployed commit is not an agent pull request: no approval request needed'); return 0; } n = m.number; }
    if (!n) { io.err('approval-request needs --pr <number> or --sha <commit>'); return 2; }
    const pr = await gh.getPull(n); const files = await gh.pullFiles(n);
    const evid = (pr.body || '').split(/^### Evidence\s*$/m)[1]?.split(/^#{1,3} /m)[0]?.split('\n').map((l) => l.replace(/^- /, '').trim()).filter(Boolean) || [];
    let body = approvalRequest({ app: cfg.app, pr, env: envName, approvers: cfg.approvals.production, evidence: evid, files, rollback: ROLLBACK_STEPS, runUrl, lower: flags(a, '--lower') });
    if (prot.status !== 'protected') body += `\n\n> **Warning (${prot.status}):** ${prot.detail}. Production approval is NOT guaranteed to be gated until the environment names its reviewers.`;
    await gh.comment(n, body); audit({ pr: n, env: envName, protection: prot.status }); io.log(`approval request posted on #${n} (${envName} protection: ${prot.status})`); return prot.status === 'protected' ? 0 : 3;
  }

  // ---- preflight ----
  if (cmd === 'preflight') {
    const source = flag(a, '--source', 'manual'); const gh = token && env.GITHUB_REPOSITORY ? mkGh(env.GITHUB_REPOSITORY, token) : null;
    const stop = (reason, extra = {}) => { audit({ go: false, reason, ...extra }); emit('go', 'false'); emit('reason', reason); return 0; };
    if (killed) return stop('kill switch: AGENT_ENABLED=false or enabled: false in agent.yml');
    if (!gh) return stop('no GITHUB_TOKEN / GITHUB_REPOSITORY: nothing to read');
    let id, issue = null, body = '', url = '', meta = {}, comments = [];
    if (source === 'issue' || source === 'manual') {
      const n = Number(flag(a, '--issue')); if (!n) return stop('no issue number');
      issue = await gh.getIssue(n); const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
      const bad = labels.find((l) => NEVER_TRIGGER.includes(l)); if (bad) return stop(`issue #${n} is labelled ${bad}: the agent does not act on its own output or on a handed-off problem`);
      if (source === 'issue' && !labels.some((l) => [...cfg.triggers.labels, 'agent-request'].includes(l))) return stop(`issue #${n} has none of the trigger labels (${cfg.triggers.labels.join(', ')}, agent-request)`);
      if (issue.pull_request) return stop(`#${n} is a pull request`);
      id = `i${n}`; body = issue.body || ''; url = issue.html_url || ''; meta = parseMonitorIssue(body); comments = await gh.listComments(n);
      if (countAttempts(comments) >= cfg.limits.max_attempts) {
        await gh.addLabels(n, ['needs-human']); await gh.comment(n, `Agent: ${cfg.limits.max_attempts} attempts have not resolved this. Handing it to a person; I will not try again unless the \`needs-human\` label is removed and the attempt comments are cleared.`);
        return stop(`attempt limit reached (${cfg.limits.max_attempts}); handed off`, { issue: n });
      }
    } else if (source === 'ci') {
      const branch = flag(a, '--branch', ''); const runId = flag(a, '--run-id', '');
      if (!/^\d+$/.test(runId)) return stop('no run id');
      if (branch.startsWith('agent/')) return stop(`CI failed on ${branch}: that is the agent's own branch, so it is not re-triggered (loop prevention)`);
      if (branch !== cfg.base_branch) return stop(`CI failure on ${branch || '(unknown)'}, not ${cfg.base_branch}: not acted on`);
      id = `ci${runId}`; body = `CI workflow run ${runId} failed on ${branch}. Read the log with the run URL, then reproduce.`; url = flag(a, '--url', '');
    } else if (source === 'dispatch') {
      id = `d${flag(a, '--run-id', env.GITHUB_RUN_ID || '0')}`; body = env.AGENT_EVENT_SUMMARY || ''; if (!body) return stop('dispatch carried no summary');
    } else return stop(`unknown source ${source}`);
    if (!idOk(id)) return stop(`bad incident id ${id}`);
    // caps (counted through the API, so they survive across runs)
    const since = `${today}T00:00:00Z`;
    const runs = await gh.listRuns({ workflow: 'agent.yml', created: `>=${today}`, per_page: 100 }).catch(() => []);
    if (runs.length > cfg.limits.max_runs_per_day) return stop(`daily run cap reached (${runs.length - 1} earlier runs today, limit ${cfg.limits.max_runs_per_day})`);
    const prs = (await gh.listPulls({ state: 'all' })).filter((p) => String(p.head?.ref).startsWith('agent/') && String(p.created_at) >= since);
    if (prs.length >= cfg.limits.max_prs_per_day) return stop(`daily pull request cap reached (${prs.length}/${cfg.limits.max_prs_per_day})`);
    const base = git(root, ['rev-parse', 'HEAD']).stdout.trim();
    writeIncident(root, id, { md: incidentMarkdown({ id, source, url, meta, body, comments }), state: { source, issue: issue?.number ?? null, base, url } });
    audit({ go: true, id, source, issue: issue?.number, base });
    emit('go', 'true'); emit('id', id); emit('base', base); emit('branch', branchFor(id)); emit('issue', issue?.number ?? ''); return 0;
  }

  // ---- finish ----
  const id = flag(a, '--id'); if (!idOk(id || '')) { io.err('finish needs --id'); return 2; }
  const dir = join(root, '.specify', 'incidents', id);
  const state = existsSync(join(dir, 'state.json')) ? JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) : null;
  if (!state) { io.err(`no incident state for ${id}`); return 2; }
  if (killed) { audit({ id, kill_switch: true }); io.log('agent disabled: nothing pushed, nothing opened'); return 0; }
  const gh = mkGh(env.GITHUB_REPOSITORY, token); const n = state.issue; const base = flag(a, '--base', state.base);
  const nAttempt = (n ? countAttempts(await gh.listComments(n)) : 0) + 1;
  const note = async (text) => { if (n) await gh.comment(n, text); else io.log(text); };
  const handoff = async (reason, outcome = 'handoff') => {
    audit({ id, outcome, reason: redact(reason, 300) });
    if (n) { await gh.addLabels(n, nAttempt >= cfg.limits.max_attempts || outcome === 'handoff' ? ['needs-human'] : []).catch(() => {}); await note(`${attemptComment({ outcome, run: env.GITHUB_RUN_ID, n: nAttempt, detail: reason })}\n\n${runUrl ? `Run: ${runUrl}` : ''}`); }
    io.log(`handoff: ${redact(reason, 300)}`); return 0;
  };
  let result; try { result = readResult(root, id); } catch (e) { return handoff(`result.json is not valid JSON (${e.message.slice(0, 60)})`); }
  if (!result) return handoff('the model run produced no result.json');
  const errs = validateResult(result); if (errs.length) return handoff(`result.json is incomplete: ${errs.join('; ')}`);

  if (result.outcome === 'no-action') { audit({ id, outcome: 'no-action' }); await note(`${attemptComment({ outcome: 'no-action', run: env.GITHUB_RUN_ID, n: nAttempt, detail: result.summary })}`); return 0; }
  if (result.outcome === 'handoff') return handoff(`${result.reason}\n\n${result.summary}`);

  if (result.outcome === 'peer') {
    const r = resolvePeer({ catalog: readCatalog(root), cfg, integration: result.integration, peer: result.peer });
    if (r.error) return handoff(`${r.error}. Summary: ${result.summary}`);
    if (!r.repo) return handoff(`the peer "${r.entry.Peer}" has no repository in .specify/agent.yml peers, so I cannot raise an issue there. Summary: ${result.summary}`);
    const since = `${today}T00:00:00Z`; const filed = (await gh.listIssues({ labels: 'agent-filed', since })).length;
    if (filed >= cfg.limits.max_issues_per_day) return handoff(`daily issue cap reached (${filed}/${cfg.limits.max_issues_per_day}); not filing in ${r.repo}`);
    const req = peerRequest({ app: cfg.app, result, entry: r.entry, sourceIssue: state.url || (n ? `#${n}` : ''), repoSlug: env.GITHUB_REPOSITORY, runUrl });
    const peerGh = mkGh(r.repo, env.AGENT_PEER_TOKEN || token);
    const issue = await peerGh.createIssue({ title: req.title, body: req.body, labels: req.labels }).catch((e) => ({ error: redact(e.message, 200) }));
    if (issue.error) return handoff(`could not open an issue in ${r.repo}: ${issue.error}`);
    if (env.AGENT_PEER_DISPATCH === 'yes') await peerGh.dispatch('agent-request', dispatchPayload({ app: cfg.app, result, entry: r.entry, sourceIssue: state.url })).catch(() => {});
    audit({ id, outcome: 'peer', peer: r.entry.Peer, peer_issue: issue.html_url });
    await note(`${attemptComment({ outcome: 'peer', run: env.GITHUB_RUN_ID, n: nAttempt, detail: `Our side checks out. Asked the owner of ${r.entry.Peer}: ${issue.html_url}. I changed nothing in their code. If you disagree, decide it here.` })}`);
    if (n) await gh.addLabels(n, ['needs-human']).catch(() => {}); io.log(`peer request: ${issue.html_url}`); return 0;
  }

  // fixed
  const branch = branchFor(id); const cur = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim();
  if (cur !== branch) return handoff(`the fix is on branch "${cur}", not ${branch}`);
  const d = checkDiff({ diffText: gitDiff(root, base), cfg });
  if (d.violations.length) return handoff(`the change was stopped by the guard: ${d.violations.map((v) => `${v.rule} ${v.path || ''} (${v.reason})`).join('; ')}`);
  const rep = verifyRepro({ root, base, command: result.reproduction_command, testFiles: d.testFiles, cfg });
  if (!rep.ok) return handoff(`reproduction not proven: ${rep.reason}${rep.beforeTail ? `. Before the fix: ${rep.beforeTail}` : ''}`);
  const prsToday = (await gh.listPulls({ state: 'all' })).filter((p) => String(p.head?.ref).startsWith('agent/') && String(p.created_at) >= `${today}T00:00:00Z`);
  if (prsToday.length >= cfg.limits.max_prs_per_day) return handoff(`daily pull request cap reached (${prsToday.length}/${cfg.limits.max_prs_per_day})`);
  // push: ONLY agent/ branches, token as a one-off header, never in a URL or git config
  const hdr = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
  const push = git(root, ['-c', `http.extraheader=${hdr}`, 'push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`]);
  if (push.status !== 0) return handoff(`push failed: ${String(push.stderr).split(token).join('[token]').split(hdr).join('[header]').slice(0, 200)}`);
  const lines = (t) => (t || []).map((x) => `- ${redact(x, 300)}`).join('\n') || '- (none)';
  const prBody = [`Refs ${n ? `#${n}` : state.url || id}`, '', `## Summary`, redact(result.summary, 1500), '', '## Root cause', redact(result.root_cause, 1500), '',
    '### Evidence', lines(result.evidence), '', '## Reproduction (proven by the framework, not claimed)', `- Command: \`${result.reproduction_command}\``, `- Without the fix (new tests only): exit ${rep.beforeExit} (fails, as required)`, `- With the fix: exit ${rep.afterExit} (passes)`, `- Tests added or changed: ${d.testFiles.join(', ')}`, '', '## Tests run by the agent', redact(result.tests_run, 600), '',
    '## Ruled out', lines(result.ruled_out), '', '## Diff', `${d.files.length} file(s), ${d.lines} line(s); the guard found no protected, contract or route changes.`, '',
    '## Proposed lesson (NOT yet in memory)', '', `## Proposal: ${redact(result.lesson.title, 120)}`, '- Target: lessons', `- Source: ${runUrl || state.url || id}`, `- Date: ${today}`, `- Lesson: ${redact(result.lesson.text, 600)}`, '', '---', 'Opened by the application agent. It does not merge. A person reviews and merges; production still needs the named approver.'].join('\n');
  const pr = await gh.createPull({ title: `fix: ${redact(result.summary, 90).replace(/\n/g, ' ')} [agent]`, head: branch, base: cfg.base_branch, body: prBody });
  await gh.ensureLabel('agent', '5319e7').catch(() => {}); await gh.addLabels(pr.number, ['agent']).catch(() => {});
  await note(`${attemptComment({ outcome: 'fixed', run: env.GITHUB_RUN_ID, n: nAttempt, detail: `Reproduced with a failing test, fixed, and opened ${pr.html_url}. A person must review and merge.` })}`);
  writeFileSync(join(dir, 'lesson-proposal.md'), `## Proposal: ${result.lesson.title}\n- Target: lessons\n- Source: ${pr.html_url}\n- Date: ${today}\n- Lesson: ${result.lesson.text}\n`);
  audit({ id, outcome: 'fixed', pr: pr.number, files: d.files.length, lines: d.lines }); io.log(`pull request opened: ${pr.html_url}`); return 0;
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) main().then((c) => process.exit(c), (e) => { console.error(redact(e.stack || e.message, 1500)); process.exit(1); });
