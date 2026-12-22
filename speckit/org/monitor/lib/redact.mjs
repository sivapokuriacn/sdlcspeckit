// Evidence leaves the monitor in issues, logs and artifacts, so it is cleaned first: secrets, personal data and long digit runs are
// replaced, and the text is cut short. Probes should not produce payloads at all; this is the second line of defence.
const RULES = [
  [/\b(github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})/g, '[token]'], [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, '[aws-key]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private-key]'], [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, '[jwt]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{12,}/gi, 'Bearer [token]'], [/\bBasic\s+[A-Za-z0-9+/=]{12,}/gi, 'Basic [credential]'],
  [/\b(password|passwd|pwd|secret|token|api[_-]?key|accountkey|sharedaccesskey)(\s*[:=]\s*)[^\s"'`,;&]+/gi, '$1$2[redacted]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[credentials]@'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]'], [/\b\d{13,19}\b/g, '[number]'],
  [/(\+\d{8,15}\b|\(?\b\d{3}\)?[ -]\d{3}[ -]\d{4}\b)/g, '[phone]'],
];
export function redact(value, max = 300) {
  let s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  for (const [re, to] of RULES) s = s.replace(re, to);
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
export function redactEvidence(ev) {
  if (ev === undefined || ev === null) return {};
  if (typeof ev !== 'object') return { note: redact(ev) };
  const out = {};
  for (const [k, v] of Object.entries(ev)) out[k] = typeof v === 'number' || typeof v === 'boolean' ? v : Array.isArray(v) ? v.slice(0, 20).map((x) => (typeof x === 'object' ? redactEvidence(x) : typeof x === 'number' ? x : redact(x, 120))) : typeof v === 'object' && v ? redactEvidence(v) : redact(v, 200);
  return out;
}
