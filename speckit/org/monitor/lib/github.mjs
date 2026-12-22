// Minimal GitHub REST client for the monitor (issues, comments, workflow runs). Node 20 fetch; `fetch` can be injected for tests.
// The token is used only in the Authorization header and is scrubbed from every error message.
export function createGithub({ token, repo, fetch: f = globalThis.fetch, api = 'https://api.github.com' }) {
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo || '')) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY (owner/name) are required');
  const scrub = (s) => String(s).split(token).join('[token]');
  async function call(method, path, body) {
    const r = await f(`${api}${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json', 'User-Agent': 'sdlc-monitor' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    if (!r.ok) throw new Error(scrub(`GitHub ${method} ${path} -> ${r.status} ${text.slice(0, 200)}`));
    return text ? JSON.parse(text) : null;
  }
  const q = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return {
    async listIssues({ labels, state = 'open', since, pages = 3 }) {
      const out = [];
      for (let page = 1; page <= pages; page++) {
        const r = await call('GET', `/repos/${repo}/issues?${q({ labels, state, since, per_page: 100, page })}`);
        out.push(...r.filter((i) => !i.pull_request)); if (r.length < 100) break;
      }
      return out;
    },
    createIssue: (b) => call('POST', `/repos/${repo}/issues`, b),
    comment: (n, body) => call('POST', `/repos/${repo}/issues/${n}/comments`, { body }),
    close: (n) => call('PATCH', `/repos/${repo}/issues/${n}`, { state: 'closed', state_reason: 'completed' }),
    async ensureLabel(name, color = 'ededed') { try { await call('POST', `/repos/${repo}/labels`, { name, color }); } catch (e) { if (!/422/.test(e.message)) throw e; } },
    listRuns: ({ workflow, branch, status, created, per_page = 10 }) => call('GET', `/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?${q({ branch, status, created, per_page })}`).then((r) => r.workflow_runs || []),
    getIssue: (n) => call('GET', `/repos/${repo}/issues/${n}`),
    listComments: (n) => call('GET', `/repos/${repo}/issues/${n}/comments?per_page=100`),
    addLabels: (n, labels) => call('POST', `/repos/${repo}/issues/${n}/labels`, { labels }),
    createPull: (b) => call('POST', `/repos/${repo}/pulls`, b),
    listPulls: ({ state = 'all', per_page = 100 } = {}) => call('GET', `/repos/${repo}/pulls?${q({ state, per_page })}`),
    pullFiles: (n) => call('GET', `/repos/${repo}/pulls/${n}/files?per_page=100`),
    getPull: (n) => call('GET', `/repos/${repo}/pulls/${n}`),
    commitPulls: (sha) => call('GET', `/repos/${repo}/commits/${sha}/pulls`),
    getEnvironment: (name) => call('GET', `/repos/${repo}/environments/${encodeURIComponent(name)}`),
    dispatch: (event_type, client_payload) => call('POST', `/repos/${repo}/dispatches`, { event_type, client_payload }),
  };
}
