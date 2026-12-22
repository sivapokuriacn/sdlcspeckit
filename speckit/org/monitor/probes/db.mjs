import { ProbeError, need, result, timed, driver, bound } from './common.mjs';
import { checkReadOnlySql } from '../lib/sql.mjs';
// Postgres through the "pg" package. Read-only: one connection, BEGIN READ ONLY, a statement timeout, ROLLBACK, and only
// queries that pass checkReadOnlySql and return ONE numeric cell. Rows and values of the application's data are never kept.
// Give the monitor a database user that can only SELECT (and read pg_stat_activity): that is the real lock.
export const BUILTIN = {
  pool_use: "SELECT round(100.0 * count(*) / current_setting('max_connections')::int, 1) AS v FROM pg_stat_activity",
  replication_lag: 'SELECT coalesce(extract(epoch FROM now() - pg_last_xact_replay_timestamp()), 0) AS v',
  blocked: "SELECT count(*) AS v FROM pg_stat_activity WHERE wait_event_type = 'Lock'",
};
async function one(client, sql) {
  const bad = checkReadOnlySql(sql); if (bad) throw new ProbeError(bad);
  const r = await client.query(sql);
  if (r.rows.length !== 1 || Object.keys(r.rows[0]).length !== 1) throw new ProbeError('a monitor query must return exactly one row with one column');
  const v = Number(Object.values(r.rows[0])[0]);
  if (!Number.isFinite(v)) throw new ProbeError('a monitor query must return a number');
  return v;
}
export async function run(check, ctx) {
  const { Client } = driver(ctx, 'pg');
  const client = new Client({ connectionString: need(ctx, 'MONITOR_DB_URL'), connectionTimeoutMillis: 8000, statement_timeout: 5000, query_timeout: 8000, application_name: 'sdlc-monitor' });
  const out = [];
  try { const [, ms] = await timed(() => client.connect()); out.push(result(`${check.name}.connect`, ms, 'ms', check.max_latency_ms === undefined || ms <= check.max_latency_ms, { max: check.max_latency_ms })); }
  catch (e) { return [result(`${check.name}.connect`, null, 'ms', false, { error: String(e.code || e.name).slice(0, 60) })]; }
  try {
    await client.query('BEGIN READ ONLY');
    const [, ms] = await timed(() => one(client, 'SELECT 1 AS v')); out.push(result(`${check.name}.query_latency`, ms, 'ms', check.max_latency_ms === undefined || ms <= check.max_latency_ms, { max: check.max_latency_ms }));
    for (const [key, unit, max] of [['pool_use', 'percent', check.max_pool_use_pct], ['replication_lag', 's', check.max_replication_lag_seconds], ['blocked', 'queries', check.max_blocked]]) {
      if (max === undefined) continue;
      const v = await one(client, BUILTIN[key]); out.push(result(`${check.name}.${key}`, v, unit, v <= max, { max }));
    }
    for (const q of check.queries || []) { const [v, ms] = await timed(() => one(client, q.sql)); out.push(result(`${check.name}.${q.name}`, v, 'count', bound(v, q.max, q.min), { max: q.max, min: q.min, ms })); }
  } catch (e) { if (e instanceof ProbeError) throw e; throw new ProbeError(`database check failed: ${String(e.message).slice(0, 120)}`); }
  finally { await client.query('ROLLBACK').catch(() => {}); await client.end().catch(() => {}); }
  return out;
}
