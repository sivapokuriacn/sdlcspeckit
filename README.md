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

Everything is in one script. Clone this repo and run it with your project folder:

```
git clone https://github.com/sivapokuriacn/sdlcspeckit.git
cd sdlcspeckit
./install.sh ~/work/my-app --install-prereqs
./install.sh ~/work/my-app --install-prereqs --spec "A todo app: add, finish and delete todos"   # also builds it
```

The script asks which technology stack the project uses, as a menu (Java, Node / web UI, Python, .NET, Go, or other), unless it can tell without asking: from `--stack java,node,python,dotnet,go`, from the project's own files (`build.gradle`, `pom.xml`, `package.json`, `pyproject.toml`, `*.csproj`, `go.mod`), or from your earlier answer (saved in `.specify/sdlc-stack`; pass `--stack` to change it). Only that stack's tools are checked, and installed if they are missing and you passed `--install-prereqs`. Tools a machine already has are left alone.

What the script does, in order:
1. Checks git, Node 20+ and Python 3, and installs uv, Spec Kit (pinned to the tested version, `SPECIFY_VERSION` overrides) and PyYAML if missing. With `--install-prereqs` it also installs missing git, Node and Claude Code (Homebrew on macOS, apt or dnf on Linux; each command is printed first and sudo may ask for your password).
2. Creates the folder, runs `git init` and `specify init` (no prompts), settles the stack, and checks that stack's tools:
   - **Java:** a JDK (17+) and Gradle or Maven. Installed with Homebrew, apt or dnf, or, without any of those, a user-level Temurin 21 from adoptium.net and the current Gradle from gradle.org, linked into `~/.local/bin` (no sudo).
   - **Node:** npm, Playwright and the Chromium browser, plus any npm packages you list (`--no-playwright` skips Playwright).
   - **Python:** python3 with venv and pip.
   - **.NET and Go:** checked only; the script tells you where to get them.
   
   A failure here only warns and is listed again at the end; the rest of the setup carries on.
3. Adds Spec Kit's `bugfix` workflow and `bug` extension.
4. Installs our extension, preset and both overlays. Every run removes and re-adds them, so a rerun updates the project.
5. Merges a permission setup into `.claude/settings.json` so unattended workflow runs can edit files in the project and run an explicit list of build and test commands. Your own settings are kept.
6. Installs the Node tooling when the stack includes Node. Leftover `package.json`, `package-lock.json` and `node_modules` that older versions of the script created in a non-Node project are removed, but only when they match exactly what the script generated.
7. Makes `specify` and `claude` work in new terminals (it adds `~/.local/bin` to your shell profile if needed), then, in an interactive terminal, opens Claude Code once so you can sign in and trust the folder.
8. With `--spec`, runs `/speckit-constitution` and then `specify workflow run speckit`.

Rerun the same command any time to update a project: the script first pulls the latest framework (`--no-update` skips that, and a failed pull falls back to the version on disk). There is no separate update script. Your app code, constitution and specs are left alone.

What stays manual: signing in to Claude Code and accepting its trust prompt (the script opens Claude Code for you, but it cannot answer for you, and project settings apply only to a trusted folder), and opening a new terminal if the script changed your PATH. Node is needed on every machine, even for Java projects, because the framework's checks are Node scripts. In a non-interactive shell (CI, a pipe) the menu is skipped: give `--stack`, or only the framework is set up.

## Run

```
specify workflow run speckit -i spec="Add due dates to todos"
specify workflow run bugfix  -i report="Login times out" -i slug=login-timeout
specify workflow resume <run-id>     # at a human gate
```

Run `/speckit-constitution` once per project before the first run. The overlay does not include it.

What `speckit` runs once overlaid: specify, clarify, spec gate, plan, UX design, threats, plan gate, tasks, AC check, analyze, implement, AC check, review, UX review, test, deploy gate, deploy. `bugfix` gets review and test added after Spec Kit's own bug test. UX steps write `No screens` and pass when the feature has no UI.

### Unattended runs, gates and what to expect

