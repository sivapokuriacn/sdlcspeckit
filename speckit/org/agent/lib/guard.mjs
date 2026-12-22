// Deterministic guardrails over what the agent changed. The model cannot talk its way past these: they read the git diff.
import { spawnSync } from 'node:child_process';

export function globToRegExp(glob) {
  let r = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') { if (glob[i + 1] === '*') { i++; if (glob[i + 1] === '/') { i++; r += '(?:.*/)?'; } else r += '.*'; } else r += '[^/]*'; }
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${r}$`);
}
export const matchesAny = (path, globs) => globs.some((g) => globToRegExp(g).test(path));
const TEST_FILE = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[a-z]+$|(Test|Tests|IT)\.(java|kt|scala|groovy|cs)$|(^|\/)test_[^/]*\.py$|_test\.(py|go|rb)$|(^|\/)src\/test\//i;
export const isTestFile = (p) => TEST_FILE.test(p) && !/(^|\/)specs\/\d/.test(p);
const WEAKEN = /@Disabled\b|@Ignore\b|\b(xit|xdescribe|xtest)\(|\.(skip|todo)\(|\b(it|test|describe)\.skip\b|pytest\.mark\.skip|@unittest\.skip|\bt\.Skip\(|\[Fact\(Skip|@Test\(enabled\s*=\s*false\)/;
const ROUTE = /@(Get|Post|Put|Delete|Patch|Request)Mapping\b|@RestController\b|@Controller\b|\b(app|router|server)\.(get|post|put|patch|delete|all|use)\(|@(app|router|bp)\.(route|get|post|put|delete)\(|@(Get|Post|Put|Delete|Patch)\(['"`/]|\b(path|re_path)\(\s*r?['"]|\bhttp\.HandleFunc\(|\.(GET|POST|PUT|DELETE)\(["']\/|\bMapGet\(|\bMapPost\(|\[(HttpGet|HttpPost|HttpPut|HttpDelete|Route)\b/;

// unified diff (-U0) -> [{ path, added: [lines], removed: [lines], deleted: bool }]
export function parseDiff(text) {
  const files = []; let cur = null;
  for (const l of text.split('\n')) {
    let m;
    if ((m = l.match(/^diff --git a\/(.+) b\/(.+)$/))) { cur = { path: m[2], added: [], removed: [], deleted: false }; files.push(cur); }
    else if (!cur) continue;
    else if (l.startsWith('deleted file mode')) cur.deleted = true;
    else if (l.startsWith('+++ ') || l.startsWith('--- ')) continue;
    else if (l.startsWith('+')) cur.added.push(l.slice(1));
    else if (l.startsWith('-')) cur.removed.push(l.slice(1));
  }
  return files;
}
export function checkDiff({ diffText, cfg }) {
  const files = parseDiff(diffText); const v = [];
  const add = (path, rule, reason) => v.push({ path, rule, reason });
  if (!files.length) add('', 'empty', 'the branch changes nothing');
  if (files.length > cfg.limits.max_files_changed) add('', 'size', `${files.length} files changed (limit ${cfg.limits.max_files_changed}): a fix this wide needs a person`);
  const lines = files.reduce((n, f) => n + f.added.length + f.removed.length, 0);
  if (lines > cfg.limits.max_diff_lines) add('', 'size', `${lines} changed lines (limit ${cfg.limits.max_diff_lines}): a fix this large needs a person`);
  for (const f of files) {
    if (matchesAny(f.path, cfg.contract_paths)) add(f.path, 'contract', 'a public API or contract file: a person must change it');
    else if (matchesAny(f.path, cfg.protected_paths)) add(f.path, 'protected', 'the agent may not change this file (pipeline, deploy, agent, monitor or secret files)');
    if (isTestFile(f.path)) {
      if (f.deleted) add(f.path, 'test-weakening', 'a test file was deleted');
      if (f.added.some((x) => WEAKEN.test(x))) add(f.path, 'test-weakening', 'a test was disabled or skipped');
    } else if ([...f.added, ...f.removed].some((x) => ROUTE.test(x))) add(f.path, 'api', 'a route or controller line changed: possible public API change, a person decides');
  }
  return { violations: v, files: files.map((f) => f.path), testFiles: files.filter((f) => isTestFile(f.path) && !f.deleted).map((f) => f.path), lines };
}
export function gitDiff(root, base, head = 'HEAD') {
  const r = spawnSync('git', ['-C', root, 'diff', '--no-color', '--no-ext-diff', '-U0', `${base}...${head}`], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git diff failed: ${r.stderr.trim().slice(0, 200)}`);
  return r.stdout;
}
