# Application agent: design notes

One agent per application. Deterministic code does everything with a consequence; the model only investigates and writes files.

```
trigger (issue labelled monitor / agent-request, failed CI on main, agent-request event, manual)
  -> preflight   kill switch, loop guard, daily caps, attempt count, writes .specify/incidents/<id>/incident.md (redacted, marked as data)
  -> model run   holds only the model key; edits and commits locally on agent/fix-<id>; writes result.json
  -> finish      guard the diff, prove the reproduction (fails without the fix, passes with it), push ONLY agent/ branches,
                 open the pull request, or file an issue in a peer repository, or hand off to a person
  -> (after a deploy) promote   post the production approval request; the environment's required reviewers are the lock
```

## What is enforced in code (agent.mjs, lib/)
- Never pushes to the base branch (the refspec is built from `agent/fix-<id>`). Never merges (`approvals.merge` can only be `human`).
- Contract files, pipelines, `.claude/`, the agent and monitor config, secrets files: the guard stops the change. Route annotations changing: stop. Test skipped or deleted: stop. Too large: stop.
- Reproduction is proven by running the allowed test command on the base commit plus only the new tests.
- Caps (runs, pull requests, issues per day, attempts per incident, budget per run) are counted through the GitHub API, so they survive across runs.
- Kill switch: repository variable `AGENT_ENABLED=false` or `enabled: false`.
- Another app's code is never edited: the peer path only opens an issue (and optionally an `agent-request` event) in the repository named under `peers`.

## Extension point for a later shared coordinator (not built, on purpose)
There is no per-application coordinator. A shared one could be added without changing these agents:
1. It discovers agents through each repository's `.specify/agent/agent-card.json`.
2. It sends work as an `agent-request` repository_dispatch event (`client_payload.summary` is used as the incident text) or by opening an issue labelled `agent-request`.
3. It reads the answer from the issue and its `<!-- agent:attempt ... -->` comments.
4. Anything it decides across applications still ends in a person approving; the per-application guardrails do not move.
