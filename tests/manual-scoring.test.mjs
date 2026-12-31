import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validationDatabase,users} from './helpers/validation-db.mjs';
import {processOneJob} from '../supabase/functions/validate-round/worker.ts';

test('manual MVP: privacy, explicit scores, permissions, corrections, confirmations and complete zero-AI game',async t=>{
 const h=await validationDatabase();t.after(()=>h.db.close());const {db,asUser,fixture,save,finish}=h;
 const legacy=await fixture(['Град']);
 await db.exec(await readFile('supabase/migrations/202701010001_manual_validation.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/202701020001_replay_and_self_scoring.sql','utf8'));
 assert.equal((await db.query('select validation_mode from public.rooms where id=$1',[legacy.room])).rows[0].validation_mode,'ai');
 const f=await fixture(['Град','Река']);
 const snapshot=async i=>(await asUser(users[i],'select public.get_game($1) g',[f.code]))[0].g;
 const score=(i,target,category,points,revision)=>asUser(users[i],'select public.set_manual_score($1,$2,$3,$4,$5)',[f.round,users[target],f.cats[category].id,points,revision]);
 const confirm=(i,revision)=>asUser(users[i],'select public.confirm_manual_scores($1,$2)',[f.round,revision]);
 await t.test('default manual, frozen review and active answer privacy',async()=>{
  assert.equal((await snapshot(0)).room.validation_mode,'manual');
  await save(f,0,['Мадрид','']);await save(f,1,['Мадрид','']);await save(f,2,['Милано','']);
  const active=await snapshot(0);assert.equal(active.answers.length,1);assert.deepEqual(active.manual_reviews,[]);
  await finish(f);const review=await snapshot(0);assert.equal(review.room.game_phase,'review');assert.equal(review.room.next_transition_at,null);assert.equal(review.manual_reviews.length,3);
  assert.equal(review.manual_reviews[0].scores.length,2);assert.ok(review.manual_reviews.every(p=>p.scores.find(s=>s.category_id===f.cats[1].id).points===0));
  await db.query('select private.advance_game($1)',[f.room]);assert.equal((await snapshot(0)).room.game_phase,'review');
  const late=(await save(f,0,['Изменето','']))[0].save_answers;assert.equal(late.error,'ROUND_CLOSED');
  assert.equal((await db.query('select count(*)::int n from private.validation_jobs')).rows[0].n,0);
 });
 await t.test('permission checks, allowed values, empty zero and explicit nonempty scores',async()=>{
  await assert.rejects(confirm(0,0),/SCORES_INCOMPLETE/);
  await assert.rejects(score(1,2,0,20,0),/SCORE_FORBIDDEN/);
  await assert.rejects(score(0,0,0,15,0),/INVALID_SCORE/);
  await assert.rejects(score(0,0,1,5,0),/EMPTY_SCORE/);
  await assert.rejects(asUser(users[0],'update private.manual_scores set points=20'),/permission denied/);
  const outsider=crypto.randomUUID();await db.query('insert into auth.users values($1,true)',[outsider]);
  await assert.rejects(asUser(outsider,'select public.set_manual_score($1,$2,$3,20,0)',[f.round,users[0],f.cats[0].id]),/MEMBERSHIP_REQUIRED/);
  await assert.rejects(asUser(outsider,'select public.get_game($1)',[f.code]),/MEMBERSHIP_REQUIRED/);
  await score(0,0,0,5,0);await score(1,1,0,5,0);await score(2,2,0,10,0);
 });
 await t.test('only self corrections invalidate confirmations; host cannot change another player',async()=>{
  await confirm(1,1);assert.equal((await snapshot(1)).manual_reviews.find(p=>p.user_id===users[1]).confirmed,true);
  await assert.rejects(score(0,1,0,10,1),/SCORE_FORBIDDEN/);await score(1,1,0,10,1);const changed=(await snapshot(1)).manual_reviews.find(p=>p.user_id===users[1]);assert.equal(changed.confirmed,null);assert.equal(changed.total,10);
  await assert.rejects(confirm(1,1),/REVISION_CONFLICT/);await assert.rejects(score(1,1,0,20,1),/REVISION_CONFLICT/);
  await score(1,1,0,5,2);
 });
 await t.test('queued simultaneous confirmations finalize exactly once and enter three-second preparation',async()=>{
  await Promise.all([confirm(0,1),confirm(1,3),confirm(2,1)]);
  const after=await snapshot(0);assert.equal(after.room.game_phase,'roulette');assert.equal(after.room.current_round,2);
  assert.equal((await db.query('select count(*)::int n from public.rounds where room_id=$1',[f.room])).rows[0].n,2);
  await confirm(0,1);await confirm(1,3);
  assert.equal((await db.query('select count(*)::int n from public.rounds where room_id=$1',[f.room])).rows[0].n,2);
  assert.deepEqual((await db.query('select points from private.round_scores where round_id=$1 order by user_id',[f.round])).rows.map(x=>x.points),[5,5,10]);
  await assert.rejects(score(0,0,0,20,1),/REVIEW_CLOSED/);
 });
 await t.test('complete game, category breakdown, persistent results and zero Gemini requests',async()=>{
  for(let n=2;n<=3;n++){
   const round=(await db.query('select id from public.rounds where room_id=$1 and round_number=$2',[f.room,n])).rows[0].id;
   await db.query("update public.rounds set status='active',letter=$2,starts_at=clock_timestamp()-interval '1 second',ends_at=clock_timestamp()+interval '29 seconds' where id=$1",[round,n===2?'К':'А']);
   await db.query("update public.rooms set game_phase='active',next_transition_at=clock_timestamp()+interval '29 seconds' where id=$1",[f.room]);
   await finish({round});
   for(const uid of users)await asUser(uid,'select public.confirm_manual_scores($1,0)',[round]);
  }
  const final=await snapshot(0);assert.equal(final.room.status,'completed');assert.equal(final.validation.final,true);assert.deepEqual(final.standings.map(p=>p.points),[10,5,5]);assert.deepEqual(final.standings.map(p=>p.rank),[1,2,2]);
  assert.equal(final.manual_reviews.length,9);assert.equal(final.manual_reviews.flatMap(p=>p.scores).length,18);
  assert.equal((await db.query('select count(*)::int n from private.validation_jobs')).rows[0].n,0);
  assert.equal((await db.query('select api_requests from private.validation_worker_state')).rows[0].api_requests,0);
  assert.equal(await processOneJob(h.rpc,{model:'gemini-3.5-flash-lite',validate:async()=>assert.fail('manual must not call AI')}),'idle');
  for(const uid of users)await asUser(uid,'select public.leave_room($1)',[f.room]);
  assert.equal((await snapshot(0)).validation.final,true);assert.equal((await asUser(users[0],'select public.list_completed_games() g'))[0].g[0].code,f.code);
 });
});

