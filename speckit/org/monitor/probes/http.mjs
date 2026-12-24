import tls from 'node:tls';
import { ProbeError, need, result, timed } from './common.mjs';

export function tlsDays(host, port = 443) {
  return new Promise((ok, no) => {
    const s = tls.connect({ host, port, servername: host, timeout: 10000 }, () => {
      const c = s.getPeerCertificate(); s.end();
      ok(c && c.valid_to ? Math.floor((new Date(c.valid_to) - Date.now()) / 86400000) : null);
    });
    s.on('error', no); s.on('timeout', () => { s.destroy(); no(new Error('timeout')); });
  });
}
export async function run(check, ctx) {
  let base = need(ctx, 'MONITOR_BASE_URL').replace(/\/+$/, '');
  let url; try { url = new URL(base + check.path); } catch { throw new ProbeError('MONITOR_BASE_URL is not a valid URL'); }
  if (!/^https?:$/.test(url.protocol)) throw new ProbeError('MONITOR_BASE_URL must be http or https');
  const want = check.expect_status ?? 200; const out = [];
  let res, ms, body = '', redirects = 0;
  try {
    // Follow up to max_redirects (default 3) redirects, only to the same origin and only while the answer is not the status the check expects
    // (a check that expects 302 sees the 302). The final status, body and total time are what the check judges.
    const limit = check.max_redirects ?? 3;
    [res, ms] = await timed(async () => {
      const signal = AbortSignal.timeout(ctx.timeoutMs ?? 15000); let cur = url;
      for (;;) {
        const r = await ctx.fetch(cur, { redirect: 'manual', signal }); const loc = r.headers?.get?.('location');
        if (r.status >= 300 && r.status < 400 && loc && r.status !== want && redirects < limit) {
          let next; try { next = new URL(loc, cur); } catch { next = null; }
          if (next && next.origin === url.origin) { await r.arrayBuffer?.().catch(() => {}); cur = next; redirects += 1; continue; }
        }
        body = await r.text(); return r;
      }
    });
  } catch (e) {
    const code = e.cause?.code || e.code || e.name;
    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) throw new ProbeError(`the host name does not resolve (${code}); check MONITOR_BASE_URL or the runner's network`);
    return [result(`${check.name}.status`, 0, 'code', false, { error: String(code) })];
  }
  out.push(result(`${check.name}.status`, res.status, 'code', res.status === want, { expected: want, ...(redirects ? { redirects } : {}) }));
  if (check.max_latency_ms !== undefined) out.push(result(`${check.name}.latency`, ms, 'ms', ms <= check.max_latency_ms, { max: check.max_latency_ms }));
  if (check.expect_body !== undefined) out.push(result(`${check.name}.body`, body.includes(String(check.expect_body)) ? 1 : 0, 'match', body.includes(String(check.expect_body)), { bytes: body.length }));   // the body itself is never kept
  if (check.tls_min_days !== undefined && url.protocol === 'https:') {
    try { const d = await (ctx.tlsDays || tlsDays)(url.hostname, Number(url.port) || 443); out.push(result(`${check.name}.tls_days`, d, 'days', d !== null && d >= check.tls_min_days, { min: check.tls_min_days })); }
    catch (e) { out.push(result(`${check.name}.tls_days`, null, 'days', false, { error: String(e.code || e.message).slice(0, 60) })); }
  }
  return out;
}
