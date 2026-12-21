# Java rules

> STARTER PLACEHOLDER. Replace with your organization's Java rules.

- Use a currently supported JDK LTS and pin it in the build.
- Build with the Gradle or Maven wrapper that is committed; never rely on a globally installed build tool.
- Name tests after the acceptance criterion (for example `@DisplayName("AC-001-1-1 returns hello")`) and put them under `src/test/`.
- No secrets, credentials or hard-coded environment values in source or properties files.
- Handle errors explicitly; do not return stack traces to callers.
- Pin dependency versions; no dynamic versions such as `+` or `latest`.
