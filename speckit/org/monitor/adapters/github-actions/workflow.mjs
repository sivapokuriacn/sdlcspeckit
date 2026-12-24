// Generates .github/workflows/monitor.yml from monitor.yml. The one adapter that is built and tested now.
// Triggers: schedule, workflow_run (after the Deploy workflow, to verify the fix), repository_dispatch and workflow_dispatch.
// One matrix job per environment (the GitHub environment of the same name holds that environment's secrets), a concurrency group per
// environment, optional self-hosted runner labels, a heartbeat job, least-privilege permissions, every action pinned to a commit SHA.
import { SECRETS } from '../../lib/config.mjs';

export const MARKER = '# sdlc-generated';
const PIN = {
  checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  node: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
  upload: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2',
};
const q = (s) => JSON.stringify(s);          // YAML scalars
const sq = (s) => `'${String(s).replace(/'/g, "''")}'`;   // string literals inside ${{ }} and if: expressions must use single quotes
export function neededSecrets(config) {
  const s = new Set();
  for (const c of config.checks) if (c.source !== 'native') for (const n of SECRETS[c.probe](c)) s.add(n);
  if (config.checks.some((c) => c.probe === 'kafka')) s.add('MONITOR_KAFKA_SSL');
  return [...s].sort();
}
export function needsDrivers(config) { return config.checks.some((c) => c.source !== 'native' && ['kafka', 'db'].includes(c.probe)); }

export function workflow(config) {
  const envs = Object.entries(config.environments);
  const hb = config.heartbeat.schedule; const deployName = config.github.deploy_workflow || 'Deploy';
  const secrets = neededSecrets(config);
  const L = [];
  L.push(`${MARKER}: delete this line to take ownership of the file; a rerun of install.sh then leaves it alone.`,
    '# The monitor: runs the checks in .specify/monitor.yml, opens or updates labelled issues, and verifies fixes after a deploy.',
    '# Per-environment secrets live in the GitHub environment of the same name (Settings > Environments). Kill switch: set the repository variable AGENT_ENABLED to false.',
    'name: Monitor',
    "run-name: ${{ github.event.schedule == " + sq(hb) + " && 'heartbeat' || 'monitor' }}", '', 'on:',
    '  schedule:', `    - cron: ${q(config.schedule)}`, `    - cron: ${q(hb)}`,
    '  workflow_run:', `    workflows: [${q(deployName)}]`, '    types: [completed]',
    '  repository_dispatch:', '    types: [monitor-run]',
    '  workflow_dispatch:', '    inputs:', '      environment:', '        description: Environment to check', '        type: choice', `        options: [all, ${envs.map(([n]) => n).join(', ')}]`, '        default: all', '',
    'permissions:', '  contents: read', '', 'jobs:', '  monitor:',
    `    if: github.event.schedule != ${sq(hb)} && (github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success')`,
    '    name: monitor ${{ matrix.env }}', '    runs-on: ${{ fromJSON(matrix.runs_on) }}', '    timeout-minutes: 15',
    '    environment: ${{ matrix.env }}',
    '    concurrency:', '      group: monitor-${{ matrix.env }}', '      cancel-in-progress: false',
    '    permissions:', '      contents: read', '      issues: write', '      actions: read',
    '    strategy:', '      fail-fast: false', '      matrix:', '        include:',
    ...envs.flatMap(([n, v]) => [`          - env: ${n}`, `            runs_on: ${q(JSON.stringify(v?.runner_labels?.length ? v.runner_labels : 'ubuntu-latest'))}`]),
    '    steps:', `      - uses: ${PIN.checkout}`, '        with:', '          persist-credentials: false',
    `      - uses: ${PIN.node}`, '        with:', "          node-version: '20'");
  const sel = "if: github.event_name != 'workflow_dispatch' || inputs.environment == 'all' || inputs.environment == matrix.env";
  if (needsDrivers(config)) L.push('      - name: Install the kafka and database drivers', `        ${sel}`, '        working-directory: .specify/extensions/monitor', '        run: npm ci --omit=dev --ignore-scripts');
  L.push('      - name: Run the checks', `        ${sel}`, '        env:',
    '          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}', '          AGENT_ENABLED: ${{ vars.AGENT_ENABLED }}',
    "          MONITOR_VERIFY_SHA: ${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_sha || '' }}",
    ...secrets.map((s) => `          ${s}: \${{ secrets.${s} }}`),
    '        run: node .specify/extensions/monitor/run.mjs run --env "${{ matrix.env }}" --out monitor-out --strict',
    '      - name: Keep the audit log and observations', `        ${sel.replace('if: ', 'if: always() && (')})`, `        uses: ${PIN.upload}`, '        with:', '          name: monitor-${{ matrix.env }}-${{ github.run_id }}', '          path: monitor-out', '          retention-days: 14', '          if-no-files-found: ignore', '',
    '  heartbeat:', `    if: github.event.schedule == ${sq(hb)}`, '    runs-on: ubuntu-latest', '    timeout-minutes: 5', '    permissions:', '      contents: read', '      issues: write', '      actions: read',
    '    steps:', `      - uses: ${PIN.checkout}`, '        with:', '          persist-credentials: false', `      - uses: ${PIN.node}`, '        with:', "          node-version: '20'",
    '      - name: Check that the monitor itself is running', '        env:', '          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}', '          AGENT_ENABLED: ${{ vars.AGENT_ENABLED }}', '        run: node .specify/extensions/monitor/run.mjs heartbeat', '');
  return L.join('\n');
}
