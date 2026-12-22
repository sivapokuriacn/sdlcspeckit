// Reads an OpenAPI document (JSON, or the YAML subset the zero-dependency parser understands) and lists its operations.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '../../monitor/lib/yaml.mjs';

const METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete'];
export function findSpec(root, cfg) {
  const c = ['openapi.json', 'openapi.yaml', 'openapi.yml', 'src/main/resources/openapi.yaml', 'src/main/resources/openapi.yml', 'src/main/resources/openapi.json', 'api/openapi.yaml', 'docs/openapi.yaml', 'docs/openapi.json'];
  for (const f of c) if (existsSync(join(root, f))) return f;
  return null;
}
export function loadSpec(root, rel) {
  const t = readFileSync(join(root, rel), 'utf8');
  return t.trimStart().startsWith('{') ? JSON.parse(t) : parse(t);
}
export function operations(doc) {
  const out = [];
  for (const [path, item] of Object.entries(doc?.paths || {})) {
    if (!item || typeof item !== 'object') continue;
    for (const m of METHODS) {
      const op = item[m]; if (!op || typeof op !== 'object') continue;
      const params = [...(item.parameters || []), ...(op.parameters || [])].filter((p) => p && typeof p === 'object');
      out.push({ method: m.toUpperCase(), path, id: op.operationId || `${m}_${path}`.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, ''), summary: String(op.summary || op.description || '').slice(0, 200), params: params.map((p) => ({ name: String(p.name), in: String(p.in), required: p.in === 'path' || p.required === true, type: String(p.schema?.type || 'string') })) });
    }
  }
  return out;
}
