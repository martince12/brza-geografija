import { createHandler, processOneJob } from './worker.ts';
import { GeminiValidator } from './gemini.ts';
import { createRpc } from './rpc.ts';
import type { Log } from './diagnostics.ts';

const log: Log = event => console.log(JSON.stringify(event));
const rpc = createRpc(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', fetch, log);
const validator = new GeminiValidator(Deno.env.get('GEMINI_API_KEY') ?? '', Deno.env.get('GEMINI_MODEL') ?? 'gemini-3.5-flash-lite', fetch, log);
Deno.serve(createHandler(Deno.env.get('VALIDATION_WORKER_SECRET') ?? '', () => processOneJob(rpc, validator, log)));
