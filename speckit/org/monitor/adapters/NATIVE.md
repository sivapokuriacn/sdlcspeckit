# `source: native` checks (SPECIFIED, NOT IMPLEMENTED)

Some signals the cloud already measures: consumer lag, queue depth, DB connections and replication lag, load balancer 5xx. Running a probe for
them duplicates work and costs credentials. A check may therefore say `source: native` in `monitor.yml`.

Today the runner records such a check as `native` ("measured by the cloud provider, not run here") and does nothing else.

TODO (generation, not built):

- `generate.mjs` will read each `source: native` check and emit an alarm definition from its thresholds, the same thresholds a probe would use:
  - AWS: a CloudWatch alarm (CloudFormation `AWS::CloudWatch::Alarm`, or Terraform) on the matching metric (for example `AWS/Kafka` `SumOffsetLag`,
    `AWS/AmazonMQ` `QueueSize`, `AWS/RDS` `DatabaseConnections`, `ReplicaLag`), with `max_*` as the threshold and an SNS topic action.
  - Azure: an Azure Monitor metric alert rule (Bicep) on the matching metric (for example Service Bus `ActiveMessages`, `DeadletteredMessages`,
    PostgreSQL `active_connections`, `physical_replication_delay_in_seconds`), with `max_*` as the threshold and an action group.
- The alarm's notification must reach the same place a probe trip does: a labelled issue (SNS or action group -> a small forwarder that calls
  the shared reporter, so dedupe, caps and cooldown still apply).
- A mapping table `check kind -> metric` per cloud, and a refusal (not a guess) for a check that has no native metric.
- `memory.mjs` run-time files get their baselines from the provider's metrics API in that case.
