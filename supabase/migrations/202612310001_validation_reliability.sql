-- Phase 4.1: additive hosted upgrade. No quota reset, job retry or scheduling side effects.
begin;
-- A completed game remains readable by its participants after the last member leaves.
alter table public.rooms drop constraint rooms_check;
alter table public.rooms add constraint rooms_check check(status='completed' or (status='closed' and host_id is null) or (status in ('waiting','playing') and host_id is not null));
alter table private.validation_jobs add column staged_results jsonb, add column staged_model text;
alter table private.validation_request_budget add column tokens integer not null default 72192 check(tokens between 1 and 73728);
-- Existing reservations retain their conservative value; existing counters are untouched.
alter table private.validation_worker_state drop constraint validation_worker_state_tpm_limit_check;
alter table private.validation_worker_state add check(tpm_limit between 1024 and 250000);
drop function public.reserve_validation_request(uuid,uuid);
create or replace function public.claim_validation_job() returns jsonb
language plpgsql security definer set search_path='' as $$
declare s private.validation_worker_state; j private.validation_jobs; v_token uuid:=gen_random_uuid();
begin
  select * into s from private.validation_worker_state where id for update;
  if s.next_claim_at>clock_timestamp() or (select count(*) from private.validation_jobs where status='processing' and lease_until>clock_timestamp())>=2 then return null; end if;
  -- A worker that dies on its last attempt cannot leave a permanently leased job.
  update private.validation_jobs set status='failed',last_error='INTERRUPTED',lease_token=null,lease_until=null
    where status='processing' and lease_until<=clock_timestamp() and attempts>=5;
  select * into j from private.validation_jobs
    where attempts<5 and ((status in ('pending','retry') and next_attempt_at<=clock_timestamp()) or (status='processing' and lease_until<=clock_timestamp()))
    order by next_attempt_at,created_at for update skip locked limit 1;
  if not found then return null; end if;
  update private.validation_jobs set status='processing',attempts=attempts+1,lease_token=v_token,lease_until=clock_timestamp()+interval '120 seconds' where round_id=j.round_id;
  update public.rounds set validation_status='processing' where id=j.round_id;
  -- Trusted dataset entries win over expiring AI cache entries.
  update private.answer_results a set valid=k.valid,source=case when k.source='dataset' then 'dataset' else 'cache' end
  from (select distinct on (r.id) r.id,k.valid,k.source from private.answer_results r join private.validation_knowledge k
    on k.category_key=r.category_key and k.normalized_answer=r.normalized_answer and k.rule_version=j.rule_version
    where j.staged_results is null and r.round_id=j.round_id and r.valid is null and (k.expires_at is null or k.expires_at>clock_timestamp())
    order by r.id,(k.source='dataset') desc,k.created_at desc) k where a.id=k.id;
  return jsonb_build_object('round_id',j.round_id,'token',v_token,'letter',(select letter from public.rounds where id=j.round_id),
    'staged_results',j.staged_results,'staged_model',j.staged_model,'rule_version',j.rule_version,'items',private.validation_requests(j.round_id));
end; $$;
create or replace function public.reserve_validation_request(p_round uuid,p_token uuid,p_tokens integer default 72192) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s private.validation_worker_state; d date:=(clock_timestamp() at time zone 'America/Los_Angeles')::date;
  n integer; used_tokens bigint; retry_at timestamptz; reason text:='QUOTA_WAIT';
begin
  if p_tokens is null or p_tokens<1 or p_tokens>73728 then raise exception 'INVALID_BUDGET'; end if;
  select * into s from private.validation_worker_state where id for update;
  if p_tokens>s.tpm_limit then raise exception 'INVALID_BUDGET'; end if;
  if not exists(select 1 from private.validation_jobs where round_id=p_round and lease_token=p_token and status='processing' and lease_until>clock_timestamp()) then raise exception 'STALE_LEASE'; end if;
  if s.api_day is distinct from d then update private.validation_worker_state set api_day=d,api_requests=0 where id; s.api_requests:=0; end if;
  if exists(select 1 from private.validation_request_budget where token=p_token) then return jsonb_build_object('allowed',true); end if;
  delete from private.validation_request_budget where reserved_at<=clock_timestamp()-interval '60 seconds';
  select count(*),coalesce(sum(tokens),0) into n,used_tokens from private.validation_request_budget;
  if s.api_requests>=s.daily_limit then
    retry_at:=((d+1)::timestamp at time zone 'America/Los_Angeles')+interval '5 seconds';
  elsif s.api_retry_at>clock_timestamp() then retry_at:=s.api_retry_at;
  elsif n>=s.rpm_limit or used_tokens+p_tokens>s.tpm_limit then
    select min(reserved_at)+interval '61 seconds' into retry_at from private.validation_request_budget;
  end if;
  if retry_at is not null then
    return jsonb_build_object('allowed',false,'code',reason,'retry_seconds',greatest(1,ceil(extract(epoch from retry_at-clock_timestamp()))::integer));
  end if;
  insert into private.validation_request_budget(token,tokens) values(p_token,p_tokens);
  update private.validation_worker_state set api_requests=api_requests+1 where id;
  return jsonb_build_object('allowed',true);
