import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validationDatabase,users} from './helpers/validation-db.mjs';
import {processOneJob} from '../supabase/functions/validate-round/worker.ts';

test('same-room opt-in replays preserve separate matches, categories, scores and private history',async t=>{
 const h=await validationDatabase();t.after(()=>h.db.close());const {db,asUser,fixture,finish}=h;
 for(const file of ['202701010001_manual_validation.sql','202701020001_replay_and_self_scoring.sql'])await db.exec(await readFile(`supabase/migrations/${file}`,'utf8'));
 const f=await fixture(['Град']);
 const snap=async i=>(await asUser(users[i],'select public.get_game($1) g',[f.code]))[0].g;
 const replay=(i,match)=>asUser(users[i],'select public.play_again($1,$2) code',[f.room,match]);
 const history=async(i,match)=>(await asUser(users[i],'select public.get_match($1,$2) g',[f.code,match]))[0].g;
 async function complete(participants,points){
  for(let n=1;n<=3;n++){
   const s=await snap(participants[0]),q=s.rounds.find(q=>q.round_number===n);
   await db.query("update public.rounds set status='active',letter=$2,starts_at=clock_timestamp()-interval '1 second',ends_at=clock_timestamp()+interval '29 seconds' where id=$1",[q.id,['М','К','А'][n-1]]);
   await db.query("update public.rooms set game_phase='active',next_transition_at=clock_timestamp()+interval '29 seconds' where id=$1",[f.room]);
   for(const i of participants)await asUser(users[i],'select public.save_answers($1,0,$2::jsonb,false)',[q.id,JSON.stringify({[s.categories[0].id]:'Мадрид'})]);
   await finish({round:q.id});
   for(const i of participants){
    await asUser(users[i],'select public.set_manual_score($1,$2,$3,$4,0)',[q.id,users[i],s.categories[0].id,points]);
    await asUser(users[i],'select public.confirm_manual_scores($1,1)',[q.id]);
   }
  }
  return snap(participants[0]);
 }
 const first=await complete([0,1,2],5);const m1=first.room.match_id;
 assert.equal(first.room.status,'completed');assert.deepEqual(first.standings.map(p=>p.points),[15,15,15]);
 const outsider=crypto.randomUUID();await db.query('insert into auth.users values($1,true)',[outsider]);
 await assert.rejects(asUser(outsider,'select public.play_again($1,$2)',[f.room,m1]),/MEMBERSHIP_REQUIRED/);
 await assert.rejects(asUser(outsider,'select public.get_match($1,$2)',[f.code,m1]),/MEMBERSHIP_REQUIRED/);
 assert.equal((await replay(1,m1))[0].code,f.code);
 let waiting=await snap(1);const m2=waiting.room.match_id;
 assert.notEqual(m2,m1);assert.equal(waiting.room.id,f.room);assert.equal(waiting.room.code,f.code);assert.equal(waiting.room.host_id,users[1]);
 assert.equal(waiting.room.game_phase,'waiting');assert.equal(waiting.room.current_round,0);assert.equal(waiting.rounds.length,0);assert.equal(waiting.standings.length,0);
 assert.deepEqual((await db.query('select user_id,is_ready from public.players where room_id=$1',[f.room])).rows,[{user_id:users[1],is_ready:false}]);
 // A player who did not opt in remains on their old results, without current membership.
 assert.equal((await snap(0)).room.match_id,m1);
 await assert.rejects(asUser(users[0],'select public.set_ready($1,true)',[f.room]),/MEMBERSHIP_REQUIRED/);
 await assert.rejects(asUser(users[0],"select public.join_room($1,'Мартин')",[f.code]),/PLAY_AGAIN_REQUIRED/);
 await asUser(users[1],'select public.set_ready($1,true)',[f.room]);await replay(1,m1);
 assert.equal((await db.query('select is_ready from public.players where room_id=$1',[f.room])).rows[0].is_ready,true);
 assert.equal((await snap(1)).room.status,'waiting'); // one ready player never starts alone
 await asUser(users[1],"select public.update_room($1,3,30,'timed',3,array['Растение','Предмет'])",[f.room]);
 assert.equal((await db.query('select is_ready from public.players where room_id=$1',[f.room])).rows[0].is_ready,false);
 assert.deepEqual((await history(0,m1)).categories.map(c=>c.name),['Град']);
 await Promise.all([replay(0,m1),replay(0,m1)]);
 assert.equal((await db.query('select count(*)::int n from public.players where room_id=$1',[f.room])).rows[0].n,2);
 await asUser(users[1],'select public.set_ready($1,true)',[f.room]);assert.equal((await snap(1)).room.status,'waiting');
 await asUser(users[0],'select public.set_ready($1,true)',[f.room]);assert.equal((await snap(1)).room.game_phase,'roulette');
 assert.equal((await snap(1)).rounds.length,1);
 const participants=(await db.query('select user_id from private.round_participants where round_id=$1 order by user_id',[(await snap(1)).rounds[0].id])).rows.map(p=>p.user_id);
 assert.deepEqual(participants,users.slice(0,2));
 await assert.rejects(replay(2,m1),/GAME_STARTED/);
 await replay(0,m1);assert.equal((await snap(0)).room.match_id,m2); // retry cannot create another game
 // The old letter and round number can recur, totals start from zero.
 const second=await complete([0,1],10);assert.deepEqual(second.standings.map(p=>p.points),[30,30]);
 assert.equal(second.categories.length,2);assert.equal(second.rounds.length,3);
 assert.deepEqual((await history(0,m1)).standings.map(p=>p.points),[15,15,15]);
 await assert.rejects(history(2,m2),/MEMBERSHIP_REQUIRED/);
 const list=(await asUser(users[0],'select public.list_completed_games() g'))[0].g;
 assert.equal(list.length,2);assert.deepEqual(new Set(list.map(g=>g.match_id)),new Set([m1,m2]));assert.ok(list.every(g=>g.code===f.code));
 await replay(0,m2);await replay(1,m2);
 await assert.rejects(replay(2,m1),/MATCH_CHANGED/);
 for(const i of [0,1])await asUser(users[i],'select public.set_ready($1,true)',[f.room]);
 const third=await complete([0,1],20);assert.deepEqual(third.standings.map(p=>p.points),[60,60]);
 assert.equal((await db.query('select count(*)::int n from public.rounds where room_id=$1',[f.room])).rows[0].n,9);
 assert.equal((await asUser(users[0],'select public.list_completed_games() g'))[0].g.length,3);
 assert.deepEqual((await history(0,m2)).standings.map(p=>p.points),[30,30]);
 assert.equal((await db.query('select count(*)::int n from private.validation_jobs')).rows[0].n,0);
 assert.equal((await db.query('select api_requests from private.validation_worker_state')).rows[0].api_requests,0);
 await replay(0,third.room.match_id);
 const reopened=(await snap(0)).room.match_id;
 await asUser(users[0],'select public.leave_room($1)',[f.room]);
 await replay(1,third.room.match_id);
 assert.equal((await snap(1)).room.match_id,reopened);
 assert.equal((await snap(1)).room.host_id,users[1]);
});

