// Turns probe outcomes into GitHub issues, safely: deduplicated against open issues, rate limited, cooled down, redacted,
// and every decision (including "did nothing") is returned so the runner can write it to the audit log.
import { createHash } from 'node:crypto';
import { redact, redactEvidence } from './redact.mjs';

export const fingerprint = (...parts) => createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12);
const marker = (fp) => `<!-- monitor:fp=${fp} -->`;
const hasFp = (issue, fp) => typeof issue.body === 'string' && issue.body.includes(marker(fp));
export const BASE_LABEL = 'monitor';

export function issueFor({ config, env, outcome, runId, runUrl }) {
  const probeFailed = outcome.status === 'probe_failed';
  const fp = fingerprint(config.app, env, outcome.check, probeFailed ? 'probe' : 'trip');
  const corr = `monitor-${runId}-${env}-${outcome.check}`;
  const title = probeFailed ? `[monitor] ${env}: probe "${outcome.check}" failed` : `[monitor] ${env}: ${outcome.check} tripped (${outcome.severity})`;
  const labels = probeFailed ? [BASE_LABEL, 'probe-failure', `env:${env}`] : [BASE_LABEL, `severity:${outcome.severity}`, `env:${env}`, `category:${outcome.category}`];
  const L = [marker(fp), `**Environment:** ${env}`, `**Check:** ${outcome.check} (${outcome.probe} probe)`,
    `**Severity:** ${probeFailed ? 'n/a (the monitor could not run this check)' : outcome.severity}`,
    `**Suspected category:** ${probeFailed ? 'monitoring (not an application outage)' : outcome.category}`, `**Correlation ID:** \`${corr}\``, `**Run:** ${runUrl || '(local run)'}`, ''];
  if (probeFailed) L.push('The monitor could not run this check, so nothing is known about the application. Fix the monitor first:', '', `> ${redact(outcome.error, 300)}`);
  else {
    L.push('| Result | Value | Unit | OK |', '|---|---|---|---|');
    for (const r of outcome.results) L.push(`| ${r.name} | ${r.value ?? 'n/a'} | ${r.unit} | ${r.ok ? 'yes' : '**no**'} |`);
    const ev = outcome.results.filter((r) => !r.ok).map((r) => `- ${r.name}: \`${JSON.stringify(redactEvidence(r.evidence))}\``);
    if (ev.length) L.push('', '**Evidence (redacted; counts and timings only):**', ...ev);
  }
  L.push('', '---', 'Opened by the SDLC monitor. It holds no payloads or personal data. To pause it set the repository variable `AGENT_ENABLED` to `false`.');
  return { fp, title, labels, body: L.join('\n'), corr };
}

