# AWS Lambda adapter (SPECIFIED, NOT IMPLEMENTED)

Runs the same `run.mjs` checks inside AWS, next to the app, for environments a GitHub-hosted runner cannot reach (private subnets, VPC-only brokers and databases).

TODO (nothing here is built or tested):

| Part | Specification |
|---|---|
| Trigger | EventBridge Scheduler, one schedule per environment, rate from `monitor.yml` `schedule`. The schedule's input is `{"env": "<name>"}`. |
| Handler | `handler.mjs` exports `handler(event)`. It calls `main(["run", "--env", event.env, "--out", "/tmp/monitor-out"], env)` from `run.mjs`, returns `{ exitCode }`, and copies `/tmp/monitor-out/audit.jsonl` and `observations.json` to the S3 observation bucket (below). |
| Network | The function is attached to the app's VPC and subnets, with a security group that only allows egress to the targets it checks. |
| Identity | One IAM role per environment. Allowed: `secretsmanager:GetSecretValue` on the monitor's own secrets, `s3:PutObject` on the observation prefix, CloudWatch Logs. Nothing else. Kafka/MQ/DB access is read-only at the target (describe-only, a SELECT-only database user). |
| Secrets | AWS Secrets Manager. Secret names match the environment variable names the probes read (`MONITOR_BASE_URL`, `MONITOR_DB_URL`, ...). The handler loads them into `env` before calling `main`; they are never written to a file or log. |
| Reporting | `GITHUB_TOKEN` is a fine-grained token (issues: write, actions: read, one repository) from Secrets Manager. The same dedupe, caps, cooldown and audit log apply because the code is shared. |
| Kill switch | The SSM parameter `/<app>/<env>/AGENT_ENABLED`; `false` is passed to `main` as `AGENT_ENABLED=false`. |
| Heartbeat | A second schedule invokes `main(["heartbeat"])`; a CloudWatch alarm on the function's `Invocations` metric (missing data = breaching) is the monitor-of-the-monitor that does not depend on GitHub. |
| Run-time memory store | Observations go to `s3://<bucket>/<app>/<env>/observations/<date>/<run>.json`, expiring by lifecycle rule after the rolling window. |
| Package | The framework generates a zip build script and a Terraform or CloudFormation snippet. Not before this adapter is built. |
