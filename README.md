# SDLC additions for Spec Kit

[Spec Kit](https://github.com/github/spec-kit) already provides the spec-driven flow (constitution, specify, clarify, plan, tasks, analyze, implement) and bug-fix and assess workflows. This repo adds only what it lacks: UX, threat model, review, test, deploy, and a hard check that every acceptance criterion has an automated test. Tests can be in any language (Java, Kotlin, Python, C#, Go, Ruby, JavaScript and others); Playwright is used for web UIs.

```
speckit/extension/   commands + 3 scripts (installs as extension "sdlc")
speckit/preset/      Test rules appended to Spec Kit's own plan, tasks, implement, bug-fix and spec template
speckit/overlays/    speckit.yml  bugfix.yml: extra steps layered onto Spec Kit's own workflows
tests/               npm test
```

We ship no workflow of our own. Spec Kit's first-party `speckit` (specify, plan, tasks, implement, with gates) and `bugfix` workflows run as they are, and our overlays insert steps into them. `specify workflow overlay` is Spec Kit's own mechanism for this.

## Install into your app

One script does the setup. It needs Node 20+, git and Claude Code, and reports any that are missing; add `--install-prereqs` to have it install them (macOS and Linux only; it prints each command first, and you still sign in to Claude Code yourself):

```
git clone https://github.com/sivapokuriacn/sdlcspeckit.git
cd sdlcspeckit
./install.sh ~/work/todo vite typescript
./install.sh ~/work/todo vite typescript --spec "A todo app: add, finish and delete todos"
./install.sh ~/work/todo --install-prereqs
```

The script installs uv, Spec Kit (pinned to the tested version, `SPECIFY_VERSION` overrides) and PyYAML if they are missing, at user level with no sudo. Then it sets up the folder: `git init`, `specify init`, Spec Kit's `bugfix` workflow and `bug` extension, our extension, preset and both overlays, a `.claude/settings.json` allowlist (only if the app has none), and, for Node or web-UI projects, Playwright with your npm packages and the Chromium browser. A project in another language (Java, Python, ...) gets no npm and no Playwright unless it already has a `package.json`, you list npm packages, or you pass `--playwright` (`--no-playwright` skips it). Node is still needed on the machine, because the framework's checks are Node scripts. With `--spec` it also runs `/speckit-constitution` and `specify workflow run speckit`. That needs the `claude` CLI and a folder you have trusted: run `claude` in the folder once and accept the trust prompt, or the script tells you to. Rerun the same command any time to update a project: the script first pulls the latest framework (`--no-update` skips that, and a failed pull falls back to the version on disk), then removes and re-adds our extension, preset and overlays. There is no separate update script. Your app code, your constitution and an existing `.claude/settings.json` are left alone. The agent cannot install npm packages itself under some organization policies, which is why the script does it.

## Run

```
specify workflow run speckit -i spec="Add due dates to todos"
specify workflow run bugfix  -i report="Login times out" -i slug=login-timeout
specify workflow resume <run-id>     # at a human gate
```

Run `/speckit-constitution` once per project before the first run. The overlay does not include it.

What `speckit` runs once overlaid: specify, clarify, spec gate, plan, UX design, threats, plan gate, tasks, AC check, analyze, implement, AC check, review, UX review, test, deploy gate, deploy. `bugfix` gets review and test added after Spec Kit's own bug test. UX steps write `No screens` and pass when the feature has no UI.

## What is Spec Kit's and what is ours

| Step | Owner |
|---|---|
| constitution, specify, clarify, plan, tasks, analyze, implement, bug assess/fix/test | Spec Kit |
| AC IDs, test task before each build task, test rules (Playwright rules for UI), regression-test-first | our preset (appended to Spec Kit's own commands) |
| ux-design, ux-review, threats, review, test, deploy | our extension |
| stop if an AC has no test, or a review/test verdict is not APPROVE/PASS | our scripts, run as workflow `shell` steps |
| human approval | Spec Kit `gate` steps; the deploy gate is ours |

## Test rules

AC IDs are `AC-<NNN>-<story>-<n>`, and every automated test's name starts with one, in whatever language and framework fits the stack: `test('AC-001-1-1 adds a todo')`, `@DisplayName("AC-001-1-1 returns hello")`, a docstring starting with the ID, or a name like `AC_001_1_1_returnsHello` where hyphens are not allowed. The AC check looks for tests under `tests/`, `test/`, `e2e/`, `__tests__/` and `src/test/` (override with `--tests`), skips `node_modules`, `target`, `build` and similar, and does not count disabled or skipped tests.

A test task comes before each build task. Fake users and a stubbed sign-in. No fixed waits. A flaky test is a failure. At most 3 fix rounds. `UNVERIFIED` if the app cannot run. For a web UI, also: Playwright, screenshots at 390px and 1280px, and `reuseExistingServer: false`.

## Dropped in 0.3.0

The JSON-role compiler, per-tool packages and zips, Copilot packaging, hooks and permission merging, MCP connectors, evals and contracts, CI and issue triggers, stacks and bundles, the lockfile check, our own greenfield, feature and bugfix workflow files (replaced by overlays on Spec Kit's), the brownfield and release workflows, the checklist and converge steps, and the `screens` input (UX steps now decide for themselves). Roles are now plain instructions inside the extension commands, so per-role tool allowlists are no longer enforced.

## Unverified

- Non-Node projects: the any-language AC check is unit-tested on Java, Kotlin, Python, C#, Go and Ruby test snippets, and `install.sh` was tried on an empty folder, but no real Java, Python or other non-Node project has been built with a real model. Skipped-test detection in those languages is pattern-based and can miss unusual styles.
- Real model run: one small todo app (a Node web UI: Vite, TypeScript) went through specify, clarify, plan, UX design, threats, tasks, analyze, implement, code review, UX review and test with a real Claude, with the hard-stop checks passing or failing as designed. The steps were driven one at a time from a script, not by `specify workflow run` end to end, and the deploy gate and deploy step have never run. One app, one model, one machine (macOS).
- Tests (`npm test`) run the composed workflow against Spec Kit's real engine with a stub `claude`, which proves step order, hard stops and gates only.
- `install.sh` has been tried on macOS only. Its self-update was tested against a local stand-in repo, not GitHub. Teammates whose framework folder predates it must run `git pull` once by hand; after that it updates itself. `--install-prereqs` was checked only for the case where everything is present (it installs nothing) and for its missing-Homebrew message; the actual installs of git, Node and Claude Code (Homebrew, apt, dnf, Anthropic's installer) have not been run. On Linux it does not install Node, because distro packages are often too old. Its installs of uv, Spec Kit and PyYAML (used only when they are missing) and its `--spec` run were not exercised: the machine it was built on already had the tools, and the folder had to be trusted first.
- Install of the extension, preset and overlays, and the appended text in Spec Kit's skills, is tested against a real Spec Kit 1.5.1.
- Spec Kit's community `pipeline` workflow (adds analyze and converge) is discovery-only and cannot be installed by id; not used.
- Spec Kit with Copilot.
- Whether extension command frontmatter can restrict tools.
- The shape of `.specify/feature.json` comes from Spec Kit's scripts, not from a live run.
