// Cross-app: the agent NEVER edits another app's code. It asks the peer's owner (an issue in the peer's repository, or a dispatch event
// that the peer's agent listens for). Peers come from the integration catalog (.specify/memory/integrations.md) and the repositories in agent.yml.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from '../../monitor/lib/redact.mjs';

export function readCatalog(root) {
  const f = join(root, '.specify', 'memory', 'integrations.md'); if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split(/^### /m).slice(1).map((blk) => {
    const lines = blk.split('\n'); const title = lines.shift().trim(); const fields = {};
    for (const l of lines) { const m = l.match(/^- ([A-Za-z]+):\s*(.*)$/); if (m && !(m[1] in fields)) fields[m[1]] = m[2].trim(); }
    return { title, ...fields, active: (fields.Status || 'active') === 'active' };
  });
}
export function resolvePeer({ catalog, cfg, integration, peer }) {
  const entry = catalog.find((e) => e.active && e.title.toLowerCase() === String(integration).toLowerCase());
  if (!entry) return { error: `integration "${integration}" is not in the catalog (.specify/memory/integrations.md), so there is no known peer to ask` };
  if (String(entry.Peer).toLowerCase() !== String(peer).toLowerCase()) return { error: `the catalog says the peer of "${entry.title}" is "${entry.Peer}", not "${peer}"` };
  const repo = cfg.peers[entry.Peer] ?? cfg.peers[String(entry.Peer).toLowerCase()];
  return { entry, repo: repo || null };
}
export function peerRequest({ app, result, entry, sourceIssue, repoSlug, runUrl }) {
  const list = (a) => (a?.length ? a.map((x) => `- ${redact(x, 300)}`).join('\n') : '- (none)');
  const title = `[agent-request] ${app}: ${redact(entry.title, 80)} integration problem`;
  const body = [`**From:** ${app} (${repoSlug || 'unknown repository'}) — application agent`, `**Integration:** ${redact(entry.title, 120)} (${entry.Direction || '?'} ${entry.Type || '?'}, ${redact(entry.Endpoint || '?', 120)})`,
    `**Contract:** ${redact(entry.Contract || 'not recorded', 200)}`, `**Criticality:** ${entry.Criticality || '?'}`, `**Our incident:** ${sourceIssue || '(none)'}`, `**Run:** ${runUrl || '(local)'}`, '',
    '**Summary**', redact(result.summary, 1500), '', '**Suspected cause (ours is ruled out below, yours is a hypothesis)**', redact(result.suspected_cause, 1000), '',
    '**Evidence (counts, timings and IDs only; no payloads)**', list(result.evidence), '', '**Correlation IDs**', list(result.correlation_ids), '', '**Already ruled out on our side**', list(result.ruled_out), '',
    '---', `Opened by ${app}'s application agent. It changed nothing in your code. If you disagree with this diagnosis, say so here; disagreements between agents are decided by a person.`].join('\n');
  return { title, body, labels: ['agent-request'] };
}
export function dispatchPayload({ app, result, entry, sourceIssue }) {
  return { from_app: app, integration: redact(entry.title, 120), summary: redact(result.summary, 600), suspected_cause: redact(result.suspected_cause, 400), correlation_ids: (result.correlation_ids || []).slice(0, 5).map((x) => redact(x, 100)), reply_to: sourceIssue || '' };
}
