# Java rules

> STARTER PLACEHOLDER. Replace with your organization's Java rules.

- Java version: use the JDK LTS that the framework's `install.sh` installs and that `java -version` reports on this machine (21 today). Pin that same version in the Gradle toolchain (or Maven `release`) and in CI (`setup-java`). Do not pick a newer or older version on your own; a different version is a decision for a person, recorded in the plan. If a constitution says "latest LTS", record in the plan's Complexity Tracking why this version is used instead.
- Build with the Gradle or Maven wrapper that is committed; never rely on a globally installed build tool.
- Name tests after the acceptance criterion (for example `@DisplayName("AC-001-1-1 returns hello")`) and put them under `src/test/`.
- No secrets, credentials or hard-coded environment values in source or properties files.
- Handle errors explicitly; do not return stack traces to callers.
- Pin dependency versions; no dynamic versions such as `+` or `latest`.
