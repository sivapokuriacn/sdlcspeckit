import { ProbeError, result } from './common.mjs';
export async function run(check, ctx) {
  if (!ctx.github) throw new ProbeError('the ci probe needs GITHUB_TOKEN (permission actions: read) and GITHUB_REPOSITORY');
  const n = check.window_runs ?? 5, max = check.max_failures ?? 0;
  const runs = await ctx.github.listRuns({ workflow: check.workflow, branch: check.branch ?? 'main', status: 'completed', per_page: n });
  const recent = runs.slice(0, n);
  const failed = recent.filter((r) => ['failure', 'timed_out'].includes(r.conclusion));
  return [result(`${check.name}.failed_runs`, failed.length, 'runs', failed.length <= max, { window: recent.length, max, runs: failed.slice(0, 5).map((r) => ({ id: r.id, number: r.run_number, conclusion: r.conclusion, url: r.html_url })) })];
}
