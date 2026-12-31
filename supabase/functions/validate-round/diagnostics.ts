// Deliberately allow only operational fields. Never serialize exceptions, bodies,
// headers, URLs, prompts, answers, identities or model reasoning.
export type Log = (event: Record<string, string | number | boolean>) => void;
export const quietLog: Log = () => {};
const numeric = new Set(['duration_ms','http_status','input_bytes','reserved_tokens','output_limit','input_tokens','output_tokens','thinking_tokens','total_tokens','item_count','retry_seconds']);
const labels = new Set(['event','stage','rpc','code','provider_code','rpc_code','transport','finish_reason','outcome']);
export function emit(log: Log, fields: Record<string, unknown>) {
  const safe: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (numeric.has(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0) safe[key] = Math.round(value);
    if (labels.has(key) && typeof value === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(value)) safe[key] = value;
    if (key === 'round_id' && typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value)) safe[key] = value;
  }
  try { log(safe); } catch { /* Observability must not change scoring. */ }
}
export function providerCode(value: unknown): string {
  return typeof value === 'string' && ['INVALID_ARGUMENT','UNAUTHENTICATED','PERMISSION_DENIED','NOT_FOUND','RESOURCE_EXHAUSTED','INTERNAL','UNAVAILABLE','DEADLINE_EXCEEDED','FAILED_PRECONDITION','UNKNOWN'].includes(value) ? value : 'UNKNOWN';
}
export function rpcCode(value: unknown): string {
  return typeof value === 'string' && /^(?:[0-9]{2}[A-Z0-9]{3}|P[0-9]{4}|PGRST[0-9]{3})$/.test(value) ? value : 'UNKNOWN';
}
