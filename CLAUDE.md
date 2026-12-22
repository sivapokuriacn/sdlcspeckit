# SDLC additions for Spec Kit

This repo only adds to GitHub Spec Kit. It never copies Spec Kit's own commands, skills or templates.

- `speckit/extension/` is a Spec Kit extension (id `sdlc`): UX, threats, review, test, deploy and AC-gate commands, plus 3 scripts.
- `speckit/preset/` appends our test rules (any language; Playwright rules for web UIs) to Spec Kit's own spec template, plan, tasks, implement and bug-fix.
- `speckit/overlays/` insert steps into Spec Kit's own `speckit` and `bugfix` workflows. Overlay anchors must be Spec Kit's step ids. We ship no workflow of our own.
- `speckit/org/` is our organization content, not a Spec Kit concept: constitution and guides seeds, per-stack `rules/`, MCP server definitions in `mcp/` the `deploy/` generator (GitHub Actions pipeline and Dockerfiles for AWS and Azure) the `agent/` application agent generator, and the `monitor/` runner, probes and workflow generator (its `package.json` lists optional drivers for the target app, never this repo). `install.sh` copies or merges them into projects; `specify` never reads this folder.
- Edit these files directly. There is no build step and no generated output.

Rules:
- Node 20, zero dependencies. Ask before adding any. Test tools (Playwright, JUnit, pytest, ...) belong to the target app, never to this repo.
- Hard stops are workflow `shell` steps that exit non-zero. Spec Kit hooks only instruct the agent, so do not rely on them to block.
- Before saying anything is done run `npm test`. The real Spec Kit install test skips when `specify` is missing; say so if it skipped (set `SPECIFY_BIN` or put `~/.local/bin` on PATH).
- Never write into the reference repo `sdlcagentframework` (the older framework kept outside this repo).
- Verify Spec Kit, Claude Code, Copilot and Playwright details against current docs; list what could not be verified in the README "Unverified" section.
- The AC check (`analyze-ac.mjs`) must stay language-neutral: no check may assume JavaScript or Playwright.
- Counts of workflows, commands or checks are never typed into docs.