test('timed expiry, room UPDATE signals, departed-player resolution and resumed heartbeat protection',async t=>{
 const {db,asUser,fixture,save}=await validationDatabase();t.after(()=>db.close());
 await db.exec(await readFile('supabase/migrations/202701010001_manual_validation.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/202701020001_replay_and_self_scoring.sql','utf8'));
 const f=await fixture(['Град']);
 await db.query("update public.rooms set game_mode='timed' where id=$1",[f.room]);
 await save(f,0,['Мадрид']);
 await assert.rejects(asUser(users[0],'select public.save_answers($1,1,$2::jsonb,true)',[f.round,JSON.stringify({[f.cats[0].id]:'Мадрид'})]),/STOP_NOT_ALLOWED/);
 await db.query("update public.rounds set starts_at=clock_timestamp()-interval '31 seconds',ends_at=clock_timestamp()-interval '1 second' where id=$1",[f.round]);
 await db.query("update public.rooms set next_transition_at=clock_timestamp()-interval '1 second' where id=$1",[f.room]);await db.exec('select private.tick_games()');
 assert.equal((await db.query('select game_phase from public.rooms where id=$1',[f.room])).rows[0].game_phase,'review');
 await db.exec("create table private.test_signals(n integer); create function private.test_signal() returns trigger language plpgsql as $$begin insert into private.test_signals values(1); return new; end;$$; create trigger test_manual_room_signal after update on public.rooms for each row execute function private.test_signal()");
 await asUser(users[0],'select public.set_manual_score($1,$2,$3,20,0)',[f.round,users[0],f.cats[0].id]);
 assert.equal((await db.query('select count(*)::int n from private.test_signals')).rows[0].n,1);
 await db.query("update private.manual_reviews set last_seen_at=clock_timestamp()-interval '91 seconds' where round_id=$1 and user_id=$2",[f.round,users[1]]);
 await asUser(users[1],'select public.get_game($1)',[f.code]);
 await assert.rejects(asUser(users[0],'select public.resolve_absent_reviewer($1,$2,0)',[f.round,users[1]]),/PLAYER_ACTIVE/);
 await asUser(users[1],'select public.leave_room($1)',[f.room]);
 await asUser(users[0],'select public.resolve_absent_reviewer($1,$2,0)',[f.round,users[1]]);
 await asUser(users[2],'select public.confirm_manual_scores($1,0)',[f.round]);
 await asUser(users[0],'select public.confirm_manual_scores($1,1)',[f.round]);
 assert.equal((await db.query('select scoring_status from public.rounds where id=$1',[f.round])).rows[0].scoring_status,'completed');
 assert.equal((await db.query('select count(*)::int n from private.validation_jobs')).rows[0].n,0);
});

