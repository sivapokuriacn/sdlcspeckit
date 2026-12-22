// Reads and validates .specify/agent.yml. Unknown keys are errors. No tokens or secrets in this file: the agent's GitHub token and
// the model key are repository secrets (AGENT_GITHUB_TOKEN, ANTHROPIC_API_KEY).
import { readFileSync } from 'node:fs';
import { parse } from '../../monitor/lib/yaml.mjs';

const TOP = ['app', 'enabled', 'base_branch', 'limits', 'triggers', 'test_commands', 'protected_paths', 'contract_paths', 'approvals', 'promotion', 'peers', 'mcp', 'card'];
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
export const DEFAULT_PROTECTED = ['.github/workflows/**', '.github/actions/**', 'deploy/**', '.claude/**', '.specify/agent.yml', '.specify/monitor.yml', '.specify/memory/constitution.md', '.specify/extensions/**', '.env', '.env.*', '**/*.pem', '**/*.key', '**/id_rsa*', '**/credentials*'];
export const DEFAULT_CONTRACTS = ['**/openapi.json', '**/openapi.yaml', '**/openapi.yml', 'specs/**/contracts/**', '**/*.avsc', '**/asyncapi.*', '**/*.proto', '**/*.wsdl'];
const SHELL_META = /[;&|`$<>()\\"'\n]/;

export function validate(cfg) {
  const e = [];
  if (!isObj(cfg)) return { errors: ['agent.yml is empty or not a map'] };
  for (const k of Object.keys(cfg)) if (!TOP.includes(k)) e.push(`unknown top-level key "${k}" (allowed: ${TOP.join(', ')})`);
  if (typeof cfg.app !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(cfg.app)) e.push('app: lowercase letters, digits and dashes');
  if (cfg.enabled !== undefined && typeof cfg.enabled !== 'boolean') e.push('enabled must be true or false');
  if (cfg.base_branch !== undefined && !/^[\w./-]+$/.test(cfg.base_branch)) e.push('base_branch is not a valid branch name');
  const sub = (name, allowed, check) => {
    const v = cfg[name]; if (v === undefined) return; if (!isObj(v)) { e.push(`${name} must be a map`); return; }
    for (const [k, x] of Object.entries(v)) { if (!allowed.includes(k)) e.push(`${name}: unknown key "${k}"`); else check(k, x); }
  };
  sub('limits', ['max_runs_per_day', 'max_prs_per_day', 'max_issues_per_day', 'max_attempts', 'max_budget_usd', 'max_files_changed', 'max_diff_lines'], (k, x) => { if (typeof x !== 'number' || x < 0) e.push(`limits.${k} must be a number >= 0`); });
  sub('triggers', ['labels', 'ci_workflows'], (k, x) => { if (!Array.isArray(x) || !x.every((y) => typeof y === 'string' && y)) e.push(`triggers.${k} must be a list of names`); });
  for (const k of ['protected_paths', 'contract_paths']) if (cfg[k] !== undefined && !(Array.isArray(cfg[k]) && cfg[k].every((x) => typeof x === 'string' && x && !x.startsWith('/') && !x.includes('..')))) e.push(`${k} must be a list of relative globs`);
  if (cfg.test_commands !== undefined) {
    if (!Array.isArray(cfg.test_commands) || !cfg.test_commands.length) e.push('test_commands must be a non-empty list of command prefixes');
    else for (const c of cfg.test_commands) if (typeof c !== 'string' || !c.trim() || SHELL_META.test(c)) e.push(`test_commands: "${c}" must be a plain command with no shell characters`);
  }
  sub('approvals', ['merge', 'production'], (k, x) => {
    if (k === 'merge' && x !== 'human') e.push('approvals.merge: only "human" is supported (the agent never merges its own pull request)');
    if (k === 'production' && !(Array.isArray(x) && x.every((y) => typeof y === 'string' && /^[A-Za-z0-9-]{1,39}$/.test(y)))) e.push('approvals.production must be a list of GitHub logins (the named people who approve production)');
  });
  sub('promotion', ['lower_environments', 'higher_environments', 'deploy_workflow'], (k, x) => {
    if (k === 'deploy_workflow' ? typeof x !== 'string' : !(Array.isArray(x) && x.every((y) => typeof y === 'string'))) e.push(`promotion.${k} has the wrong type`);
  });
  if (cfg.peers !== undefined) { if (!isObj(cfg.peers)) e.push('peers must be a map: peer app -> owner/repo'); else for (const [k, v] of Object.entries(cfg.peers)) if (typeof v !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(v)) e.push(`peers.${k} must be owner/repo`); }
  sub('mcp', ['allow_write', 'base_url_env'], (k, x) => { if (k === 'allow_write' && typeof x !== 'boolean') e.push('mcp.allow_write must be true or false'); if (k === 'base_url_env' && !/^[A-Z][A-Z0-9_]*$/.test(x)) e.push('mcp.base_url_env must be an environment variable name'); });
  sub('card', ['url', 'version', 'description'], (k, x) => { if (typeof x !== 'string') e.push(`card.${k} must be text`); });
  return { errors: e };
}
export function normalise(cfg) {
  const c = structuredClone(cfg);
  c.enabled ??= true; c.base_branch ??= 'main';
  c.limits = { max_runs_per_day: 20, max_prs_per_day: 3, max_issues_per_day: 3, max_attempts: 3, max_budget_usd: 2, max_files_changed: 15, max_diff_lines: 600, ...(c.limits || {}) };
  c.triggers = { labels: ['monitor'], ci_workflows: ['CI'], ...(c.triggers || {}) };
  c.protected_paths = c.protected_paths ?? DEFAULT_PROTECTED; c.contract_paths = c.contract_paths ?? DEFAULT_CONTRACTS;
  c.test_commands ??= ['./gradlew test', 'npm test', 'pytest'];
  c.approvals = { merge: 'human', production: [], ...(c.approvals || {}) };
  c.promotion = { lower_environments: ['dev'], higher_environments: ['production'], deploy_workflow: 'Deploy', ...(c.promotion || {}) };
  c.peers ??= {}; c.mcp = { allow_write: false, base_url_env: 'MCP_BASE_URL', ...(c.mcp || {}) }; c.card ??= {};
  return c;
}
export function loadConfig(file) {
  const cfg = parse(readFileSync(file, 'utf8')); const { errors } = validate(cfg);
  if (errors.length) { const err = new Error(`${file} is not valid:\n  - ${errors.join('\n  - ')}`); err.errors = errors; throw err; }
  return normalise(cfg);
}
export const isSafeCommand = (cmd, cfg) => typeof cmd === 'string' && !SHELL_META.test(cmd) && /^[\w./:=@ +-]{1,200}$/.test(cmd) && cfg.test_commands.some((p) => cmd === p || cmd.startsWith(`${p} `));
