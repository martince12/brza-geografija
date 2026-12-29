import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222', C='33333333-3333-4333-8333-333333333333';
const db = new PGlite();
const sql = (query,params=[]) => db.query(query,params);
async function asUser(user,query,params=[]) {
  return db.transaction(async tx => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[user]);
    return (await tx.query(query,params)).rows;
  });
}
async function fixture(mode='stop', rounds=3) {
  const id=crypto.randomUUID();
  const [{code}]=await asUser(A,"select public.create_room($1,'Ѓорѓи',$2,30,$3,3,array['Држава','Град']) as code",[id,rounds,mode]);
  await asUser(B,"select public.join_room($1,'Ана')",[code]);
  const categories=(await sql('select id from public.categories where room_id=$1 order by display_order',[id])).rows.map(c=>c.id);
  return {id,code,categories};
}
async function snapshot(user,code) {return (await asUser(user,'select public.get_game($1) as game',[code]))[0].game;}
async function ready(f) {await asUser(A,'select public.set_ready($1,true)',[f.id]);await asUser(B,'select public.set_ready($1,true)',[f.id]);}
async function activate(f) {
  await sql("update public.rounds set starts_at=clock_timestamp()-interval '1 second',ends_at=clock_timestamp()+interval '29 seconds' where room_id=$1 and status='roulette'",[f.id]);
  await sql("update public.rooms set next_transition_at=clock_timestamp()-interval '1 second' where id=$1",[f.id]);
  return snapshot(A,f.code);
}
const save=(user,round,revision,answers,stop=false)=>asUser(user,'select public.save_answers($1,$2,$3::jsonb,$4) as result',[round,revision,JSON.stringify(answers),stop]).then(rows=>rows[0].result);

