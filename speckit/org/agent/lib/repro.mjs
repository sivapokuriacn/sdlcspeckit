// Proves "reproduce with a FAILING TEST first" mechanically instead of trusting the model: at the base commit plus ONLY the new tests the
// reproduction command must fail; on the fix it must pass. The command is one of the project's allowed test commands, run without a shell.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isSafeCommand } from './config.mjs';
import { redact } from '../../monitor/lib/redact.mjs';

const git = (root, args, o = {}) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, ...o });
const runCmd = (command, cwd, timeoutMs) => { const [cmd, ...args] = command.split(/\s+/); return spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, env: cleanEnv() }); };
// model-written tests run here: they get no tokens, keys or passwords from the environment
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^NODE_TEST_CONTEXT$|TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|CREDENTIAL/i.test(k)));
const tail = (r) => redact(`${r.stdout || ''}\n${r.stderr || ''}`.trim().split('\n').slice(-12).join(' | '), 600);

export function verifyRepro({ root, base, command, testFiles, cfg, timeoutMs = 600000 }) {
  if (!isSafeCommand(command, cfg)) return { ok: false, reason: `the reproduction command "${String(command).slice(0, 60)}" is not one of the allowed test commands (${cfg.test_commands.join(', ')})` };
  if (!testFiles.length) return { ok: false, reason: 'the fix adds or changes no test file, so there is no reproduction' };
  const head = git(root, ['rev-parse', 'HEAD']).stdout.trim();
  const wt = mkdtempSync(join(tmpdir(), 'agent-repro-'));
  try {
    const add = git(root, ['worktree', 'add', '--detach', wt, base]);
    if (add.status !== 0) return { ok: false, reason: `could not check out the base commit: ${add.stderr.trim().slice(0, 150)}` };
    for (const f of testFiles) {
      const show = git(root, ['show', `${head}:${f}`], { encoding: 'buffer' });
      if (show.status !== 0) return { ok: false, reason: `cannot read ${f} from the fix` };
      mkdirSync(dirname(join(wt, f)), { recursive: true }); writeFileSync(join(wt, f), show.stdout);
    }
    const before = runCmd(command, wt, timeoutMs);
    if (before.error) return { ok: false, reason: `the reproduction command could not run: ${before.error.message}` };
    const after = runCmd(command, root, timeoutMs);
    const failedBefore = before.status !== 0, passedAfter = after.status === 0;
    return { ok: failedBefore && passedAfter, failedBefore, passedAfter, beforeExit: before.status, afterExit: after.status, beforeTail: tail(before), afterTail: tail(after),
      reason: !failedBefore ? 'the new tests PASS without the fix, so they do not reproduce the bug' : !passedAfter ? 'the tests still fail with the fix' : undefined };
  } finally { git(root, ['worktree', 'remove', '--force', wt]); rmSync(wt, { recursive: true, force: true }); }
}