test('upgrade preserves completed AI history and pending jobs while a manual replay uses independent totals',async t=>{
 const h=await validationDatabase();t.after(()=>h.db.close());const {db,asUser,fixture,finish}=h;
 const f=await fixture(['Град']);
 for(let n=1;n<=3;n++){
  if(n>1)await db.query('select private.start_round($1,$2,clock_timestamp())',[f.room,n]);
  const q=(await db.query('select id from public.rounds where room_id=$1 and round_number=$2',[f.room,n])).rows[0];
  await db.query("update public.rounds set status='active',letter=$2 where id=$1",[q.id,['М','К','А'][n-1]]);
  await finish({round:q.id});
 }
 await db.query("update public.rooms set status='completed',game_phase='completed',next_transition_at=null where id=$1",[f.room]);
 for(const file of ['202701010001_manual_validation.sql','202701020001_replay_and_self_scoring.sql'])await db.exec(await readFile(`supabase/migrations/${file}`,'utf8'));
 const old=(await asUser(users[0],'select public.get_game($1) g',[f.code]))[0].g;
 assert.equal(old.room.validation_mode,'ai');assert.equal(old.validation.final,false);
 assert.equal((await db.query('select count(*)::int n from private.validation_jobs')).rows[0].n,3);
 await asUser(users[0],'select public.play_again($1,$2)',[f.room,old.room.match_id]);
 for(let n=0;n<3;n++){await h.unlock();await processOneJob(h.rpc,{model:'gemini-3.5-flash-lite',validate:async()=>assert.fail('empty AI answers need no API')});}
 const history=(await asUser(users[0],'select public.get_match($1,$2) g',[f.code,old.room.match_id]))[0].g;
 assert.equal(history.validation.final,true);assert.deepEqual(history.standings.map(s=>s.points),[0,0,0]);
 const current=(await asUser(users[0],'select public.get_game($1) g',[f.code]))[0].g;
 assert.equal(current.room.validation_mode,'manual');assert.equal(current.room.status,'waiting');assert.deepEqual(current.standings,[]);assert.deepEqual(current.rounds,[]);
 assert.equal((await db.query('select api_requests from private.validation_worker_state')).rows[0].api_requests,0);
});
