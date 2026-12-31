import { WorkerFailure, type Rpc } from './validation.ts';
import { emit, quietLog, rpcCode, type Log } from './diagnostics.ts';

const names = new Set(['claim_validation_job','reserve_validation_request','stage_validation_result','complete_validation_job','fail_validation_job']);
export function createRpc(url: string, serviceKey: string, fetcher: typeof fetch = fetch, log: Log = quietLog): Rpc {
  return async (name, args) => {
    const started = performance.now();
    let status = 0;
    let code = 'UNKNOWN';
    let transport = 'http';
    try {
      if (!url || !serviceKey || !names.has(name)) throw new WorkerFailure('CONFIGURATION');
      const response = await fetcher(`${url}/rest/v1/rpc/${name}`, {
        method: 'POST', headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args), signal: AbortSignal.timeout(10000),
      });
      status = response.status;
      // A PostgreSQL void RPC can legitimately return 204 with no JSON body.
      const text = await response.text();
      let payload: unknown = null;
      if (text) {
        try { payload = JSON.parse(text); }
        catch { transport = 'invalid_json'; throw new WorkerFailure('WORKER_ERROR'); }
      }
      if (!response.ok) {
        code = rpcCode((payload as { code?: unknown } | null)?.code);
        // Schema, auth and integrity failures require a fix, not another AI call.
        throw new WorkerFailure(status >= 400 && status < 500 && status !== 408 && status !== 429 ? 'CONFIGURATION' : 'WORKER_ERROR');
      }
      if (!text && name !== 'fail_validation_job' && name !== 'stage_validation_result') {
        transport = 'empty_response'; throw new WorkerFailure('WORKER_ERROR');
      }
      emit(log, { event: 'rpc', rpc: name, round_id: args.p_round, http_status: status, outcome: 'ok', duration_ms: performance.now()-started });
      return payload;
    } catch (error) {
      if (!(error instanceof WorkerFailure)) transport = error instanceof Error && ['TimeoutError','AbortError'].includes(error.name) ? 'timeout' : 'network';
      emit(log, { event: 'rpc', rpc: names.has(name) ? name : 'unknown', round_id: args.p_round, http_status: status, rpc_code: code, transport, outcome: 'failed', duration_ms: performance.now()-started });
      throw error instanceof WorkerFailure ? error : new WorkerFailure('WORKER_ERROR');
    }
  };
}