end; $$;
create function public.stage_validation_result(p_round uuid,p_token uuid,p_results jsonb,p_model text) returns void
language plpgsql security definer set search_path='' as $$
declare requested jsonb;
begin
  perform 1 from private.validation_jobs where round_id=p_round and status='processing' and lease_token=p_token and lease_until>clock_timestamp() for update;
  if not found then raise exception 'STALE_LEASE'; end if;
  requested:=private.validation_requests(p_round);
  if p_results is null or jsonb_typeof(p_results)<>'array' then raise exception 'INVALID_RESULTS'; end if;
  if jsonb_array_length(p_results)<>jsonb_array_length(requested) or exists(
    select 1 from jsonb_array_elements(p_results) x where jsonb_typeof(x)<>'object'
      or jsonb_typeof(x->'id') is distinct from 'string' or jsonb_typeof(x->'valid') is distinct from 'boolean'
      or (x-'id'-'valid')<>'{}'::jsonb
      or not exists(select 1 from jsonb_array_elements(requested) r where r->>'id'=x->>'id'))
    or (select count(distinct x->>'id') from jsonb_array_elements(p_results) x)<>jsonb_array_length(requested)
  then raise exception 'INVALID_RESULTS'; end if;
  if jsonb_array_length(requested)>0 and (p_model is null or p_model !~ '^gemini-[a-zA-Z0-9._-]+$' or length(p_model)>100) then raise exception 'INVALID_MODEL'; end if;

  update private.validation_jobs set staged_results=p_results,staged_model=p_model where round_id=p_round;
end; $$;
create or replace function public.fail_validation_job(p_round uuid,p_token uuid,p_error text,p_retry_seconds integer default 60) returns void
language plpgsql security definer set search_path='' as $$
declare j private.validation_jobs; delay integer; quota_wait boolean; failures integer;
begin
  perform 1 from private.validation_worker_state where id for update;
  select * into j from private.validation_jobs where round_id=p_round for update;
  if not found or j.status<>'processing' or j.lease_token is distinct from p_token then return; end if;
  -- Only allow safe categorical error codes; never persist upstream bodies/keys.
  if p_error not in ('RATE_LIMIT','QUOTA_WAIT','QUOTA','TIMEOUT','MODEL_UNAVAILABLE','CONFIGURATION','MALFORMED_RESPONSE','API_ERROR','INTERRUPTED','WORKER_ERROR') then p_error:='WORKER_ERROR'; end if;
  quota_wait:=p_error in ('RATE_LIMIT','QUOTA_WAIT','QUOTA');
  delay:=greatest(60*power(2,j.attempts-1)::integer,least(greatest(coalesce(p_retry_seconds,60),60),90000));
  if p_error='RATE_LIMIT' then
    update private.validation_worker_state set quota_failures=least(quota_failures+1,6) where id returning quota_failures into failures;
    delay:=greatest(delay,least(86400,3600*power(2,failures-1)::integer));
  end if;
  update private.validation_jobs set status=case when p_error in ('CONFIGURATION','MODEL_UNAVAILABLE','MALFORMED_RESPONSE') or (not quota_wait and attempts>=5) then 'failed' else 'retry' end,
    attempts=case when quota_wait then greatest(0,attempts-1) else attempts end,
    last_error=p_error,next_attempt_at=clock_timestamp()+make_interval(secs=>delay),lease_token=null,lease_until=null where round_id=p_round;
  update public.rounds set validation_status='pending' where id=p_round;
  update private.validation_worker_state set lease_token=null,lease_until=null,
    api_retry_at=case when p_error in ('RATE_LIMIT','MODEL_UNAVAILABLE','CONFIGURATION') then greatest(api_retry_at,clock_timestamp()+make_interval(secs=>delay)) else api_retry_at end
    where id;
