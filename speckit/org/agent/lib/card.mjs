// Agent card (A2A-style, discovery only) and the MCP tool list, both generated from the app's OpenAPI document. Nothing here is a server.
import { operations } from './openapi.mjs';

export const CARD_PROTOCOL = '0.3.0'; // A2A moved to supported_interfaces in v1.0; this card follows the older top-level url shape. Listed as unverified in the README.
export function buildCard({ cfg, ops, version }) {
  return { protocolVersion: CARD_PROTOCOL, name: `${cfg.app} application agent`, description: cfg.card.description || `Looks after ${cfg.app}: triages incidents, reproduces them with a failing test and proposes fixes as pull requests. It never merges or deploys.`,
    url: cfg.card.url || '', version: cfg.card.version || '0.1.0', defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'], capabilities: { streaming: false, pushNotifications: false },
    skills: [{ id: 'triage', name: 'Triage an incident', description: 'Checks the app side of an integration problem and says whether it is ours, a peer\'s, or unknown.', tags: ['incident'] },
      { id: 'fix', name: 'Fix a defect with a failing test first', description: 'Opens a pull request on an agent/ branch; a person merges.', tags: ['bugfix'] },
      { id: 'api-read', name: 'Read-only access to the app API', description: `${ops.filter((o) => o.method === 'GET').length} read operations are exposed through MCP.`, tags: ['mcp'] }] };
}
export function buildTools(ops, cfg) {
  const writable = cfg.mcp.allow_write;
  return ops.filter((o) => ['GET', 'HEAD'].includes(o.method) || writable).map((o) => ({
    name: o.id.slice(0, 64), description: `${o.method} ${o.path}${o.summary ? ` - ${o.summary}` : ''}`.slice(0, 300), method: o.method, path: o.path,
    inputSchema: { type: 'object', properties: Object.fromEntries(o.params.filter((p) => ['path', 'query'].includes(p.in)).map((p) => [p.name, { type: ['integer', 'number', 'boolean'].includes(p.type) ? p.type : 'string' }])), required: o.params.filter((p) => ['path', 'query'].includes(p.in) && p.required).map((p) => p.name), additionalProperties: false },
    params: o.params.filter((p) => ['path', 'query'].includes(p.in)).map((p) => ({ name: p.name, in: p.in })) }));
}
export { operations };