export async function reportOutcomes({ config, env, outcomes, gh, runId, runUrl, now = Date.now(), verifySha }) {
  const actions = []; const lim = config.limits;
  const bad = outcomes.filter((o) => o.status === 'tripped' || o.status === 'probe_failed');
  const good = outcomes.filter((o) => o.status === 'ok');
  if (!gh) { for (const o of bad) actions.push({ check: o.check, action: 'dry-run', reason: 'no GitHub token: would raise or update an issue' }); return actions; }
  const cooldownMs = lim.cooldown_minutes * 60000;
  const dayStart = new Date(now); dayStart.setUTCHours(0, 0, 0, 0);
  const open = await gh.listIssues({ labels: BASE_LABEL, state: 'open' });
  const recent = await gh.listIssues({ labels: BASE_LABEL, state: 'all', since: new Date(Math.min(dayStart.getTime(), now - cooldownMs)).toISOString() });
  let createdToday = recent.filter((i) => new Date(i.created_at) >= dayStart).length; let openCount = open.length;
  for (const o of bad) {
    const it = issueFor({ config, env, outcome: o, runId, runUrl });
    const existing = open.find((i) => hasFp(i, it.fp));
    if (existing) {
      if (verifySha) { await gh.comment(existing.number, `Still failing after deploy ${verifySha.slice(0, 7)} (${o.status === 'probe_failed' ? 'probe failed' : 'check tripped'}). ${runUrl || ''}`); actions.push({ check: o.check, action: 'commented', reason: 'still failing after deploy', issue: existing.number }); }
      else if (now - new Date(existing.updated_at) >= cooldownMs) { await gh.comment(existing.number, `Still ${o.status === 'probe_failed' ? 'failing to run' : 'tripping'} at ${new Date(now).toISOString()}. ${runUrl || ''}`); actions.push({ check: o.check, action: 'commented', reason: 'still open', issue: existing.number }); }
      else actions.push({ check: o.check, action: 'skipped', reason: 'already open, updated within the cooldown', issue: existing.number });
      continue;
    }
    const closed = recent.find((i) => i.state === 'closed' && hasFp(i, it.fp) && i.closed_at && now - new Date(i.closed_at) < cooldownMs);
    if (closed) { actions.push({ check: o.check, action: 'skipped', reason: 'cooldown after a recent close', issue: closed.number }); continue; }
    if (createdToday >= lim.max_issues_per_day) { actions.push({ check: o.check, action: 'skipped', reason: `daily issue cap (${lim.max_issues_per_day}) reached` }); continue; }
    if (openCount >= lim.max_open_issues) { actions.push({ check: o.check, action: 'skipped', reason: `open issue cap (${lim.max_open_issues}) reached` }); continue; }
    const made = await gh.createIssue({ title: it.title, body: it.body, labels: it.labels });
    createdToday++; openCount++; actions.push({ check: o.check, action: 'created', issue: made.number });
  }
  for (const o of good) for (const kind of ['trip', 'probe']) {
    const fp = fingerprint(config.app, env, o.check, kind); const existing = open.find((i) => hasFp(i, fp));
    if (!existing) continue;
    const text = verifySha ? `Verified fixed after deploy ${verifySha.slice(0, 7)}: the check passes. ${runUrl || ''}` : `Recovered at ${new Date(now).toISOString()}: the check passes. ${runUrl || ''}`;
    await gh.comment(existing.number, text);
    if (lim.auto_close) { await gh.close(existing.number); actions.push({ check: o.check, action: 'closed', reason: verifySha ? 'verified after deploy' : 'recovered', issue: existing.number }); }
    else actions.push({ check: o.check, action: 'commented', reason: verifySha ? 'verified after deploy (left open for a person)' : 'recovered (left open for a person)', issue: existing.number });
  }
  return actions;
}

// The monitor itself must not fail silently: a scheduled check that no run has satisfied for too long raises its own issue.
export async function heartbeat({ config, gh, now = Date.now(), runUrl }) {
  const runs = (await gh.listRuns({ workflow: 'monitor.yml', status: 'success', per_page: 30 })).filter((r) => !/heartbeat/i.test(r.display_title || r.name || ''));
  const last = runs[0] ? new Date(runs[0].created_at).getTime() : null;
  const ageMin = last ? Math.round((now - last) / 60000) : null;
  const stopped = last === null || ageMin > config.heartbeat.max_age_minutes;
  const fp = fingerprint(config.app, 'heartbeat');
  const open = await gh.listIssues({ labels: 'monitor-heartbeat', state: 'open' });
  const existing = open.find((i) => hasFp(i, fp));
  if (!stopped) {
    if (existing) { await gh.comment(existing.number, `The monitor ran ${ageMin} minutes ago. Recovered. ${runUrl || ''}`); if (config.limits.auto_close) await gh.close(existing.number); }
    return { stopped: false, ageMin, action: existing ? 'commented' : 'none' };
  }
  if (existing) return { stopped: true, ageMin, action: 'skipped', reason: 'heartbeat issue already open' };
  const made = await gh.createIssue({ title: `[monitor] heartbeat: no successful monitor run for ${ageMin === null ? 'a long time' : `${ageMin} minutes`}`, labels: ['monitor-heartbeat', BASE_LABEL, 'severity:high'],
    body: `${marker(fp)}\nThe monitor's workflow has not completed successfully within ${config.heartbeat.max_age_minutes} minutes. The application is NOT being watched.\n\nCheck: Actions > Monitor (disabled? failing? runner offline? GitHub disables scheduled workflows after 60 days without repository activity), and the repository variable AGENT_ENABLED.\n\n${runUrl || ''}` });
  return { stopped: true, ageMin, action: 'created', issue: made.number };
}
