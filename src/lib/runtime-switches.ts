/** Nonsecret runtime predicates shared by their callers and liveness reporting. */
export function localWorkerEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.ENABLE_LOCAL_WORKER === "1";
}
export function webhookCutoverRawOnly(): boolean {
  return process.env.KEEL_WEBHOOK_CUTOVER_RAW_ONLY === "1";
}
