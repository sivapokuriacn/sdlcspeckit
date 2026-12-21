#!/usr/bin/env node
// Read-only HTTP GET of a LOCAL URL, for the smoke step. Node 20, no dependencies. Only localhost / 127.0.0.1 / [::1].
//   node http-check.mjs <url> [--wait <seconds>] [--method GET|POST]
// Prints `<status> <content-type> <first 300 characters of the body>` and exits 0 when any HTTP response arrived.
// With --wait it retries once a second until a response arrives or the time is up (exit 1), so no shell loop is needed.
// Claude Code may refuse curl and wget in an unattended run whatever the allow list says; `node` is already allowed.
const a = process.argv.slice(2);
const opt = (n, d) => (a.includes(n) ? a[a.indexOf(n) + 1] : d);
const url = a.find((x) => /^https?:\/\//i.test(x));
const wait = Number(opt('--wait', 0));
const method = (opt('--method', 'GET') || 'GET').toUpperCase();
if (!url) { console.error('usage: node http-check.mjs <http://localhost:PORT/path> [--wait <seconds>] [--method GET|POST]'); process.exit(2); }
const host = new URL(url).hostname;
if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(host)) { console.error(`refusing ${host}: this check only talks to the local machine`); process.exit(2); }
if (!['GET', 'POST'].includes(method)) { console.error('method must be GET or POST'); process.exit(2); }

async function once() {
  const r = await fetch(url, { method, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  const body = (await r.text()).replace(/\s+/g, ' ').slice(0, 300);
  console.log(`${r.status} ${r.headers.get('content-type') ?? '-'} ${body}`);
}
const end = Date.now() + wait * 1000;
for (;;) {
  try { await once(); process.exit(0); }
  catch (e) {
    if (Date.now() >= end) { console.log(`NO RESPONSE ${e.cause?.code ?? e.message}`); process.exit(1); }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
