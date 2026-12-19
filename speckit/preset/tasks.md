
## SDLC rule: test tasks before build tasks

For every build task, add a test task BEFORE it. A test task names each acceptance criterion ID (`AC-###-#-#`) it covers and says "Playwright test". Every AC ID in the spec must be named in at least one test task. When all tasks are written, run `node .specify/extensions/sdlc/analyze-ac.mjs --phase tasks` and fix the tasks until it passes.
If `ux.md` exists in the feature folder, add a task that saves every screenshot it lists, named as `ux.md` says, and name that task's file in the AC-covering test task. A screenshot `ux.md` asks for but no task produces is a gap.
