import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validationDatabase,users} from './helpers/validation-db.mjs';
import {createRpc} from '../supabase/functions/validate-round/rpc.ts';
import {GeminiValidator,processOneJob,WorkerFailure} from '../supabase/functions/validate-round/worker.ts';

test('Phase 4.1 upgrades a duplicate-answer failure without resetting usage; stages completion and preserves history/privacy',async t=>{
 const h=await validationDatabase(false);t.after(()=>h.db.close());const {db,rpc,fixture,save,finish,asUser}=h;
 const f=await fixture(['Град']);for(let i=0;i<3;i++)await save(f,i,['Мадрид']);await finish(f);
 const job=await rpc('claim_validation_job',{});const decisions=job.items.map(x=>({id:x.id,valid:true}));
 // PGlite's clock has millisecond resolution. Force distinct timestamps to
 // reproduce the real SQL failure deterministically instead of relying on timing.
 await db.exec("create sequence private.test_ticks; create function private.test_clock() returns timestamptz language sql volatile as $$select clock_timestamp()+nextval('private.test_ticks')*interval '1 millisecond'$$");
 const old=(await db.query("select pg_get_functiondef('public.complete_validation_job(uuid,uuid,jsonb,text)'::regprocedure) as sql")).rows[0].sql;
 await db.exec(old.replace('clock_timestamp()+case when valid','private.test_clock()+case when valid'));
 await assert.rejects(rpc('complete_validation_job',{p_round:job.round_id,p_token:job.token,p_results:decisions,p_model:'gemini-3.5-flash-lite'}),e=>e.code==='21000');
 await db.exec("update private.validation_worker_state set api_day=(clock_timestamp() at time zone 'America/Los_Angeles')::date,api_requests=14");
 await db.exec(await readFile('supabase/migrations/202612310001_validation_reliability.sql','utf8'));
 assert.equal((await db.query('select api_requests from private.validation_worker_state')).rows[0].api_requests,14);
 await rpc('stage_validation_result',{p_round:job.round_id,p_token:job.token,p_results:decisions,p_model:'gemini-3.5-flash-lite'});
 await rpc('fail_validation_job',{p_round:job.round_id,p_token:job.token,p_error:'WORKER_ERROR',p_retry_seconds:60});
 await db.query('update private.validation_jobs set next_attempt_at=clock_timestamp() where round_id=$1',[f.round]);
 assert.equal(await processOneJob(rpc,{model:'gemini-3.5-flash-lite',validate:async()=>assert.fail('staged decisions must not call provider')}),'completed');
 assert.deepEqual((await db.query('select points from private.round_scores where round_id=$1',[f.round])).rows.map(x=>x.points),[5,5,5]);
 assert.equal((await db.query("select count(*)::int n from private.validation_knowledge where source='ai'")).rows[0].n,1);
 assert.equal((await db.query('select api_requests from private.validation_worker_state')).rows[0].api_requests,14);
 await db.query("update public.rounds set completed_at=clock_timestamp()-interval '10 minutes',intermission_ends_at=clock_timestamp()-interval '10 minutes'+interval '15 seconds' where id=$1",[f.round]);
 await db.query("update public.rooms set next_transition_at=clock_timestamp()-interval '10 minutes' where id=$1",[f.room]);await db.query('select private.advance_game($1)',[f.room]);
 for(const user of users)await asUser(user,'select public.leave_room($1)',[f.room]);
 assert.equal((await db.query('select status from public.rooms where id=$1',[f.room])).rows[0].status,'completed');
 const history=(await asUser(users[0],'select public.list_completed_games() g'))[0].g;
 assert.equal(history[0].code,f.code);
 const game=(await asUser(users[0],'select public.get_game($1) g',[f.code]))[0].g;
 assert.equal(game.answers.length,1);assert.equal(game.answers[0].user_id,users[0]);assert.equal(game.results.length,1);
 const outsider=crypto.randomUUID();await db.query('insert into auth.users values($1,true)',[outsider]);
 assert.deepEqual((await asUser(outsider,'select public.list_completed_games() g'))[0].g,[]);
 await assert.rejects(asUser(outsider,'select public.get_game($1)',[f.code]),/MEMBERSHIP_REQUIRED/);
 await assert.rejects(asUser(users[0],'select public.stage_validation_result($1,$2,$3::jsonb,$4)',[f.round,job.token,JSON.stringify(decisions),'gemini-3.5-flash-lite']),/permission denied/);
});

