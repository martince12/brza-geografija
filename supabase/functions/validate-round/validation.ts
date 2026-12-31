export type Item = { id: string; category: string; answer: string };
export type Job = { round_id: string; token: string; letter: string; rule_version: string; items: Item[]; staged_results?: Decision[] | null; staged_model?: string | null };
export type Decision = { id: string; valid: boolean };
export type Rpc = (name: string, args: Record<string, unknown>) => Promise<unknown>;
type FailureCode = 'RATE_LIMIT' | 'QUOTA_WAIT' | 'QUOTA' | 'TIMEOUT' | 'MODEL_UNAVAILABLE' | 'CONFIGURATION' | 'MALFORMED_RESPONSE' | 'API_ERROR' | 'WORKER_ERROR';
export class WorkerFailure extends Error {
  code: FailureCode;
  retrySeconds: number;
  constructor(code: FailureCode, retrySeconds = 60) { super(code); this.code = code; this.retrySeconds = retrySeconds; }
}

export function parseDecisions(value: unknown, items: Item[]): Decision[] {
  if (!Array.isArray(value) || value.length !== items.length) throw new WorkerFailure('MALFORMED_RESPONSE');
  const expected = new Set(items.map(item => item.id));
  for (const result of value) {
    if (!result || typeof result !== 'object' || Object.keys(result).sort().join(',') !== 'id,valid'
      || typeof result.id !== 'string' || typeof result.valid !== 'boolean' || !expected.delete(result.id)) {
      throw new WorkerFailure('MALFORMED_RESPONSE');
    }
  }
  if (expected.size) throw new WorkerFailure('MALFORMED_RESPONSE');
  return value as Decision[];
}

