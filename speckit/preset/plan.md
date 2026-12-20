
## SDLC rule: test layout

In the plan, add a short "Test layout" section: the test framework that fits the stack (for example JUnit for Java, pytest for Python, Playwright for a web UI), where the tests live (under `tests/`, `test/`, `e2e/`, `__tests__/` or `src/test/`, so the AC check finds them), the base URL if the app serves HTTP, and which flows, endpoints or screens each user story needs tests for. Every acceptance criterion ID from the spec must be coverable by a named test.
