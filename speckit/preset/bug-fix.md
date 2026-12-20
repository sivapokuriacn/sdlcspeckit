
## SDLC rule: regression test

Before changing code, write an automated regression test, in the project's test framework (Playwright if it is a UI bug), that fails because of the bug. Its title starts with the AC ID it protects, or with `BUG-<slug>` if no AC covers it. Then fix the bug, and show the test failing before and passing after. Do not skip or weaken any other test.
