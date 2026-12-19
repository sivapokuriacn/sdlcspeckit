
## SDLC rule: Playwright tests

- Each Playwright test's title starts with the AC ID it covers, for example `AC-001-1-1 adds a todo`.
- No fixed waits. Wait for a visible state or a response.
- Use fake users and a stubbed sign-in. Never use real credentials or real customer data.
- A flaky test is a failure. Fix the cause; do not retry until it passes or skip it.
- Start the app on a dedicated port with `reuseExistingServer: false`; reusing a server can run the suite against a different app.
- For any screen, save Playwright screenshots at 390px and 1280px wide under `specs/<feature>/screenshots/`.
- If a test fails, fix and re-run at most 3 rounds, then stop and report the real output.
- If the app cannot be started or the suite cannot run, say `UNVERIFIED` and why. Never claim a pass you did not see.
- Write what you built and where to `specs/<feature>/build.md`.
- Before you finish run `node .specify/extensions/sdlc/analyze-ac.mjs --phase tests`.
