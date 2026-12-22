// Runs the probes against the real containers of docker-compose.yml. Skipped unless MONITOR_IT=1 (and the drivers are installed).
// NOT run by the framework's own tests: the machine that built it had no Docker, so this file has never been executed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
const RUN = process.env.MONITOR_IT === '1';
const ctx = (env, drivers) => ({ getenv: (n) => env[n], fetch: globalThis.fetch, now: () => Date.now(), drivers, timeoutMs: 10000 });

test('kafka probe against a real broker', { skip: !RUN && 'set MONITOR_IT=1' }, async () => {
  const { run } = await import('../probes/kafka.mjs'); const kafkajs = await import('kafkajs');
  const r = await run({ name: 'k', topics: [], dlq_topic: undefined }, ctx({ MONITOR_KAFKA_BROKERS: 'localhost:19092' }, { kafkajs }));
  assert.equal(r[0].name, 'k.broker'); assert.equal(r[0].ok, true);
});
test('rabbitmq probe against a real broker', { skip: !RUN && 'set MONITOR_IT=1' }, async () => {
  const { run } = await import('../probes/mq.mjs');
  await fetch('http://localhost:15673/api/queues/%2F/orders', { method: 'PUT', headers: { Authorization: `Basic ${Buffer.from('monitor:monitor-local-only').toString('base64')}`, 'Content-Type': 'application/json' }, body: '{"durable":true}' });
  const r = await run({ name: 'q', queue: 'orders', max_depth: 100 }, ctx({ MONITOR_MQ_URL: 'http://localhost:15673', MONITOR_MQ_USER: 'monitor', MONITOR_MQ_PASSWORD: 'monitor-local-only' }, {}));
  assert.equal(r[0].name, 'q.depth'); assert.equal(r[0].ok, true);
});
test('db probe against a real Postgres', { skip: !RUN && 'set MONITOR_IT=1' }, async () => {
  const { run } = await import('../probes/db.mjs'); const pg = await import('pg');
  const r = await run({ name: 'd', max_latency_ms: 2000, max_pool_use_pct: 90, queries: [{ name: 'one', sql: 'SELECT 1', max: 5 }] }, ctx({ MONITOR_DB_URL: 'postgres://monitor:monitor-local-only@localhost:15432/app' }, { pg: pg.default ?? pg }));
  assert.ok(r.every((x) => x.ok), JSON.stringify(r));
});
