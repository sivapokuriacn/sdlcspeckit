# Engineering Constitution

> PLACEHOLDER. Replace this file with your organization's engineering rules. `install.sh` copies it to
> `.specify/memory/constitution.md` in each project, but only while that file is still Spec Kit's empty template.
> Edit it here, in the framework repo, so every project gets the same text.

## Principles

1. **Tests prove every acceptance criterion.** No feature is done until each criterion has an automated test that passes.
2. **Security by default.** No secrets in code or logs. Validate all input. Least privilege everywhere.
3. **Simple first.** Prefer the smallest change that meets the spec. No speculative features.
4. **Everything is reviewable.** Small commits, a written spec, plan and review for each feature.
5. **Rules by language.** Follow the language rules in `.specify/rules/` for this project's stack.

## Governance

Where a rule here conflicts with a spec, stop and report the conflict. Do not silently pick one.