end; $$;
create or replace function public.complete_validation_job(p_round uuid,p_token uuid,p_results jsonb,p_model text) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.validation_jobs; v_room uuid; requested jsonb;
begin
  -- Lock order: global worker, room, job; game engine never waits on worker locks.
  perform 1 from private.validation_worker_state where id for update;
  select room_id into v_room from public.rounds where id=p_round;
  perform 1 from public.rooms where id=v_room for update;
  select * into j from private.validation_jobs where round_id=p_round for update;
  if not found then raise exception 'STALE_LEASE'; end if;
  if j.status='completed' then return false; end if;
  if j.status<>'processing' or j.lease_token is distinct from p_token or j.lease_until<=clock_timestamp() then raise exception 'STALE_LEASE'; end if;
  requested:=private.validation_requests(p_round);
  if p_results is null or jsonb_typeof(p_results)<>'array' then raise exception 'INVALID_RESULTS'; end if;
  if jsonb_array_length(p_results)<>jsonb_array_length(requested) or exists(
    select 1 from jsonb_array_elements(p_results) x where jsonb_typeof(x)<>'object'
      or jsonb_typeof(x->'id') is distinct from 'string' or jsonb_typeof(x->'valid') is distinct from 'boolean'
      or (x-'id'-'valid')<>'{}'::jsonb
      or not exists(select 1 from jsonb_array_elements(requested) r where r->>'id'=x->>'id'))
    or (select count(distinct x->>'id') from jsonb_array_elements(p_results) x)<>jsonb_array_length(requested)
  then raise exception 'INVALID_RESULTS'; end if;
  if jsonb_array_length(requested)>0 and (p_model is null or p_model !~ '^gemini-[a-zA-Z0-9._-]+$' or length(p_model)>100) then raise exception 'INVALID_MODEL'; end if;
  update private.answer_results a set valid=(v->>'valid')::boolean,source='gemini'
    from jsonb_array_elements(requested) r join jsonb_array_elements(p_results) v on r->>'id'=v->>'id'
    where a.round_id=p_round and a.valid is null and a.category_key=r->>'category' and a.normalized_answer=r->>'answer';
  insert into private.validation_knowledge(category_key,normalized_answer,rule_version,valid,source,provenance,expires_at)
    select distinct category_key,normalized_answer,j.rule_version,valid,'ai',p_model,
      statement_timestamp()+case when valid then interval '30 days' else interval '1 hour' end
    from private.answer_results where round_id=p_round and source='gemini'
    on conflict(category_key,normalized_answer,rule_version,source) do update set valid=excluded.valid,provenance=excluded.provenance,created_at=clock_timestamp(),expires_at=excluded.expires_at;
  if exists(select 1 from private.answer_results where round_id=p_round and valid is null) then raise exception 'INCOMPLETE_VALIDATION'; end if;
  -- Scoring depends only on accepted booleans and exact normalized strings.
  update private.answer_results a set points=case when not a.valid then 0
    when (select count(*) from private.answer_results b where b.round_id=p_round and b.category_id=a.category_id and b.valid)=1 then 20
    when (select count(*) from private.answer_results b where b.round_id=p_round and b.category_id=a.category_id and b.valid and b.normalized_answer=a.normalized_answer)>1 then 5
    else 10 end where a.round_id=p_round;
  insert into private.round_scores(round_id,user_id,points)
    select round_id,user_id,sum(points)::integer from private.answer_results where round_id=p_round group by round_id,user_id
    on conflict(round_id,user_id) do update set points=excluded.points;
  insert into private.player_scores(room_id,user_id,nickname,points)
    select v_room,s.user_id,max(p.nickname),sum(s.points)::integer from private.round_scores s join public.rounds q on q.id=s.round_id
      join private.round_participants p on p.round_id=q.id and p.user_id=s.user_id where q.room_id=v_room group by s.user_id
    on conflict(room_id,user_id) do update set nickname=excluded.nickname,points=excluded.points;
  update private.validation_jobs set status='completed',completed_at=clock_timestamp(),last_error=null,lease_token=null,lease_until=null where round_id=p_round;
  update public.rounds set validation_status='completed',scoring_status='completed' where id=p_round;
  update public.round_answers set validation_status='completed',scoring_status='completed' where round_id=p_round;
  update public.rooms set updated_at=clock_timestamp() where id=v_room;
  update private.validation_worker_state set lease_token=null,lease_until=null,
    quota_failures=case when jsonb_array_length(p_results)>0 then 0 else quota_failures end
    where id;
  return true;
