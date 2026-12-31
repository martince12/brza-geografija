import test from 'node:test';
import assert from 'node:assert/strict';
import {validationDatabase,users} from './helpers/validation-db.mjs';
import {processOneJob} from '../supabase/functions/validate-round/worker.ts';

test('Phase 4 real PostgreSQL queue, normalization, cache, scores and privacy',async t=>{
  const h=await validationDatabase();t.after(()=>h.db.close());const {db,asUser,rpc,fixture,save,finish,unlock}=h;
  await t.test('strict Macedonian Cyrillic, NFC, whitespace, multiword and wrong letter',async()=>{
    const cases=[[' КАВАДАРЦИ ','К','кавадарци',true],['кавадарци','К','кавадарци',true],['Kavadarci','К','kavadarci',false],['Кavадарци','К','кavадарци',false],['Скопје','К','скопје',false],['\u00a0\t','К','',false],['  Македонски\u00a0  Брод ','М','македонски брод',true],['Г\u0301орѓи','Ѓ','ѓорѓи',true],['Москва!','М','москва!',false],['Москвa','М','москвa',false],['Кавдарци','К','кавдарци',true]];
    for(const [input,letter,normalized,basic] of cases){const {rows}=await db.query('select private.normalize_answer($1) n,private.basic_answer_valid(private.normalize_answer($1),$2) valid',[input,letter]);assert.equal(rows[0].n,normalized);assert.equal(rows[0].valid,basic);}
    // Plausible typos pass basic checks; only exact knowledge/AI can reject them.
  });
  let scored;
  await t.test('one job, dataset/cache hits, deduplicated batch and all scoring rules',async()=>{
    const f=await fixture();scored=f;
    await save(f,0,[' МАДРИД ','Мошница','Македонија','Куче']);
    await save(f,1,['мадрид',' ','Мексико','Мачкд']);await save(f,2,['Милано','','Mexico','']);
    await db.query('select private.import_validation_knowledge($1::jsonb,$2)',[JSON.stringify([{category:'Град',answer:'Мадрид',valid:true}]),'Fixture verified dataset; test-only license']);
    await db.exec("insert into private.validation_knowledge(category_key,normalized_answer,valid,source,provenance,expires_at) values('река','мошница',true,'ai','gemini-3.5-flash-lite',clock_timestamp()+interval '1 day')");
    await finish(f);await finish(f);assert.equal((await db.query('select count(*)::int n from private.validation_jobs where round_id=$1',[f.round])).rows[0].n,1);
    const calls=[];const validator={model:'gemini-3.5-flash-lite',verifyModel:async()=>{},validate:async(letter,items)=>{calls.push(items);assert.equal(letter,'М');return items.map(x=>({id:x.id,valid:x.answer!=='мачкд'}));}};
    assert.equal(await processOneJob(rpc,validator),'completed');assert.equal(calls.length,1);assert.equal(calls[0].length,4);
    assert.equal(calls[0].some(x=>x.answer==='мадрид'||x.answer==='мошница'),false);
    assert.equal(calls[0].some(x=>Object.keys(x).some(k=>['user_id','nickname'].includes(k))),false);
    const scores=(await db.query('select user_id,points from private.round_scores where round_id=$1 order by user_id',[f.round])).rows;
    assert.deepEqual(scores.map(x=>x.points),[35,15,10]);
    const a=(await asUser(users[0],'select public.get_game($1) g',[f.code]))[0].g;
    assert.equal(a.results.length,4);assert.deepEqual(a.results.map(x=>x.points).sort((a,b)=>a-b),[0,5,10,20]);assert.deepEqual(a.standings,[]);
    assert.equal(a.validation.final,false);assert.equal(a.validation.completed,1);
    const before=(await db.query('select * from private.player_scores order by user_id')).rows;
    assert.equal(await rpc('complete_validation_job',{p_round:f.round,p_token:crypto.randomUUID(),p_results:[],p_model:validator.model}),false);
    assert.deepEqual((await db.query('select * from private.player_scores order by user_id')).rows,before);
    assert.equal((await db.query("select count(*)::int n from private.validation_knowledge where source='ai' and not valid and expires_at<=clock_timestamp()+interval '61 minutes'")).rows[0].n,1);
  });
  await t.test('client permissions and active answer privacy remain intact',async()=>{
    for(const uid of users){await assert.rejects(asUser(uid,'select public.claim_validation_job()'),/permission denied/);await assert.rejects(asUser(uid,'select * from private.answer_results'),/permission denied/);await assert.rejects(asUser(uid,'update public.rounds set scoring_status=\'completed\''),/permission denied/);}
    const b=(await asUser(users[1],'select public.get_game($1) g',[scored.code]))[0].g;
    assert.equal(b.answers.length,1);assert.equal(b.answers[0].user_id,users[1]);assert.equal(b.results.length,4);
  });
  await t.test('cache-only round makes zero AI calls; custom categories use distinct keys',async()=>{
    await unlock();const f=await fixture(['Град']);for(let i=0;i<3;i++)await save(f,i,['Милано']);await finish(f);
    assert.equal(await processOneJob(rpc,{model:'gemini-3.5-flash-lite',verifyModel:async()=>assert.fail('must not call AI'),validate:async()=>assert.fail('must not call AI')}),'completed');
    assert.deepEqual((await db.query('select points from private.round_scores where round_id=$1',[f.round])).rows.map(x=>x.points),[5,5,5]);
    await unlock();const custom=await fixture(['Омилен десерт']);await save(custom,0,['Милано']);await finish(custom);const job=await rpc('claim_validation_job',{});assert.equal(job.items.length,1);assert.equal(job.items[0].category,'омилен десерт');
    await rpc('complete_validation_job',{p_round:job.round_id,p_token:job.token,p_results:job.items.map(x=>({id:x.id,valid:false})),p_model:'gemini-3.5-flash-lite'});
  });
  await t.test('invalid results roll back; leases fence interrupted workers; retries bounded',async()=>{
    await unlock();const f=await fixture(['Планина']);await save(f,0,['Маврово']);await finish(f);
    const job=await rpc('claim_validation_job',{});assert.equal(await rpc('claim_validation_job',{}),null);
    await assert.rejects(rpc('complete_validation_job',{p_round:job.round_id,p_token:job.token,p_results:[],p_model:'gemini-3.5-flash-lite'}),/INVALID_RESULTS/);
    assert.equal((await db.query('select count(*)::int n from private.round_scores where round_id=$1',[f.round])).rows[0].n,0);
    await db.exec("update private.validation_worker_state set next_claim_at=clock_timestamp()-interval '1 second',lease_until=clock_timestamp()-interval '1 second';update private.validation_jobs set lease_until=clock_timestamp()-interval '1 second' where status='processing'");
    const next=await rpc('claim_validation_job',{});assert.notEqual(next.token,job.token);
    await assert.rejects(rpc('complete_validation_job',{p_round:job.round_id,p_token:job.token,p_results:job.items.map(x=>({id:x.id,valid:true})),p_model:'gemini-3.5-flash-lite'}),/STALE_LEASE/);
    await rpc('fail_validation_job',{p_round:next.round_id,p_token:next.token,p_error:'RATE_LIMIT',p_retry_seconds:300});
    const state=(await db.query('select * from private.validation_jobs where round_id=$1',[f.round])).rows[0];assert.equal(state.status,'retry');assert.equal(state.last_error,'RATE_LIMIT');
    assert.equal((await db.query('select count(*)::int n from private.validation_knowledge where normalized_answer=\'маврово\'')).rows[0].n,0);
    await db.query("update private.validation_jobs set attempts=4,next_attempt_at=clock_timestamp()-interval '1 second' where round_id=$1",[f.round]);await unlock();const last=await rpc('claim_validation_job',{});
    await rpc('fail_validation_job',{p_round:last.round_id,p_token:last.token,p_error:'TIMEOUT',p_retry_seconds:60});assert.equal((await db.query('select status from private.validation_jobs where round_id=$1',[f.round])).rows[0].status,'failed');
    assert.equal((await asUser(users[0],'select public.get_game($1) g',[f.code]))[0].g.validation.stalled,true);
  });
  await t.test('pending validation never blocks rounds; final standings wait and ties share rank',async()=>{
    // Existing round 1 is scored; move the original game's intermission to the past.
    await db.query("update public.rounds set completed_at=clock_timestamp()-interval '16 seconds',intermission_ends_at=clock_timestamp()-interval '1 second' where id=$1",[scored.round]);
    await db.query("update public.rooms set next_transition_at=clock_timestamp()-interval '1 second' where id=$1",[scored.room]);await db.query('select private.advance_game($1)',[scored.room]);
    assert.equal((await db.query('select current_round from public.rooms where id=$1',[scored.room])).rows[0].current_round,2);
    await db.query("update public.rounds set starts_at=clock_timestamp()-interval '10 minutes',ends_at=clock_timestamp()-interval '9 minutes' where room_id=$1 and round_number=2",[scored.room]);
    await db.query("update public.rooms set next_transition_at=clock_timestamp()-interval '10 minutes' where id=$1",[scored.room]);await db.query('select private.advance_game($1)',[scored.room]);
    const pending=(await asUser(users[0],'select public.get_game($1) g',[scored.code]))[0].g;
    assert.equal(pending.room.status,'completed');assert.equal(pending.validation.final,false);assert.deepEqual(pending.standings,[]);
    // Other test games have no queued work; final empty rounds are deterministic.
    for(let i=0;i<2;i++){await unlock();assert.equal(await processOneJob(rpc,{model:'gemini-3.5-flash-lite',verifyModel:async()=>assert.fail('empty'),validate:async()=>assert.fail('empty')}),'completed');}
    const final=(await asUser(users[0],'select public.get_game($1) g',[scored.code]))[0].g;assert.equal(final.validation.final,true);assert.deepEqual(final.standings.map(x=>x.points),[35,15,10]);
    // Score-free completed games preserve tied zero totals through get_game.
    const tie=await fixture(['Град']);await finish(tie);await unlock();await processOneJob(rpc,{model:'gemini-3.5-flash-lite',verifyModel:async()=>{},validate:async()=>[]});
    await db.query("update public.rounds set completed_at=clock_timestamp()-interval '10 minutes',intermission_ends_at=clock_timestamp()-interval '10 minutes'+interval '15 seconds' where id=$1",[tie.round]);
    await db.query("update public.rooms set next_transition_at=clock_timestamp()-interval '10 minutes' where id=$1",[tie.room]);await db.query('select private.advance_game($1)',[tie.room]);
    for(let i=0;i<2;i++){await unlock();await processOneJob(rpc,{model:'gemini-3.5-flash-lite',verifyModel:async()=>assert.fail('empty'),validate:async()=>assert.fail('empty')});}
    const tied=(await asUser(users[0],'select public.get_game($1) g',[tie.code]))[0].g;
    assert.equal(tied.validation.final,true);assert.deepEqual(tied.standings.map(x=>x.rank),[1,1,1]);assert.deepEqual(tied.standings.map(x=>x.points),[0,0,0]);
  });
  await t.test('persistent daily API budget and expiring negative cache',async()=>{
    assert.equal((await db.query('select daily_limit from private.validation_worker_state')).rows[0].daily_limit,20);
    await assert.rejects(db.exec('update private.validation_worker_state set daily_limit=21'),/check constraint/);
    await unlock();await db.exec("update private.validation_knowledge set expires_at=clock_timestamp()-interval '1 second' where source='ai' and not valid");
    const f=await fixture(['Животно']);await save(f,0,['Мачкд']);await finish(f);const job=await rpc('claim_validation_job',{});assert.equal(job.items.length,1);
    await db.exec("update private.validation_worker_state set api_day=(clock_timestamp() at time zone 'America/Los_Angeles')::date,api_requests=daily_limit");
    const reservation=await rpc('reserve_validation_request',{p_round:job.round_id,p_token:job.token});
    assert.equal(reservation.allowed,false);assert.ok(reservation.retry_seconds>0&&reservation.retry_seconds<=90000);
    await rpc('fail_validation_job',{p_round:job.round_id,p_token:job.token,p_error:'QUOTA_WAIT',p_retry_seconds:reservation.retry_seconds});
    assert.equal((await db.query('select attempts from private.validation_jobs where round_id=$1',[f.round])).rows[0].attempts,0);
    assert.equal((await db.query('select scoring_status from public.rounds where id=$1',[f.round])).rows[0].scoring_status,'pending');
    assert.equal((await db.query('select count(*)::int n from private.round_scores where round_id=$1',[f.round])).rows[0].n,0);
    // No global day-long block for deterministic/cache-only work.
    const empty=await fixture(['Град']);await finish(empty);await unlock();
    assert.equal(await processOneJob(rpc,{model:'gemini-3.5-flash-lite',verifyModel:async()=>assert.fail('no budget needed'),validate:async()=>assert.fail('no budget needed')}),'completed');
  });
});

