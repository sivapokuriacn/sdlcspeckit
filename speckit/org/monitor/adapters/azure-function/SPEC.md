# Azure Function adapter (SPECIFIED, NOT IMPLEMENTED)

Runs the same `run.mjs` checks inside Azure, next to the app, for environments a GitHub-hosted runner cannot reach.

TODO (nothing here is built or tested):

| Part | Specification |
|---|---|
| Trigger | Timer trigger, one function per environment (or one function with the environment in app settings), NCRONTAB derived from `monitor.yml` `schedule`. |
| Handler | `index.mjs` registers the timer with `@azure/functions` v4 and calls `main(["run", "--env", <name>, "--out", "/tmp/monitor-out"], env)` from `run.mjs`, then copies the audit log and observations to the storage account (below). |
| Network | Premium or Flex Consumption plan with VNet integration into the app's VNet, and an NSG that only allows egress to the targets it checks. |
| Identity | A system-assigned managed identity. Allowed: Key Vault `get` on the monitor's own secrets (Key Vault Secrets User), `Storage Blob Data Contributor` on the observation container. Nothing else. Kafka/MQ/DB access is read-only at the target. |
| Secrets | Key Vault references in app settings, named like the probes' variables (`MONITOR_BASE_URL`, `MONITOR_DB_URL`, ...). Never written to a file or log. |
| Reporting | `GITHUB_TOKEN` is a fine-grained token (issues: write, actions: read, one repository) from Key Vault. Same dedupe, caps, cooldown and audit log because the code is shared. |
| Kill switch | The app setting `AGENT_ENABLED`; `false` is passed to `main`. |
| Heartbeat | A second timer calls `main(["heartbeat"])`; an Azure Monitor alert on the function's execution count (no executions = alert) is the monitor-of-the-monitor that does not depend on GitHub. |
| Run-time memory store | Observations go to `https://<account>.blob.core.windows.net/<container>/<app>/<env>/observations/<date>/<run>.json`, expiring by a lifecycle management rule after the rolling window. |
| Package | The framework generates a zip deploy script and a Bicep snippet. Not before this adapter is built. |