end; $$;
create or replace function public.get_game(p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_result jsonb; v_final boolean;
begin
  select * into v_room from public.rooms where code=upper(btrim(p_code)) for update;
  if auth.uid() is null or not found or not (private.is_member(v_room.id) or (v_room.status='completed' and exists(select 1 from private.round_participants p join public.rounds q on q.id=p.round_id where q.room_id=v_room.id and p.user_id=auth.uid()))) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  perform private.advance_game(v_room.id);
  select * into v_room from public.rooms where id=v_room.id;
  v_final:=v_room.status='completed' and (select count(*) from public.rounds where room_id=v_room.id and scoring_status='completed')=v_room.rounds_count;
  select jsonb_build_object('server_now',clock_timestamp(),'room',to_jsonb(v_room),
    'categories',(select coalesce(jsonb_agg(c order by c.display_order),'[]'::jsonb) from public.categories c where c.room_id=v_room.id),
    'rounds',(select coalesce(jsonb_agg(q order by q.round_number),'[]'::jsonb) from public.rounds q where q.room_id=v_room.id),
    'answers',(select coalesce(jsonb_agg(a),'[]'::jsonb) from public.round_answers a join public.rounds q on q.id=a.round_id where q.room_id=v_room.id and a.user_id=auth.uid()),
    'results',(select coalesce(jsonb_agg(jsonb_build_object('round_id',a.round_id,'category_id',a.category_id,'valid',a.valid,'points',a.points)),'[]'::jsonb)
      from private.answer_results a join public.rounds q on q.id=a.round_id where q.room_id=v_room.id and a.user_id=auth.uid() and q.scoring_status='completed'),
    'validation',jsonb_build_object('final',v_final,'completed',(select count(*) from public.rounds where room_id=v_room.id and scoring_status='completed'),
      'state',case when v_final then 'completed' when exists(select 1 from private.validation_jobs j join public.rounds q on q.id=j.round_id where q.room_id=v_room.id and j.status='failed') then 'failed' when exists(select 1 from private.validation_jobs j join public.rounds q on q.id=j.round_id where q.room_id=v_room.id and j.status='retry') then 'delayed' else 'pending' end,
      'stalled',exists(select 1 from private.validation_jobs j join public.rounds q on q.id=j.round_id where q.room_id=v_room.id and j.status='failed')),
    'standings',case when v_final then (select coalesce(jsonb_agg(x order by x.rank,x.nickname,x.user_id),'[]'::jsonb) from
      (select user_id,nickname,points,dense_rank() over(order by points desc) rank,user_id=auth.uid() is_me from private.player_scores where room_id=v_room.id) x) else '[]'::jsonb end)
  into v_result;
  return v_result;
end; $$;
create or replace function public.leave_room(p_room_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_next uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select * into v_room from public.rooms where id=p_room_id for update;
  if not found or not private.is_member(p_room_id) then return; end if;
  delete from public.players where room_id=p_room_id and user_id=auth.uid();
  select user_id into v_next from public.players where room_id=p_room_id order by joined_at,id limit 1;
  if v_next is null then update public.rooms set host_id=null,status=case when v_room.status='completed' then 'completed' else 'closed' end,next_transition_at=null where id=p_room_id;
  elsif v_room.host_id=auth.uid() then update public.rooms set host_id=v_next where id=p_room_id;
  end if;
  if v_room.status='waiting' then perform private.try_start_game(p_room_id); end if;
end; $$;
create function public.list_completed_games() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(x order by x.created_at desc),'[]'::jsonb) from (
    select r.code,r.created_at,r.rounds_count,
      (select count(*) from public.rounds q where q.room_id=r.id and q.scoring_status='completed') as validated_rounds
    from public.rooms r where r.status='completed' and auth.uid() is not null
      and exists(select 1 from private.round_participants p join public.rounds q on q.id=p.round_id where q.room_id=r.id and p.user_id=auth.uid())
    order by r.created_at desc limit 20
  ) x;
$$;
revoke all on function public.reserve_validation_request(uuid,uuid,integer),public.stage_validation_result(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.reserve_validation_request(uuid,uuid,integer),public.stage_validation_result(uuid,uuid,jsonb,text) to service_role;
revoke all on function public.list_completed_games() from public,anon;
grant execute on function public.list_completed_games() to authenticated;
notify pgrst, 'reload schema';
commit;
