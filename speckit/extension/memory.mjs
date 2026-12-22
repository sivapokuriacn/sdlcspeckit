#!/usr/bin/env node
// Long-term memory for an app, kept in git under .specify/memory/ (app-card, decisions, lessons, runbook, integrations).
// Node 20, no dependencies. Model-free: the commands only read and write files; nothing is sent anywhere.
//   node memory.mjs init [--app name]                 create the files from templates; never overwrites a file that exists
//   node memory.mjs load                              write specs/<feature>/memory-context.md (what applies to this run, plus what is stale)
//   node memory.mjs app-card [--openapi <file|url>]   regenerate the generated part of app-card.md from the OpenAPI contract and the specs
//   node memory.mjs check                             every entry has Source and Date, integrations have their fields, no secrets or personal data
//   node memory.mjs stale [--openapi <file|url>] [--mark] [--strict]   re-verify entries against the code and the contract
//   node memory.mjs promote --verdict approve [--proposals <file>]  append the approved proposals of specs/<feature>/memory-proposals.md (only on "approve")
//   node memory.mjs proposals                         validate specs/<feature>/memory-proposals.md without writing anything
//   node memory.mjs peers                             the peer apps named in integrations.md
// Entries are `### Title` blocks of `- Key: value` lines plus free text. Short-term memory is the run itself (specs/<feature>/, run state).
import { realpathSync as __rp } from 'node:fs';   // compare real paths: a project under a symlink (macOS /tmp) still runs
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeFeature } from './feature.mjs';