test('rolling configurable budgets, daily reset and repeated quota deferrals',async t=>{
  const {db,rpc,fixture,save,finish}=await validationDatabase();t.after(()=>db.close());
  const f=await fixture(['Град']);await save(f,0,['Мадрид']);await finish(f);
  let job=await rpc('claim_validation_job',{});
  const reserve=()=>rpc('reserve_validation_request',{p_round:job.round_id,p_token:job.token});
  assert.deepEqual((await db.query('select rpm_limit,tpm_limit,daily_limit from private.validation_worker_state')).rows[0],{rpm_limit:5,tpm_limit:250000,daily_limit:20});
  for(const change of ['rpm_limit=6','tpm_limit=250001','daily_limit=21']) await assert.rejects(db.exec(`update private.validation_worker_state set ${change}`),/check constraint/);
  await db.exec('update private.validation_worker_state set rpm_limit=1');
  await db.exec('insert into private.validation_request_budget(token) values(gen_random_uuid())');
  assert.equal((await reserve()).allowed,false);
  await db.exec('update private.validation_worker_state set rpm_limit=5,tpm_limit=72192');
  assert.equal((await reserve()).allowed,false);
  await db.exec('update private.validation_worker_state set tpm_limit=250000');
  await db.exec('insert into private.validation_request_budget(token) values(gen_random_uuid()),(gen_random_uuid())');
  assert.equal((await reserve()).allowed,false); // fourth worst-case batch exceeds TPM
  await db.exec("update private.validation_request_budget set reserved_at=clock_timestamp()-interval '61 seconds'");
  await db.exec("update private.validation_worker_state set api_day=(clock_timestamp() at time zone 'America/Los_Angeles')::date-1,api_requests=20");
  assert.equal((await reserve()).allowed,true);
  assert.equal((await reserve()).allowed,true); // same lease cannot double-charge
  assert.equal((await db.query('select api_requests from private.validation_worker_state')).rows[0].api_requests,1);
  for(let i=0;i<7;i++){
    await rpc('fail_validation_job',{p_round:job.round_id,p_token:job.token,p_error:'RATE_LIMIT',p_retry_seconds:60});
    const pending=(await db.query('select status,attempts,last_error from private.validation_jobs where round_id=$1',[f.round])).rows[0];
    assert.equal(pending.status,'retry');assert.equal(pending.attempts,0);
    assert.ok((await db.query("select extract(epoch from api_retry_at-clock_timestamp())::int seconds from private.validation_worker_state")).rows[0].seconds>=3590);
    if(i<6){
      await db.query('update private.validation_jobs set next_attempt_at=clock_timestamp() where round_id=$1',[f.round]);
      job=await rpc('claim_validation_job',{});
      assert.equal((await reserve()).allowed,false); // shared cooldown survives worker instances
    }
  }
  assert.equal((await db.query('select count(*)::int n from private.answer_results where round_id=$1 and valid is null',[f.round])).rows[0].n,1);
  const empty=await fixture(['Град']);await finish(empty);
  assert.equal(await processOneJob(rpc,{model:'gemini-3.5-flash-lite',verifyModel:async()=>assert.fail('cooldown local-only'),validate:async()=>assert.fail('cooldown local-only')}),'completed');
  assert.equal((await db.query('select count(*)::int n from private.round_scores where round_id=$1',[f.round])).rows[0].n,0);
});
