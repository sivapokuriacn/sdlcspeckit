import { ProbeError, need, result, timed, driver, bound } from './common.mjs';
// Describe-only: metadata and offsets, never message values. Needs the "kafkajs" package (see package.json in this folder).
export async function run(check, ctx) {
  const { Kafka } = driver(ctx, 'kafkajs');
  const brokers = need(ctx, 'MONITOR_KAFKA_BROKERS').split(',').map((s) => s.trim()).filter(Boolean);
  const kafka = new Kafka({ clientId: 'sdlc-monitor', brokers, connectionTimeout: 8000, requestTimeout: 10000, retry: { retries: 1 }, ssl: ctx.getenv('MONITOR_KAFKA_SSL') === 'true' });
  const admin = kafka.admin(); const out = [];
  try {
    try { const [, ms] = await timed(() => admin.connect()); out.push(result(`${check.name}.broker`, ms, 'ms', true, { brokers: brokers.length })); }
    catch (e) { return [result(`${check.name}.broker`, null, 'ms', false, { error: String(e.code || e.name).slice(0, 60), brokers: brokers.length })]; }
    if (check.group && check.topics?.length) {
      const committed = await admin.fetchOffsets({ groupId: check.group, topics: check.topics });
      let lag = 0; const per = [];
      for (const t of committed) {
        const ends = await admin.fetchTopicOffsets(t.topic); const end = new Map(ends.map((p) => [String(p.partition), p]));
        let tl = 0;
        for (const p of t.partitions) { const e = end.get(String(p.partition)); if (!e) continue; const off = Number(p.offset); tl += Math.max(0, Number(e.high) - (off < 0 ? Number(e.low) : off)); }
        lag += tl; per.push({ topic: t.topic, lag: tl });
      }
      out.push(result(`${check.name}.consumer_lag`, lag, 'messages', bound(lag, check.max_lag), { group: check.group, max: check.max_lag, topics: per }));
    }
    if (check.dlq_topic) {
      const ends = await admin.fetchTopicOffsets(check.dlq_topic);
      const n = ends.reduce((a, p) => a + Math.max(0, Number(p.high) - Number(p.low)), 0);
      out.push(result(`${check.name}.dlq_messages`, n, 'messages', bound(n, check.max_dlq_messages ?? 0), { topic: check.dlq_topic, max: check.max_dlq_messages ?? 0 }));
    }
  } catch (e) { if (e instanceof ProbeError) throw e; throw new ProbeError(`kafka describe failed: ${String(e.message).slice(0, 120)}`); }
  finally { await admin.disconnect().catch(() => {}); }
  return out;
}