test('two job leases, atomic variable token reservations, permanent failure and staged validation fences',async t=>{
 const {db,rpc,fixture,save,finish}=await validationDatabase();t.after(()=>db.close());
 for(let i=0;i<3;i++){const f=await fixture(['Град']);await save(f,0,['Мадрид']);await finish(f);}
 const a=await rpc('claim_validation_job',{}),b=await rpc('claim_validation_job',{});assert.notEqual(a.round_id,b.round_id);assert.equal(await rpc('claim_validation_job',{}),null);
  await db.exec('update private.validation_worker_state set tpm_limit=5000');
  await assert.rejects(rpc('reserve_validation_request',{p_round:a.round_id,p_token:a.token,p_tokens:5001}),/INVALID_BUDGET/);
 assert.equal((await rpc('reserve_validation_request',{p_round:a.round_id,p_token:a.token,p_tokens:3000})).allowed,true);
 assert.equal((await rpc('reserve_validation_request',{p_round:a.round_id,p_token:a.token,p_tokens:3000})).allowed,true);
 assert.equal((await rpc('reserve_validation_request',{p_round:b.round_id,p_token:b.token,p_tokens:3000})).allowed,false);
 assert.equal((await db.query('select api_requests from private.validation_worker_state')).rows[0].api_requests,1);
 await assert.rejects(rpc('stage_validation_result',{p_round:a.round_id,p_token:a.token,p_results:[],p_model:'gemini-3.5-flash-lite'}),/INVALID_RESULTS/);
 await assert.rejects(rpc('stage_validation_result',{p_round:a.round_id,p_token:crypto.randomUUID(),p_results:a.items.map(x=>({id:x.id,valid:true})),p_model:'gemini-3.5-flash-lite'}),/STALE_LEASE/);
 await rpc('fail_validation_job',{p_round:a.round_id,p_token:a.token,p_error:'CONFIGURATION',p_retry_seconds:60});
 const state=(await db.query('select status,attempts from private.validation_jobs where round_id=$1',[a.round_id])).rows[0];assert.equal(state.status,'failed');assert.equal(state.attempts,1);
 assert.ok(await rpc('claim_validation_job',{})); // other slot still leased
});

test('RPC diagnostics identify status/code/operation without secrets; void 204 is successful',async()=>{
 const logs=[];const sink=e=>logs.push(e);const secret='never-log-secret-or-answer';
 const voidRpc=createRpc('https://example.invalid',secret,async()=>new Response(null,{status:204}),sink);
 assert.equal(await voidRpc('fail_validation_job',{p_error:'API_ERROR'}),null);
 const badRpc=createRpc('https://example.invalid',secret,async()=>Response.json({code:'21000',message:secret,details:secret,hint:secret},{status:400}),sink);
 await assert.rejects(badRpc('complete_validation_job',{p_results:[{answer:secret}]}),e=>e.code==='CONFIGURATION');
 assert.equal(logs.at(-1).rpc,'complete_validation_job');assert.equal(logs.at(-1).rpc_code,'21000');assert.equal(logs.at(-1).http_status,400);
 const timeout=createRpc('https://example.invalid',secret,async()=>{throw new DOMException(secret,'TimeoutError');},sink);
 await assert.rejects(timeout('claim_validation_job',{}));assert.equal(logs.at(-1).transport,'timeout');
 assert.equal(JSON.stringify(logs).includes(secret),false);
});

test('provider logs safe HTTP/usage diagnostics; small batches reserve actual bytes plus bounded output',async()=>{
 const logs=[];const items=[{id:'a',category:'Растение',answer:'Камилица'}];const secret='never-log-secret-or-answer';
 const g=new GeminiValidator(secret,'gemini-3.5-flash-lite',async()=>Response.json({error:{status:'UNAVAILABLE',message:secret,details:[secret]}},{status:503}),e=>logs.push(e));
 await assert.rejects(g.validate('К',items),e=>e.code==='API_ERROR');assert.equal(logs.at(-1).http_status,503);assert.equal(logs.at(-1).provider_code,'UNAVAILABLE');
 const budget=g.prepare('К',items);assert.equal(budget.outputTokens,512);assert.ok(budget.reservedTokens<8000);assert.equal(budget.reservedTokens,budget.inputBytes+budget.outputTokens+512);
 assert.equal(budget.request.generationConfig.thinkingConfig.thinkingLevel,'MINIMAL');
 const ok=new GeminiValidator(secret,'gemini-3.5-flash-lite',async()=>Response.json({usageMetadata:{promptTokenCount:500,candidatesTokenCount:20,thoughtsTokenCount:0,totalTokenCount:520},candidates:[{finishReason:'STOP',content:{parts:[{text:'[{"id":"a","valid":true}]'}]}}]}),e=>logs.push(e));
 await ok.validate('К',items);assert.equal(logs.at(-1).input_tokens,500);assert.equal(logs.at(-1).thinking_tokens,0);
 assert.equal(JSON.stringify(logs).includes(secret),false);assert.equal(JSON.stringify(logs).includes('Камилица'),false);
});

test('lost completion response retries DB only; failures retain stage and duration',async()=>{
 const job={round_id:crypto.randomUUID(),token:crypto.randomUUID(),letter:'К',items:[{id:'a',category:'Растение',answer:'Камилица'}]};let generated=0,completed=0;const calls=[],logs=[];
 const rpc=async(name)=>{calls.push(name);if(name==='claim_validation_job')return job;if(name==='reserve_validation_request')return {allowed:true};if(name==='complete_validation_job'&&++completed===1)throw new WorkerFailure('WORKER_ERROR');return null;};
 assert.equal(await processOneJob(rpc,{model:'gemini-3.5-flash-lite',validate:async()=>{generated++;return [{id:'a',valid:true}];}},e=>logs.push(e)),'completed');
 assert.equal(generated,1);assert.equal(completed,2);assert.equal(calls.filter(n=>n==='stage_validation_result').length,1);assert.ok(logs.at(-1).duration_ms>=0);
 await processOneJob(async(name)=>name==='claim_validation_job'?job:name==='reserve_validation_request'?{allowed:true}:null,{model:'gemini-3.5-flash-lite',validate:async()=>{throw new WorkerFailure('API_ERROR');}},e=>logs.push(e));
 assert.equal(logs.at(-1).stage,'generate');assert.equal(logs.at(-1).code,'API_ERROR');
});