- **Approving gates without a terminal.** Spec Kit's own gates take their verdict as an input: `specify workflow resume <run-id> -i speckit_review_spec_verdict=approve` (and `speckit_review_plan_verdict`). Our deploy gate can only be approved in a real terminal (`specify workflow resume <run-id>`), because an overlay cannot declare an input. That suits a deploy approval.
- **Clarify questions.** An unattended run cannot answer questions, so the clarify step picks the recommended option for each ambiguity, records it under Clarifications in the spec, and lists the choices for you to overrule at the spec gate.
- **CI workflows.** Claude Code does not let an unattended run write under `.github/workflows/`. The agent stages CI files under `specs/<feature>/ci/` and says so in `build.md`; a person reviews them and copies them into `.github/workflows/`.
- **Java, Python and other stacks.** The machine needs that stack's toolchain (for example a JDK and Gradle). The framework does not install it. Without it the build and tests cannot run, the review stops the workflow at REQUEST CHANGES, and that is correct. Test commands the headless agent may use are in `.claude/settings.json` (`java`, `gradle`, `./gradlew`, `mvn`, `python3`, `pytest`, `dotnet`, `go` and Node tools); add more there if your stack needs them.
- **Leftovers from older versions.** Earlier versions of `install.sh` created a `package.json`, `package-lock.json` and `node_modules` in every project. If your project is Java or another non-Node stack, delete them; nothing needs them.
- **Permissions apply to a trusted folder.** After a Claude Code update, if a run suddenly says it "requested permissions to write", rerun `install.sh`: it merges the current permission setup into `.claude/settings.json` without losing your own settings.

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
- A teammate's Spring Boot and Gradle run (specify, plan, UX, threats, tasks, analyze and a partial implement) found the any-language AC check working on real Java tests (6 of 6 criteria). The run stopped at review because that machine had no JDK or Gradle, and the CI workflow could not be written (see above). The Spring Boot code was never compiled or run.
- Real model run: one small todo app (a Node web UI: Vite, TypeScript) went through specify, clarify, plan, UX design, threats, tasks, analyze, implement, code review, UX review and test with a real Claude, with the hard-stop checks passing or failing as designed. The steps were driven one at a time from a script, not by `specify workflow run` end to end, and the deploy gate and deploy step have never run. One app, one model, one machine (macOS).
- Tests (`npm test`) run the composed workflow against Spec Kit's real engine with a stub `claude`, which proves step order, hard stops and gates only.
- `install.sh` has been tried on macOS only. The user-level JDK and Gradle downloads were run for real on macOS (arm64), but they are not checksum-verified beyond HTTPS. Its JDK and Gradle installs through Homebrew, apt and dnf, the Claude Code and Node installs, and the uv and Spec Kit installs were never run, because the machine it was built on already had those tools or no Homebrew. The stack menu (driven through a pseudo-terminal), stack detection, the saved answer, the PATH fix, stray-file cleanup, permission merge, `specify init` without prompts and the sign-in and trust step (with a stand-in `claude`) were run, using a fake home directory so the real shell profile was not touched. Its self-update was tested against a local stand-in repo, not GitHub. Teammates whose framework folder predates it must run `git pull` once by hand; after that it updates itself. `--install-prereqs` was checked only for the case where everything is present (it installs nothing) and for its missing-Homebrew message; the actual installs of git, Node and Claude Code (Homebrew, apt, dnf, Anthropic's installer) have not been run. On Linux it does not install Node, because distro packages are often too old. Its installs of uv, Spec Kit and PyYAML (used only when they are missing) and its `--spec` run were not exercised: the machine it was built on already had the tools, and the folder had to be trusted first.
- Install of the extension, preset and overlays, and the appended text in Spec Kit's skills, is tested against a real Spec Kit 1.5.1.
- Spec Kit's community `pipeline` workflow (adds analyze and converge) is discovery-only and cannot be installed by id; not used.
- Spec Kit with Copilot.
- Whether extension command frontmatter can restrict tools.
- The shape of `.specify/feature.json` comes from Spec Kit's scripts, not from a live run.
