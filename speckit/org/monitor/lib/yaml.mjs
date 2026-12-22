// A small YAML subset for .specify/monitor.yml. Node 20, no dependencies.
// Supported: comments, maps, lists, inline maps {a: 1} (also a list directly under its key), list items that are maps, nested blocks (2+ spaces),
// inline lists [a, b], {} and [], quoted and plain scalars, numbers, true/false/null. Not supported (reported as errors): tabs,
// anchors, multi-line scalars (| >), nested flow maps, duplicate keys. Flow maps and lists hold scalars only.
export class YamlError extends Error { constructor(msg, line) { super(`monitor.yml line ${line}: ${msg}`); this.line = line; } }

function stripComment(s) {
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\' && q === '"') i++; else if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}
function splitFlow(s, no) {
  const out = []; let cur = '', q = null, depth = 0;
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += c;
  }
  if (q) throw new YamlError('unterminated quote', no);
  if (cur.trim() !== '' || out.length) out.push(cur);
  return out;
}
export function scalar(raw, no) {
  const s = raw.trim();
  if (s === '') return null;
  if (/^[|>]/.test(s)) throw new YamlError('multi-line scalars (| and >) are not supported', no);
  if (/^[&*!]/.test(s)) throw new YamlError('anchors, aliases and tags are not supported', no);
  if (s[0] === '"') { if (!/^"(?:[^"\\]|\\.)*"$/.test(s)) throw new YamlError('bad double-quoted string', no); try { return JSON.parse(s); } catch { throw new YamlError('bad escape in string', no); } }
  if (s[0] === "'") { if (!/^'(?:[^']|'')*'$/.test(s)) throw new YamlError('bad single-quoted string', no); return s.slice(1, -1).replace(/''/g, "'"); }
  if (s[0] === '[') { if (s.at(-1) !== ']') throw new YamlError('unterminated [ list', no); return splitFlow(s.slice(1, -1), no).map((x) => scalar(x, no)); }
  if (s[0] === '{') {
    if (s.at(-1) !== '}') throw new YamlError('unterminated { map', no);
    const o = {};
    for (const part of splitFlow(s.slice(1, -1), no)) {
      const m = part.trim().match(/^("[^"]*"|'[^']*'|[^\s:][^:]*?)\s*:\s*(.*)$/); if (!m) throw new YamlError(`bad inline map entry "${part.trim().slice(0, 30)}"`, no);
      o[m[1].replace(/^["']|["']$/g, '')] = scalar(m[2], no);
    }
    return o;
  }
  if (s === 'true') return true; if (s === 'false') return false; if (s === 'null' || s === '~') return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d*\.\d+$/.test(s)) return Number(s);
  return s;
}
export function parse(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (/^\s*\t/.test(raw)) throw new YamlError('tabs are not allowed, use spaces', i + 1);
    const t = stripComment(raw).replace(/\s+$/, '');
    if (t.trim() === '') return;
    lines.push({ indent: t.match(/^ */)[0].length, text: t.trim(), no: i + 1 });
  });
  let pos = 0;
  const KEY = /^((?:"[^"]*"|'[^']*'|[^\s:#][^:]*?)):(?:\s+(.*))?$/;
  function block(indent) {
    const l = lines[pos];
    if (!l || l.indent < indent) return null;
    return l.text.startsWith('- ') || l.text === '-' ? list(l.indent) : map(l.indent);
  }
  function list(indent) {
    const out = [];
    while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
      const l = lines[pos]; const rest = l.text === '-' ? '' : l.text.slice(2).trim();
      if (rest === '') { pos++; const n = lines[pos]; out.push(n && n.indent > indent ? block(n.indent) : null); }
      else if (KEY.test(rest) && !/^["'[{]/.test(rest)) { lines[pos] = { indent: indent + 2, text: rest, no: l.no }; out.push(map(indent + 2)); }
      else { pos++; out.push(scalar(rest, l.no)); }
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new YamlError('unexpected indentation', lines[pos].no);
    return out;
  }
  function map(indent) {
    const out = {};
    while (pos < lines.length && lines[pos].indent === indent && !(lines[pos].text.startsWith('- '))) {
      const l = lines[pos]; const m = l.text.match(KEY);
      if (!m) throw new YamlError(`expected "key: value", got "${l.text.slice(0, 40)}"`, l.no);
      const key = m[1].replace(/^["']|["']$/g, '');
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(`duplicate key "${key}"`, l.no);
      pos++;
      if (m[2] !== undefined && m[2].trim() !== '') out[key] = scalar(m[2], l.no);
      else {
        const n = lines[pos];
        if (n && n.indent > indent) out[key] = block(n.indent);
        else if (n && n.indent === indent && n.text.startsWith('- ')) out[key] = list(indent);
        else out[key] = null;
      }
    }
    if (pos < lines.length && lines[pos].indent > indent) throw new YamlError('unexpected indentation', lines[pos].no);
    return out;
  }
  if (!lines.length) return {};
  const r = block(lines[0].indent);
  if (pos < lines.length) throw new YamlError('unexpected content', lines[pos].no);
  return r;
}