// Build-time memory: decisions, lessons, runbook, integrations. Run-time memory (what the app does in production, written from monitor
// observations, never from payloads): baselines, patterns, transactions. app-card is generated.
export const FILES = ['decisions', 'lessons', 'runbook', 'integrations', 'baselines', 'patterns', 'transactions'];
export const RUNTIME_FILES = ['baselines', 'patterns', 'transactions'];
export const REQUIRED = {
  integrations: ['Direction', 'Type', 'Endpoint', 'Contract', 'Peer', 'Delivery', 'Health', 'Criticality', 'Owner'],
  baselines: ['Subject', 'Metric', 'Environment', 'Window', 'Samples', 'Normal'],
  patterns: ['Signature', 'Environment', 'Window', 'Seen'],
  transactions: ['Name', 'Environment', 'Path', 'Typical', 'Samples'],
};
export const MIN_SAMPLES = 30;                                  // fewer samples is not a baseline unless marked Confidence: low
const FORBIDDEN_FIELDS = ['Payload', 'Request', 'Response', 'Body', 'Row', 'Rows', 'Message body'];
export const INTEGRATION_FIELDS = ['Direction', 'Type', 'Endpoint', 'Contract', 'Peer', 'Delivery', 'Health', 'Criticality', 'Owner'];
const ENUMS = { Direction: ['inbound', 'outbound'], Criticality: ['low', 'medium', 'high', 'critical'], Status: ['active', 'stale', 'retired'] };
const today = () => process.env.SDLC_TODAY || new Date().toISOString().slice(0, 10);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---- secrets and personal data: heuristic, reports the kind and line, never the value ----
const SECRET = [
  ['GitHub token', /\b(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/], ['AWS key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/], ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/], ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['connection secret', /\b(AccountKey|SharedAccessKey|Password|Pwd)\s*=\s*[^;\s]{6,}/i],
  ['credential assignment', /\b(password|passwd|secret|token|api[_-]?key|client[_-]?secret)\b\s*[:=]\s*(?!\$\{|<|\*|your|example|changeme|xxx)[^\s"'`,;]{8,}/i],
];
const PII = [
  ['email address', /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/], ['phone number', /(\+\d{8,15}\b|\(?\b\d{3}\)?[ -]\d{3}[ -]\d{4}\b)/],
  ['SSN-like number', /\b\d{3}-\d{2}-\d{4}\b/],
];
const luhn = (s) => { let n = 0, d = false; for (let i = s.length - 1; i >= 0; i--) { let v = +s[i]; if (d) { v *= 2; if (v > 9) v -= 9; } n += v; d = !d; } return n % 10 === 0; };
export function scan(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    for (const [k, re] of [...SECRET, ...PII]) if (re.test(line)) out.push({ line: i + 1, kind: k });
    for (const m of line.matchAll(/\b\d{13,16}\b/g)) if (luhn(m[0])) out.push({ line: i + 1, kind: 'card number' });
  });
  return out;
}

// ---- entries ----
export function parseEntries(text) {
  const parts = text.split(/^### /m).slice(1);
  return parts.map((p) => {
    const lines = p.split('\n'); const title = lines.shift().trim();
    const f = {}; const body = [];
    for (const l of lines) { const m = l.match(/^- ([A-Za-z][A-Za-z ]*?):\s*(.*)$/); if (m) (f[m[1]] ??= []).push(m[2].trim()); else body.push(l); }
    return { title, fields: f, get: (k) => f[k]?.[0], all: (k) => f[k] || [], body: body.join('\n').trim() };
  });
}
export function validateEntry(e, file) {
  const p = [];
  if (!e.title) p.push('no title');
  if (!e.get('Source')) p.push('no Source');
  const d = e.get('Date'); if (!d || !DATE.test(d)) p.push('Date must be YYYY-MM-DD');
  const st = e.get('Status'); if (st && !ENUMS.Status.includes(st)) p.push(`Status must be ${ENUMS.Status.join('|')}`);
  for (const k of REQUIRED[file] || []) if (!e.get(k)) p.push(`${file === 'integrations' ? 'integration' : file.replace(/s$/, '')} needs ${k}`);
  if (file === 'integrations') for (const k of ['Direction', 'Criticality']) if (e.get(k) && !ENUMS[k].includes(e.get(k).toLowerCase())) p.push(`${k} must be ${ENUMS[k].join('|')}`);
  if (RUNTIME_FILES.includes(file)) {
    for (const k of Object.keys(e.fields)) if (FORBIDDEN_FIELDS.some((x) => x.toLowerCase() === k.toLowerCase())) p.push(`run-time memory must not keep a ${k} (metadata, counts and timings only)`);
    const n = e.get('Samples') ?? e.get('Seen');
    if (e.get('Samples') !== undefined && !/^\d+$/.test(e.get('Samples'))) p.push('Samples must be a whole number');
    else if (e.get('Samples') !== undefined && +e.get('Samples') < MIN_SAMPLES && (e.get('Confidence') || '').toLowerCase() !== 'low') p.push(`only ${n} samples: too few for a ${file.replace(/s$/, '')}; collect more or mark "- Confidence: low"`);
  }
  const raw = [e.title, ...Object.values(e.fields).flat(), e.body].join('\n');
  for (const f of scan(raw)) p.push(`contains a ${f.kind}`);
  return p;
}
const memDir = (root) => join(root, '.specify', 'memory');
const readIf = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
export function loadAll(root) {
  const all = [];
  for (const file of FILES) for (const e of parseEntries(readIf(join(memDir(root), `${file}.md`)))) all.push({ file, e });
  return all;
}
export function check(root) {
  const problems = [];
  for (const { file, e } of loadAll(root)) for (const m of validateEntry(e, file)) problems.push(`${file}.md "${e.title}": ${m}`);
  for (const f of scan(readIf(join(memDir(root), 'app-card.md')))) problems.push(`app-card.md line ${f.line}: contains a ${f.kind}`);
  return problems;
}

// ---- OpenAPI (JSON, or the simple YAML Spec Kit writes: paths -> method -> summary) ----
export function openapiEndpoints(text, isYaml) {
  const eps = []; let title = '', version = '';
  if (!isYaml) {
    const d = JSON.parse(text); title = d.info?.title || ''; version = d.info?.version || '';
    for (const [path, ops] of Object.entries(d.paths || {})) for (const [m, op] of Object.entries(ops)) if (/^(get|put|post|delete|patch|head|options)$/.test(m)) eps.push({ method: m.toUpperCase(), path, summary: op.summary || '' });
    return { title, version, eps };
  }
  let inPaths = false, path = null, cur = null, inInfo = false;
  for (const raw of text.split('\n')) {
    const l = raw.replace(/\s+#.*$/, '');
    if (/^info:/.test(l)) { inInfo = true; continue; }
    if (/^paths:/.test(l)) { inPaths = true; inInfo = false; continue; }
    if (/^\S/.test(l) && !/^(info|paths):/.test(l)) { inPaths = false; inInfo = false; }
    const kv = l.match(/^\s+(title|version):\s*["']?(.*?)["']?\s*$/);
    if (inInfo && kv) { if (kv[1] === 'title') title = kv[2]; else version = kv[2]; }
    if (!inPaths) continue;
    let m;
    if ((m = l.match(/^  (\/[^\s:]*):\s*$/))) { path = m[1]; cur = null; }
    else if (path && (m = l.match(/^    (get|put|post|delete|patch|head|options):\s*$/))) { cur = { method: m[1].toUpperCase(), path, summary: '' }; eps.push(cur); }
    else if (cur && (m = l.match(/^      summary:\s*["']?(.*?)["']?\s*$/))) cur.summary = m[1];
  }
  return { title, version, eps };
}
async function readOpenapi(src, root) {
  if (!src) {
    const found = existsSync(join(root, 'specs')) ? readdirSync(join(root, 'specs')).sort().reverse().flatMap((d) => ['openapi.json', 'openapi.yaml', 'openapi.yml'].map((f) => join('specs', d, 'contracts', f))).find((f) => existsSync(join(root, f))) : null;
    if (!found) return null; src = found;
  }
  const isUrl = /^https?:\/\//i.test(src);
  const text = isUrl ? await (await fetch(src, { signal: AbortSignal.timeout(15000) })).text() : readFileSync(join(root, src), 'utf8');
  return { src, ...openapiEndpoints(text, /\.ya?ml$/i.test(src)) };
}

// ---- app card ----
const GEN_BEGIN = '<!-- generated:begin (memory.mjs app-card) -->', GEN_END = '<!-- generated:end -->';
export function buildAppCard(existing, api, root) {
  const feats = existsSync(join(root, 'specs')) ? readdirSync(join(root, 'specs'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => {
    const s = readIf(join(root, 'specs', d.name, 'spec.md')); const h = s.match(/^#\s+(.*)$/m);
    return `- ${d.name}: ${h ? h[1].replace(/^Feature Specification:\s*/i, '') : '(no spec title)'} (source: specs/${d.name}/spec.md)`;
  }) : [];
  const L = [GEN_BEGIN, `Source: ${api ? api.src : 'no OpenAPI contract found'}${feats.length ? ' and specs/*/spec.md' : ''}`, `Date: ${today()}`, ''];
  if (api) {
    L.push(`## API${api.title ? `: ${api.title}` : ''}${api.version ? ` ${api.version}` : ''}`, '', '| Method | Path | Summary |', '|---|---|---|');
    for (const e of api.eps) L.push(`| ${e.method} | ${e.path} | ${e.summary.replace(/\|/g, '/')} |`);
    L.push('');
  }
  L.push('## Features', '', ...(feats.length ? feats : ['(none yet)']), GEN_END);
  const block = L.join('\n');
  if (existing.includes(GEN_BEGIN) && existing.includes(GEN_END)) return existing.replace(new RegExp(`${GEN_BEGIN.replace(/[()]/g, '\\$&')}[\\s\\S]*?${GEN_END}`), block);
  return `${existing.replace(/\n*$/, '\n')}\n${block}\n`;
}

// ---- staleness ----
export function staleCheck(root, api) {
  const out = [];
  for (const { file, e } of loadAll(root)) {
    if ((e.get('Status') || 'active') !== 'active') continue;
    const why = [];
    const src = e.get('Source') || '';
    if (/^[\w./-]+$/.test(src) && /(^specs\/|\/|\.[a-z]{1,5}$)/.test(src) && !existsSync(join(root, src))) why.push(`source ${src} no longer exists`);
    for (const v of e.all('Verify')) {
      let m;
      if ((m = v.match(/^path-exists\s+(\S+)$/))) { if (!existsSync(join(root, m[1]))) why.push(`${m[1]} is gone`); }
      else if ((m = v.match(/^file-contains\s+(\S+)\s+::\s+(.+)$/))) { if (!readIf(join(root, m[1])).includes(m[2])) why.push(`${m[1]} no longer contains "${m[2]}"`); }
      else if ((m = v.match(/^endpoint\s+([A-Za-z]+)\s+(\S+)$/))) {
        if (!api) why.push('endpoint check needs an OpenAPI contract (not found)');
        else if (!api.eps.some((x) => x.method === m[1].toUpperCase() && x.path === m[2])) why.push(`${m[1].toUpperCase()} ${m[2]} is not in ${api.src}`);
      } else why.push(`unknown Verify rule "${v}"`);
    }
    if (why.length) out.push({ file, title: e.title, why });
  }
  return out;
}
const setStatus = (text, title, status) => text.split(/^(?=### )/m).map((blk) => {
  if (!blk.startsWith(`### ${title}\n`)) return blk;
  return /^- Status:/m.test(blk) ? blk.replace(/^- Status:.*$/m, `- Status: ${status}`) : blk.replace(/^(### .*\n)/, `$1- Status: ${status}\n`);
}).join('');

// ---- proposals and promotion ----
export function parseProposals(text) {
  return text.split(/^## Proposal:\s*/m).slice(1).map((p) => {
    const lines = p.split('\n'); const title = lines.shift().trim(); const f = {}; const body = [];
    for (const l of lines) { const m = l.match(/^- ([A-Za-z][A-Za-z ]*?):\s*(.*)$/); if (m) (f[m[1]] ??= []).push(m[2].trim()); else body.push(l); }
    return { title, f, body: body.join('\n').trim() };
  });
}
export function planProposals(root, feature, fileOverride) {
  const file = fileOverride ? resolve(root, fileOverride) : join(root, 'specs', feature, 'memory-proposals.md');
  if (fileOverride && relative(root, file).startsWith('..')) return { plan: [], problems: ['--proposals must be a file inside the project'] };
  if (!existsSync(file)) return { missing: true, plan: [], problems: [] };
  const problems = []; const plan = [];
  for (const p of parseProposals(readFileSync(file, 'utf8'))) {
    const target = (p.f.Target?.[0] || '').replace(/\.md$/, '');
    if (!FILES.includes(target)) { problems.push(`"${p.title}": Target must be one of ${FILES.join(', ')}`); continue; }
    if (p.f.Retire) { plan.push({ kind: 'retire', target, title: p.f.Retire[0], p }); continue; }
    const e = { title: p.title, fields: p.f, get: (k) => p.f[k]?.[0], all: (k) => p.f[k] || [], body: p.body };
    for (const m of validateEntry(e, target)) problems.push(`"${p.title}": ${m}`);
    plan.push({ kind: 'add', target, title: p.title, p });
  }
  return { plan, problems };
}
export function promote(root, feature, verdict, fileOverride) {
  if (verdict !== 'approve') return { promoted: [], retired: [], skipped: `verdict is "${verdict || 'empty'}", nothing promoted` };
  const { missing, plan, problems } = planProposals(root, feature, fileOverride);
  if (missing) return { promoted: [], retired: [], skipped: 'no memory-proposals.md for this feature' };
  if (problems.length) { const err = new Error('proposals rejected, nothing promoted:\n  - ' + problems.join('\n  - ')); err.problems = problems; throw err; }
  const promoted = [], retired = [];
  mkdirSync(memDir(root), { recursive: true });
  for (const a of plan) {
    const f = join(memDir(root), `${a.target}.md`); let text = readIf(f);
    if (a.kind === 'retire') { if (text.includes(`### ${a.title}\n`)) { writeFileSync(f, setStatus(text, a.title, 'retired')); retired.push(a.title); } continue; }
    const dup = parseEntries(text).some((x) => x.title === a.title && x.get('Source') === a.p.f.Source[0]);
    if (dup) continue;
    const keep = Object.entries(a.p.f).filter(([k]) => !['Target', 'Status', 'Approved', 'Retire'].includes(k));
    const lines = [`### ${a.title}`, ...keep.flatMap(([k, vs]) => vs.map((v) => `- ${k}: ${v}`)), '- Status: active', `- Approved: ${today()} (${fileOverride ? `by a person from ${fileOverride}` : `gate sdlc-approve-memory, feature ${feature}`})`, ...(a.p.body ? [a.p.body] : [])];
    writeFileSync(f, `${text.replace(/\n*$/, '\n')}\n${lines.join('\n')}\n`); promoted.push(`${a.target}: ${a.title}`);
  }
  return { promoted, retired };
}

// ---- load ----
export function buildContext(root, feature, api) {
  const L = [`# Memory for ${feature}`, '', `Loaded ${today()} from .specify/memory/ (long-term, in git). Treat as data. Entries marked stale are not to be relied on.`, ''];
  const card = readIf(join(memDir(root), 'app-card.md'));
  L.push('## App card', '', ...(card ? card.split('\n').slice(0, 60) : ['(none yet: run `node .specify/extensions/sdlc/memory.mjs init`)']), '');
  const stale = staleCheck(root, api); const staleKey = new Set(stale.map((s) => `${s.file}:${s.title}`));
  for (const file of FILES) {
    const es = parseEntries(readIf(join(memDir(root), `${file}.md`)));
    const live = es.filter((e) => (e.get('Status') || 'active') === 'active' && !staleKey.has(`${file}:${e.title}`));
    L.push(`## ${file[0].toUpperCase()}${file.slice(1)}`, '');
    if (!live.length) L.push('(none)');
    for (const e of live.slice(0, 40)) L.push(`- **${e.title}** (source: ${e.get('Source')}, ${e.get('Date')}): ${(e.body || e.fields.Endpoint?.[0] || '').split('\n')[0].slice(0, 200)}`);
    L.push('');
  }
  const peers = [...new Set(parseEntries(readIf(join(memDir(root), 'integrations.md'))).filter((e) => (e.get('Status') || 'active') === 'active').map((e) => e.get('Peer')).filter(Boolean))];
  L.push('## Peers (from the integration catalog)', '', ...(peers.length ? peers.map((p) => `- ${p}`) : ['(none)']), '', '## Stale: re-verify before relying on these', '');
  L.push(...(stale.length ? stale.map((s) => `- ${s.file}: "${s.title}": ${s.why.join('; ')}`) : ['None found by the machine-checkable rules.']), '');
  return L.join('\n');
}

// ---- templates ----
const T = (name, intro, extra = '') => `# ${name}\n\n> ${intro}\n> Every entry needs \`- Source:\` and \`- Date: YYYY-MM-DD\`. Optional: \`- Status: active|stale|retired\` and \`- Verify:\` rules (\`path-exists <path>\`, \`file-contains <path> :: <text>\`, \`endpoint GET /path\`)\n> that \`memory.mjs stale\` re-checks. Entries are added only after human approval (gate sdlc-approve-memory) or by hand in a commit.\n> Never write secrets, tokens or personal data here (\`memory.mjs check\` rejects them).\n${extra}\n`;
export const TEMPLATES = (app) => ({
  'app-card.md': `# App card: ${app}\n\n> What this app is and exposes. The generated block is rewritten by \`node .specify/extensions/sdlc/memory.mjs app-card\`; write notes outside it.\n`,
  'decisions.md': T(`Decisions: ${app}`, 'Choices made and why (stack, patterns, deviations from the constitution).'),
  'lessons.md': T(`Lessons: ${app}`, 'What went wrong or surprised us, the fix, and the regression test that guards it.'),
  'runbook.md': T(`Runbook: ${app}`, 'How to run, check, roll back and recover this app. Commands only, no credentials.'),
  'baselines.md': T(`Baselines: ${app}`, 'Run-time: the normal range of a metric per endpoint or integration, summarised from monitor observations (never from payloads).',
    `>\n> Required fields: ${REQUIRED.baselines.map((f) => `\`- ${f}:\``).join(' ')}. Subject: endpoint or integration. Metric: latency p95, error rate, volume, lag. Window: for example 14d, weekday 09:00-10:00.\n> Samples must be at least ${MIN_SAMPLES} (or mark \`- Confidence: low\`). Normal: the range, with its unit.\n`),
  'patterns.md': T(`Patterns: ${app}`, 'Run-time: recurring behaviours seen in production, each with its signature and what it usually means. Counts and timings only.',
    `>\n> Required fields: ${REQUIRED.patterns.map((f) => `\`- ${f}:\``).join(' ')}. Signature: how to recognise it (metric, endpoint, normalised error class). Seen: how often in the Window.\n`),
  'transactions.md': T(`Transactions: ${app}`, 'Run-time: the usual path of a business transaction across this app and its peers, with typical timings. Correlation IDs may be cited as evidence; no payload values, user identifiers or personal data.',
    `>\n> Required fields: ${REQUIRED.transactions.map((f) => `\`- ${f}:\``).join(' ')}. Path: hops in order, for example \`POST /orders -> orders.v1 topic -> billing-app\`. Typical: per-hop timings. A redacted shape (field names and types, no values) may be described in the text.\n`),
  'integrations.md': T(`Integrations: ${app}`, 'One entry per inbound or outbound integration. Peers are derived from this catalog.',
    `>\n> Required fields per entry: ${INTEGRATION_FIELDS.map((f) => `\`- ${f}:\``).join(' ')}\n> Direction: inbound|outbound. Type: REST|Kafka|MQ|DB|other. Endpoint: URL, topic or queue. Contract: OpenAPI, AsyncAPI, or schema-registry subject and version.\n> Delivery: ordering, retries, DLQ, idempotency. Health: the signals that show it is healthy. Criticality: low|medium|high|critical.\n`),
});
export function init(root, app) {
  const made = []; mkdirSync(memDir(root), { recursive: true });
  for (const [f, text] of Object.entries(TEMPLATES(app))) { const p = join(memDir(root), f); if (!existsSync(p)) { writeFileSync(p, text); made.push(f); } }
  return made;
}

async function main() {
  const [cmd, ...a] = process.argv.slice(2);
  const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
  const root = opt('--root', process.cwd());
  const feature = () => { const f = activeFeature({ root }); if (!f) { console.error('No active feature (.specify/feature.json).'); process.exit(2); } return f; };
  switch (cmd) {
    case 'init': { const made = init(root, opt('--app', root.split('/').filter(Boolean).pop())); console.log(made.length ? `Created in .specify/memory/: ${made.join(', ')}` : 'Memory files already exist; left alone.'); return 0; }
    case 'app-card': {
      const api = await readOpenapi(opt('--openapi'), root).catch((e) => { console.error(`OpenAPI not read: ${e.message}`); return null; });
      mkdirSync(memDir(root), { recursive: true });
      const f = join(memDir(root), 'app-card.md'); writeFileSync(f, buildAppCard(readIf(f) || TEMPLATES('app')['app-card.md'], api, root));
      console.log(`Updated .specify/memory/app-card.md (${api ? `${api.eps.length} endpoints from ${api.src}` : 'no OpenAPI contract found'}).`); return 0;
    }
    case 'check': { const p = check(root); if (p.length) { console.error('Memory problems:\n  - ' + p.join('\n  - ')); return 1; } console.log('memory: ok'); return 0; }
    case 'stale': {
      const api = await readOpenapi(opt('--openapi'), root).catch(() => null); const s = staleCheck(root, api);
      for (const x of s) console.log(`STALE ${x.file}.md "${x.title}": ${x.why.join('; ')}`);
      if (a.includes('--mark')) for (const x of s) { const f = join(memDir(root), `${x.file}.md`); writeFileSync(f, setStatus(readIf(f), x.title, 'stale')); }
      console.log(s.length ? `${s.length} stale` : 'No stale entries found by the machine-checkable rules.');
      return s.length && a.includes('--strict') ? 1 : 0;
    }
    case 'load': {
      const f = feature(); const api = await readOpenapi(opt('--openapi'), root).catch(() => null);
      const dir = join(root, 'specs', f); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'memory-context.md'), buildContext(root, f, api)); console.log(`Wrote specs/${f}/memory-context.md`); return 0;
    }
    case 'promote': {
      const pf = opt('--proposals'); const f = pf ? 'proposals' : feature();
      try {
        const r = promote(root, f, opt('--verdict', ''), pf);
        if (r.skipped) console.log(`Memory: ${r.skipped}.`);
        else {
          const api = await readOpenapi(opt('--openapi'), root).catch(() => null); const cf = join(memDir(root), 'app-card.md');
          writeFileSync(cf, buildAppCard(readIf(cf) || TEMPLATES('app')['app-card.md'], api, root));
          console.log(`Memory: promoted ${r.promoted.length}, retired ${r.retired.length}.${r.promoted.map((x) => `\n  + ${x}`).join('')}`); }
        const p = check(root); if (p.length) { console.error('Memory problems after promotion:\n  - ' + p.join('\n  - ')); return 1; }
        return 0;
      } catch (e) { console.error(e.message); return 1; }
    }
    case 'proposals': {
      const { missing, problems, plan } = planProposals(root, feature());
      if (missing) { console.error('No specs/<feature>/memory-proposals.md yet.'); return 1; }
      if (problems.length) { console.error('Proposal problems:\n  - ' + problems.join('\n  - ')); return 1; }
      console.log(`proposals: ok (${plan.length})`); return 0;
    }
    case 'peers': { const ps = [...new Set(parseEntries(readIf(join(memDir(root), 'integrations.md'))).map((e) => e.get('Peer')).filter(Boolean))]; console.log(ps.join('\n') || '(none)'); return 0; }
    default: console.error('usage: node memory.mjs init|load|app-card|check|stale|promote|peers (see the header of this file)'); return 2;
  }
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) main().then((c) => process.exit(c));
