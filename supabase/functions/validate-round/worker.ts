import { WorkerFailure, parseDecisions, type Job, type Decision, type Rpc, type Item } from './validation.ts';
import { emit, quietLog, type Log } from './diagnostics.ts';
export { WorkerFailure, parseDecisions } from './validation.ts';
export type { Item, Job, Decision, Rpc } from './validation.ts';
export { GeminiValidator, MAX_INPUT_BYTES, MAX_OUTPUT_TOKENS } from './gemini.ts';

export type ValidationProvider = {
  model: string;
  prepare?: (letter: string, items: Item[]) => { inputBytes: number; outputTokens: number; reservedTokens: number };
  validate: (letter: string, items: Item[], roundId?: string) => Promise<Decision[]>;
};
export async function processOneJob(rpc: Rpc, validator: ValidationProvider, log: Log = quietLog): Promise<string> {
  const started = performance.now();
  let stage = 'claim';
  let job: Job | null = null;
  try {
    job = await rpc('claim_validation_job', {}) as Job | null;
    if (!job) return 'idle';
    let results: Decision[] = [];
    let model = validator.model;
    if (job.staged_results) {
      stage = 'restore'; results = parseDecisions(job.staged_results, job.items); model = job.staged_model ?? model;
    } else if (job.items.length) {
      stage = 'prepare';
      const budget = validator.prepare?.(job.letter, job.items);
      emit(log, { event: 'validation', stage, round_id: job.round_id, item_count: job.items.length, input_bytes: budget?.inputBytes, output_limit: budget?.outputTokens, reserved_tokens: budget?.reservedTokens });
      stage = 'reserve';
      const reserved = await rpc('reserve_validation_request', { p_round: job.round_id, p_token: job.token, p_tokens: budget?.reservedTokens ?? 72192 }) as { allowed: boolean; retry_seconds?: number };
      if (!reserved?.allowed) throw new WorkerFailure('QUOTA_WAIT', reserved?.retry_seconds ?? 3600);
      // Model metadata verification is a manual setup check, not on the hot path.
      stage = 'generate';
      results = parseDecisions(await validator.validate(job.letter, job.items, job.round_id), job.items);
      stage = 'stage';
      await rpc('stage_validation_result', { p_round: job.round_id, p_token: job.token, p_results: results, p_model: model });
    }
    stage = 'complete';
    const complete = () => rpc('complete_validation_job', { p_round: job!.round_id, p_token: job!.token, p_results: results, p_model: model });
    // One idempotent DB-only replay handles a lost completion response. No new AI call.
    try { await complete(); } catch (error) {
      if (!(error instanceof WorkerFailure) || error.code !== 'WORKER_ERROR') throw error;
      await complete();
    }
    emit(log, { event: 'job', stage, round_id: job.round_id, outcome: 'completed', duration_ms: performance.now()-started });
    return 'completed';
  } catch (error) {
    const failure = error instanceof WorkerFailure ? error : new WorkerFailure('WORKER_ERROR');
    emit(log, { event: 'job', stage, round_id: job?.round_id, outcome: 'deferred', code: failure.code, retry_seconds: failure.retrySeconds, duration_ms: performance.now()-started });
    if (!job) throw failure;
    await rpc('fail_validation_job', { p_round: job.round_id, p_token: job.token, p_error: failure.code, p_retry_seconds: failure.retrySeconds });
    return 'deferred';
  }
}
export function createHandler(secret: string, run: () => Promise<string>) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    if (!secret || secret.length < 32 || request.headers.get('x-worker-secret') !== secret) return new Response('Unauthorized', { status: 401 });
    try { return Response.json({ status: await run() }); }
    catch { return Response.json({ status: 'unavailable' }, { status: 503 }); }
  };
}
