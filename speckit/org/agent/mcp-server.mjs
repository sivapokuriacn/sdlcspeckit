#!/usr/bin/env node
// Zero-dependency MCP server (stdio, newline-delimited JSON-RPC) that exposes the app's own API as tools, from the generated mcp-tools.json.
// Read-only unless the tool list itself contains write methods (only when agent.yml sets mcp.allow_write). The base URL comes from MCP_BASE_URL,
// an optional bearer from MCP_BEARER; neither is stored in a file. Output is redacted and truncated. It never prints to stdout except protocol frames.
import { readFileSync, realpathSync as __rp } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { redact } from '../monitor/lib/redact.mjs';

export function createServer({ tools, baseUrl, bearer, fetchImpl = globalThis.fetch }) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const publicTool = ({ name, description, inputSchema }) => ({ name, description, inputSchema });
  async function callTool(t, args = {}) {
    if (!baseUrl) return { isError: true, content: [{ type: 'text', text: 'MCP_BASE_URL is not set' }] };
    if (!['GET', 'HEAD'].includes(t.method) && !t.write) { /* write tools exist only when generated with allow_write */ }
    let path = t.path; const q = new URLSearchParams();
    for (const p of t.params) { const v = args[p.name]; if (v === undefined) { if (p.in === 'path') return { isError: true, content: [{ type: 'text', text: `missing path parameter ${p.name}` }] }; continue; }
      if (p.in === 'path') path = path.replace(`{${p.name}}`, encodeURIComponent(String(v))); else q.set(p.name, String(v)); }
    const url = new URL(baseUrl.replace(/\/$/, '') + path + (q.size ? `?${q}` : ''));
    if (url.origin !== new URL(baseUrl).origin) return { isError: true, content: [{ type: 'text', text: 'refused: the URL left the configured origin' }] };
    try {
      const r = await fetchImpl(url, { method: t.method, headers: { Accept: 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, signal: AbortSignal.timeout(15000), redirect: 'manual' });
      const body = await r.text();
      return { isError: !r.ok, content: [{ type: 'text', text: `HTTP ${r.status}\n${redact(body, 4000)}` }] };
    } catch (e) { return { isError: true, content: [{ type: 'text', text: redact(`request failed: ${e.message}`, 300) }] }; }
  }
  return async function handle(msg) {
    const { id, method, params } = msg; const isNote = id === undefined;
    const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id, result });
    const err = (code, message) => (isNote ? null : { jsonrpc: '2.0', id, error: { code, message } });
    switch (method) {
      case 'initialize': return ok({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'sdlc-app-api', version: '0.1.0' } });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: tools.map(publicTool) });
      case 'tools/call': { const t = byName.get(params?.name); if (!t) return err(-32602, `unknown tool ${params?.name}`); return ok(await callTool(t, params.arguments)); }
      default: return isNote || String(method).startsWith('notifications/') ? null : err(-32601, `method not found: ${method}`);
    }
  };
}
if (process.argv[1] && __rp(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2] || new URL('./mcp-tools.json', import.meta.url).pathname;
  const handle = createServer({ tools: JSON.parse(readFileSync(file, 'utf8')).tools, baseUrl: process.env.MCP_BASE_URL, bearer: process.env.MCP_BEARER });
  const rl = createInterface({ input: process.stdin });
  const pending = new Set();
  rl.on('line', (line) => { if (!line.trim()) return; let m; try { m = JSON.parse(line); } catch { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })}\n`); return; }
    const p = handle(m).then((r) => { if (r) process.stdout.write(`${JSON.stringify(r)}\n`); }).finally(() => pending.delete(p)); pending.add(p); });
  rl.on('close', () => Promise.allSettled([...pending]).then(() => process.exit(0)));
}
