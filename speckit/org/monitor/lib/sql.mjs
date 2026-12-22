// The db probe runs NAMED queries from monitor.yml with a read-only account. This check is a second lock, not the only one:
// the connection is read-only (BEGIN READ ONLY, statement timeout) and the database user should have SELECT rights only.
// A query must be one SELECT (or WITH ... SELECT) that returns ONE numeric cell: counts and timings, never rows.
const FORBIDDEN = /\b(insert|update|delete|drop|alter|create|grant|revoke|truncate|copy|call|do|execute|exec|merge|replace|vacuum|reindex|cluster|lock|set|reset|listen|notify|into|pg_sleep|pg_terminate_backend|pg_cancel_backend|pg_read_file|pg_ls_dir|lo_import|lo_export|dblink|load_file|outfile|dumpfile)\b/i;
export function checkReadOnlySql(sql) {
  if (typeof sql !== 'string' || !sql.trim()) return 'the query is empty';
  const s = sql.replace(/\s+/g, ' ').trim();
  if (/--|\/\*/.test(s)) return 'comments are not allowed in a monitor query';
  const body = s.replace(/;\s*$/, '');
  if (body.includes(';')) return 'only one statement is allowed';
  if (!/^(select|with)\b/i.test(body)) return 'a monitor query must start with SELECT or WITH';
  const stripped = body.replace(/'(?:[^']|'')*'/g, "''");               // string literals do not count as keywords
  const m = stripped.match(FORBIDDEN);
  if (m) return `the keyword "${m[0].toLowerCase()}" is not allowed in a monitor query`;
  return null;
}
