// Every probe is `export async function run(check, ctx)` and returns an array of results with ONE shape:
//   { name, value, unit, ok, evidence }      value: a number (or null when the target does not report it), evidence: small facts, redacted
// A probe that cannot do its job (missing secret, driver not installed, bad config) throws ProbeError: the runner reports a
// PROBE FAILURE, which is not the same as the app being down. Probes return counts and timings, never payloads or rows.
export class ProbeError extends Error {}
export const need = (ctx, name) => { const v = ctx.getenv(name); if (!v) throw new ProbeError(`${name} is not set (put it in this environment's secrets)`); return v; };
export const result = (name, value, unit, ok, evidence = {}) => ({ name, value, unit, ok, evidence });
export const bound = (value, max, min) => (max === undefined || value <= max) && (min === undefined || value >= min);
export async function timed(fn) { const t = performance.now(); const v = await fn(); return [v, Math.round(performance.now() - t)]; }
export function driver(ctx, name) {
  const d = ctx.drivers?.[name];
  if (!d) throw new ProbeError(`the "${name}" package is not installed: run "npm ci" in .specify/extensions/monitor (or change the check)`);
  return d;
}
