
## SDLC rule: automated tests

- Use the test framework the plan names, in any language (for example JUnit for Java, pytest for Python, Playwright for a web UI). Put tests under `tests/`, `test/`, `e2e/`, `__tests__/` or `src/test/`, so the AC check finds them.
- Each automated test's name starts with the AC ID it covers: `test('AC-001-1-1 adds a todo')`, `@DisplayName("AC-001-1-1 returns hello")`, or a docstring starting with the ID. Where a test name cannot hold hyphens, use `AC_001_1_1` in the name, for example `AC_001_1_1_returnsHello`.
- No fixed waits or sleeps. Wait for a visible state, a response or a condition.
- Use fake users, test data and a stubbed sign-in. Never use real credentials or real customer data.
- A flaky test is a failure. Fix the cause; do not retry until it passes or skip it.
- If a test fails, fix and re-run at most 3 rounds, then stop and report the real output.
- If the app cannot be started or the suite cannot run, say `UNVERIFIED` and why. Never claim a pass you did not see.
- Write what you built and where to `specs/<feature>/build.md`.
- Before you finish run `node .specify/extensions/sdlc/analyze-ac.mjs --phase tests`.
- Claude Code refuses to write under `.github/workflows/` in an unattended run, and that protection must not be worked around. Write any CI workflow to `specs/<feature>/ci/<name>.yml` instead, say in `build.md` that a person has to review it and copy it to `.github/workflows/`, and mark the CI task as waiting for that copy, not done.

If the feature has a web UI, also:
- Test it in a browser with Playwright. Start the app on a dedicated port with `reuseExistingServer: false`; reusing a server can run the suite against a different app.
- For any screen, save Playwright screenshots at 390px and 1280px wide under `specs/<feature>/screenshots/`.

## SDLC rule: organization rules

- Before writing code, read `.specify/memory/constitution.md` and every file in `.specify/rules/` (if that folder exists). Follow them.
- If a rule conflicts with the spec or the plan, stop and report the conflict in `specs/<feature>/build.md`. Do not pick one silently.
