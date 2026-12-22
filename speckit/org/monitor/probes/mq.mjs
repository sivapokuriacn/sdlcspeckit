import { ProbeError, need, result, bound } from './common.mjs';
// RabbitMQ through its management HTTP API (queue statistics only; messages are never read, published or purged).
// Other brokers (ActiveMQ via Jolokia, IBM MQ REST, SQS) are specified, not implemented.
async function stats(ctx, base, user, pass, vhost, queue) {
  const r = await ctx.fetch(`${base}/api/queues/${encodeURIComponent(vhost)}/${encodeURIComponent(queue)}`, { headers: { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` }, signal: AbortSignal.timeout(ctx.timeoutMs ?? 15000) });
  if (r.status === 401 || r.status === 403) throw new ProbeError(`the management API refused the monitor's credentials (${r.status})`);
  if (r.status === 404) throw new ProbeError(`queue "${queue}" was not found in vhost "${vhost}"`);
  if (!r.ok) return { down: r.status };
  return r.json();
}
export async function run(check, ctx) {
  const base = need(ctx, 'MONITOR_MQ_URL').replace(/\/+$/, ''), user = need(ctx, 'MONITOR_MQ_USER'), pass = need(ctx, 'MONITOR_MQ_PASSWORD');
  const vhost = check.vhost ?? '/'; const out = [];
  let q;
  try { q = await stats(ctx, base, user, pass, vhost, check.queue); }
  catch (e) { if (e instanceof ProbeError) throw e; return [result(`${check.name}.broker`, null, 'ms', false, { error: String(e.cause?.code || e.name).slice(0, 60) })]; }
  if (q.down) return [result(`${check.name}.broker`, q.down, 'code', false, { error: 'management API unhealthy' })];
  out.push(result(`${check.name}.depth`, q.messages ?? 0, 'messages', bound(q.messages ?? 0, check.max_depth), { queue: check.queue, max: check.max_depth }));
  if (check.max_oldest_age_seconds !== undefined) {
    const ts = q.head_message_timestamp;
    if (ts === undefined || ts === null) out.push(result(`${check.name}.oldest_age`, null, 's', true, { note: 'the broker does not report the oldest message age for this queue' }));
    else { const age = Math.max(0, Math.round((ctx.now ? ctx.now() : Date.now()) / 1000 - ts)); out.push(result(`${check.name}.oldest_age`, age, 's', age <= check.max_oldest_age_seconds, { max: check.max_oldest_age_seconds })); }
  }
  if (check.max_redeliveries !== undefined) { const n = q.message_stats?.redeliver ?? 0; out.push(result(`${check.name}.redeliveries`, n, 'messages', n <= check.max_redeliveries, { note: 'counter since the queue was created', max: check.max_redeliveries })); }
  if (check.dlq) {
    const d = await stats(ctx, base, user, pass, vhost, check.dlq);
    out.push(result(`${check.name}.dlq_depth`, d.messages ?? 0, 'messages', bound(d.messages ?? 0, check.max_dlq_depth ?? 0), { queue: check.dlq, max: check.max_dlq_depth ?? 0 }));
  }
  return out;
}