test('Phase 3 PostgreSQL engine, RLS and retry invariants (local PGlite)',async t=>{
  await db.exec(`create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key,is_anonymous boolean);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
    create schema realtime; create table realtime.messages(extension text); alter table realtime.messages enable row level security;
    create function realtime.topic() returns text language sql as $$select ''::text$$; create publication supabase_realtime;`);
  await db.exec((await readFile('supabase/migrations/202612280001_multiplayer_lobby.sql','utf8')).replace(/^\uFEFF/,''));
  await db.exec((await readFile('supabase/migrations/202612290001_game_engine.sql','utf8')).replace(/^\uFEFF/,''));
  await sql('insert into auth.users(id,is_anonymous) values($1,true),($2,true),($3,true)',[A,B,C]);
  try {
    await t.test('only self can ready; settings reset readiness; atomic automatic start and hidden letter',async()=>{
      const f=await fixture();
      await assert.rejects(asUser(C,'select public.set_ready($1,true)',[f.id]),/MEMBERSHIP_REQUIRED/);
      await asUser(A,'select public.set_ready($1,true)',[f.id]);
      assert.equal((await snapshot(A,f.code)).room.status,'waiting');
      await asUser(A,"select public.update_room($1,3,30,'stop',3,array['Држава','Град'])",[f.id]);
      assert.equal((await sql('select is_ready from public.players where room_id=$1 and user_id=$2',[f.id,A])).rows[0].is_ready,false);
      await Promise.all([asUser(A,'select public.set_ready($1,true)',[f.id]),asUser(B,'select public.set_ready($1,true)',[f.id]),asUser(B,'select public.set_ready($1,true)',[f.id])]);
      const g=await snapshot(A,f.code);assert.equal(g.room.game_phase,'roulette');assert.equal(g.rounds.length,1);assert.equal(g.rounds[0].letter,null);
      assert.equal((await asUser(A,'select letter from public.rounds where room_id=$1',[f.id]))[0].letter,null);
      assert.equal((await save(A,g.rounds[0].id,0,{})).error,'ROUND_CLOSED');
      await assert.rejects(asUser(C,"select public.join_room($1,'Марко')",[f.code]),/GAME_STARTED/);
      await assert.rejects(asUser(A,"select public.update_room($1,3,30,'stop',3,array['Река'])",[f.id]),/GAME_STARTED/);
    });
    await t.test('answers stay private, CAS rejects stale tabs, identical retries are safe, STOP persists latest draft',async()=>{
      const f=await fixture();await ready(f);const g=await activate(f);const r=g.rounds[0];
      const first={[f.categories[0]]:'Македонија'},latest={...first,[f.categories[1]]:'Скопје'};
      assert.equal((await save(A,r.id,0,first)).revision,1);
      assert.equal((await save(A,r.id,0,first)).revision,1);
      assert.equal((await save(A,r.id,0,latest)).error,'REVISION_CONFLICT');
      assert.equal((await asUser(B,'select * from public.round_answers')).length,0);
      assert.equal((await snapshot(B,f.code)).answers.length,0);
      await assert.rejects(snapshot(C,f.code),/MEMBERSHIP_REQUIRED/);
      await assert.rejects(asUser(A,"update public.rounds set letter='Б'"),/permission denied/);
      await assert.rejects(asUser(A,"update public.rooms set next_transition_at=clock_timestamp()+interval '1 day'"),/permission denied/);
      await assert.rejects(asUser(A,"insert into public.round_answers(round_id,user_id) values($1,$2)",[r.id,B]),/permission denied/);
      await assert.rejects(save(A,r.id,1,{...latest,[f.categories[0]]:'a'.repeat(101)}),/INVALID_ANSWERS/);
      await assert.rejects(save(A,r.id,1,{[crypto.randomUUID()]:'test'}),/INVALID_ANSWERS/);
      await assert.rejects(save(A,r.id,1,{[f.categories[0]]:' ',[f.categories[1]]:'\t\n'},true),/STOP_INCOMPLETE/);
      await assert.rejects(save(A,r.id,1,{[f.categories[0]]:'\u00a0\u2003',[f.categories[1]]:'\ufeff'},true),/STOP_INCOMPLETE/);
      assert.equal((await save(A,r.id,1,latest,true)).ok,true);
      const ended=await snapshot(B,f.code);assert.equal(ended.room.game_phase,'intermission');assert.equal(ended.rounds[0].completion_reason,'stop');
      assert.equal(new Date(ended.rounds[0].intermission_ends_at)-new Date(ended.rounds[0].completed_at),15000);
      assert.equal((await snapshot(A,f.code)).answers[0].answers[f.categories[1]],'Скопје');
      assert.equal((await save(B,r.id,0,latest,true)).error,'ROUND_CLOSED');
      assert.equal((await save(A,r.id,1,first)).error,'ROUND_CLOSED');
    });
    await t.test('timed mode forbids STOP; authoritative expiry rejects writes and tick works without players online',async()=>{
      const f=await fixture('timed');await ready(f);const g=await activate(f);const r=g.rounds[0];
      const draft=Object.fromEntries(f.categories.map(c=>[c,'Одговор']));
      await assert.rejects(save(A,r.id,0,draft,true),/STOP_NOT_ALLOWED/);
      await sql("update public.rounds set starts_at=clock_timestamp()-interval '31 seconds',ends_at=clock_timestamp()-interval '1 second' where id=$1",[r.id]);
      await sql("update public.rooms set next_transition_at=clock_timestamp()-interval '1 second' where id=$1",[f.id]);
      assert.equal((await save(A,r.id,0,draft)).error,'ROUND_CLOSED');
      const ended=await snapshot(A,f.code);assert.equal(ended.rounds[0].completion_reason,'timeout');assert.equal(ended.answers.length,0);
      await assert.rejects(asUser(A,'select private.tick_games()'),/permission denied/);
      await sql('select private.tick_games()');
      assert.equal((await snapshot(A,f.code)).room.game_phase,'intermission');
    });
    await t.test('queued racing saves/STOP requests have one winner and initialization is idempotent',async()=>{
      const f=await fixture();await ready(f);const g=await activate(f);const r=g.rounds[0];
      const a=Object.fromEntries(f.categories.map(c=>[c,'Прв'])),b=Object.fromEntries(f.categories.map(c=>[c,'Втор']));
      const saves=await Promise.all([save(A,r.id,0,a),save(A,r.id,0,b)]);
      assert.equal(saves.filter(s=>s.ok).length,1);assert.equal(saves.filter(s=>s.error==='REVISION_CONFLICT').length,1);
      const stops=await Promise.all([save(A,r.id,1,a,true),save(B,r.id,0,b,true)]);
      assert.equal(stops.filter(s=>s.ok).length,1);assert.equal(stops.filter(s=>s.error==='ROUND_CLOSED').length,1);
    });
    await t.test('15-round history never repeats letters; overdue states catch up; completion needs no host',async()=>{
      const f=await fixture('timed',15);await ready(f);
      const letters=[];
      for(let i=1;i<=15;i++) {
        const g=await activate(f),r=g.rounds.at(-1);letters.push(r.letter);assert.equal(r.round_number,i);
        await sql("update public.rounds set starts_at=clock_timestamp()-interval '50 seconds',ends_at=clock_timestamp()-interval '20 seconds' where id=$1",[r.id]);
        await sql("update public.rooms set next_transition_at=clock_timestamp()-interval '20 seconds' where id=$1",[f.id]);
        // Use only the scheduler, not a browser or host RPC.
        await sql('select private.tick_games()');
        if(i<15) { // Catch-up may already activate the next round, so preserve its letter for inspection.
          const next=(await sql('select * from public.rounds where room_id=$1 and round_number=$2',[f.id,i+1])).rows[0];
          if(next.status==='active') {
            // The following iteration does not alter active rounds; it simply reads them.
            assert.ok(next.letter);
          }
        }
      }
      assert.equal(new Set(letters).size,15);
      const alphabet='А Б В Г Д Ѓ Е Ж З Ѕ И Ј К Л Љ М Н Њ О П Р С Т Ќ У Ф Х Ц Ч Џ Ш'.split(' ');
      assert.equal(letters.every(letter=>alphabet.includes(letter)),true);
      const final=await snapshot(A,f.code);assert.equal(final.room.status,'completed');assert.equal(final.rounds.length,15);
      assert.equal(final.rounds.every(r=>r.status==='completed'&&r.validation_status==='pending'&&r.scoring_status==='pending'),true);
      await sql('select private.tick_games()');assert.equal((await snapshot(A,f.code)).rounds.length,15);
    });
  } finally {await db.close();}
});
