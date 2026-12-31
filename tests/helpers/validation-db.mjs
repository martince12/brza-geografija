import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
export const users = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
export async function validationDatabase(upgrade = true) {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users(id uuid primary key,is_anonymous boolean);
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
      create schema realtime; create table realtime.messages(extension text); alter table realtime.messages enable row level security;
      create function realtime.topic() returns text language sql as $$select ''::text$$; create publication supabase_realtime;`);
    for (const file of ['202612280001_multiplayer_lobby.sql','202612290001_game_engine.sql','202612300001_validation_scoring.sql']) {
      await db.exec((await readFile('supabase/migrations/'+file,'utf8')).replace(/^\uFEFF/,''));
    }
    if (upgrade) await db.exec(await readFile('supabase/migrations/202612310001_validation_reliability.sql','utf8'));
    for (const id of users) await db.query('insert into auth.users values($1,true)',[id]);
  } catch(error) { await db.close(); throw error; }
  const asUser = (uid,query,params=[]) => db.transaction(async tx=>{
    await tx.exec('set local role authenticated'); await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[uid]);
    return (await tx.query(query,params)).rows;
  });
  const rpc = (name,args) => db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    const keys=Object.keys(args); const values=keys.map(k=>k==='p_results'?JSON.stringify(args[k]):args[k]);
    return (await tx.query(`select public.${name}(${keys.map((k,i)=>`${k} => $${i+1}`).join(',')}) as value`,values)).rows[0].value;
  });
  async function fixture(categories=['Град','Река','Држава','Животно']) {
    const room=crypto.randomUUID();
    const [{code}]=await asUser(users[0],"select public.create_room($1,'Мартин',3,30,'stop',3,$2) as code",[room,categories]);
    for(let i=1;i<3;i++)await asUser(users[i],'select public.join_room($1,$2)',[code,['Мартин','Ана','Бојан'][i]]);
    for(const uid of users)await asUser(uid,'select public.set_ready($1,true)',[room]);
    const round=(await db.query('select id from public.rounds where room_id=$1',[room])).rows[0].id;
    await db.query("update public.rounds set starts_at=clock_timestamp()-interval '1 second',ends_at=clock_timestamp()+interval '29 seconds',letter='М',status='active' where id=$1",[round]);
    await db.query("update public.rooms set game_phase='active',next_transition_at=clock_timestamp()+interval '29 seconds' where id=$1",[room]);
    const cats=(await db.query('select id,name from public.categories where room_id=$1 order by display_order',[room])).rows;
    return {room,code,round,cats};
  }
  async function save(f,index,values) {
    const answers=Object.fromEntries(values.map((v,i)=>[f.cats[i].id,v]));
    return asUser(users[index],'select public.save_answers($1,0,$2::jsonb,false)',[f.round,JSON.stringify(answers)]);
  }
  const finish=f=>db.query("select private.finish_round($1,clock_timestamp(),'timeout')",[f.round]);
  const unlock=()=>db.exec("update private.validation_worker_state set next_claim_at=clock_timestamp()-interval '1 second'");
  return {db,asUser,rpc,fixture,save,finish,unlock};
}
