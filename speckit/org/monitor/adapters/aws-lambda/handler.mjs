// SKELETON ONLY. See SPEC.md in this folder. Not implemented, not tested, not used by anything.
export async function handler(/* event: { env: string } */) {
  // TODO(aws-lambda adapter): load secrets from Secrets Manager into a copy of process.env, call main() from ../../run.mjs,
  // upload monitor-out/audit.jsonl and observations.json to the observation bucket, return { exitCode }.
  throw new Error('The aws-lambda monitor adapter is specified but not implemented. See adapters/aws-lambda/SPEC.md.');
}