test('manual host recovery, disconnected reviewers, empty points, tied winners and public AI lockout',async t=>{
 const h=await validationDatabase();t.after(()=>h.db.close());const {db,asUser,fixture,save,finish}=h;
 await db.exec(await readFile('supabase/migrations/202701010001_manual_validation.sql','utf8'));
 await db.exec(await readFile('supabase/migrations/202701020001_replay_and_self_scoring.sql','utf8'));
 const room=crypto.randomUUID();await asUser(users[0],"select public.create_room($1,'Домаќин',3,30,'timed',3,array['Град'])",[room]);
 await assert.rejects(asUser(users[0],"select public.set_validation_mode($1,'ai')",[room]),/AI_UNAVAILABLE/);
 await asUser(users[0],"select public.set_validation_mode($1,'manual')",[room]);
 const f=await fixture(['Град']);await save(f,0,['Мадрид']);await save(f,1,['Милано']);await finish(f);
 await assert.rejects(asUser(users[0],'select public.resolve_absent_reviewer($1,$2,0)',[f.round,users[1]]),/PLAYER_ACTIVE/);
 await assert.rejects(asUser(users[1],'select public.take_over_review_host($1)',[f.round]),/HOST_ACTIVE/);
 await assert.rejects(asUser(users[2],'select public.resolve_absent_reviewer($1,$2,0)',[f.round,users[0]]),/HOST_ONLY/);
 await db.query("update private.manual_reviews set last_seen_at=clock_timestamp()-interval '91 seconds' where round_id=$1 and user_id=$2",[f.round,users[0]]);
 await asUser(users[1],'select public.take_over_review_host($1)',[f.round]);
 assert.equal((await db.query('select host_id from public.rooms where id=$1',[f.room])).rows[0].host_id,users[1]);
 await asUser(users[1],'select public.resolve_absent_reviewer($1,$2,0)',[f.round,users[0]]);
 const absent=(await db.query('select points from private.manual_scores where round_id=$1 and user_id=$2',[f.round,users[0]])).rows[0];assert.equal(absent.points,0);
 // A returning player's correction invalidates the host confirmation before finalization.
 await asUser(users[0],'select public.set_manual_score($1,$2,$3,10,0)',[f.round,users[0],f.cats[0].id]);
 assert.equal((await db.query('select confirmed_revision from private.manual_reviews where round_id=$1 and user_id=$2',[f.round,users[0]])).rows[0].confirmed_revision,null);
 await asUser(users[1],'select public.set_manual_score($1,$2,$3,10,0)',[f.round,users[1],f.cats[0].id]);
 for(const [i,rev] of [[0,1],[1,1],[2,0]])await asUser(users[i],'select public.confirm_manual_scores($1,$2)',[f.round,rev]);
 // Complete the rest with empty answers for a shared first place.
 for(let n=2;n<=3;n++){
  const q=(await db.query('select id from public.rounds where room_id=$1 and round_number=$2',[f.room,n])).rows[0];
  await db.query("update public.rounds set status='active',letter=$2 where id=$1",[q.id,n===2?'К':'А']);
  await db.query("update public.rooms set game_phase='active' where id=$1",[f.room]);await finish({round:q.id});
  for(const uid of users)await asUser(uid,'select public.confirm_manual_scores($1,0)',[q.id]);
 }
 const result=(await asUser(users[0],'select public.get_game($1) g',[f.code]))[0].g;
 assert.deepEqual(result.standings.map(p=>p.rank),[1,1,2]);assert.deepEqual(result.standings.map(p=>p.points),[10,10,0]);
});
