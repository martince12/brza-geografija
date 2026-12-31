-- Phase 4. Apply after Phase 3; earlier migrations are intentionally unchanged.
begin;

-- Rule mk-v1: NFC, case-insensitive, collapsed Unicode whitespace. No spelling
-- repair, transliteration, punctuation removal or semantic equivalence.
create function private.normalize_answer(p_text text) returns text
language sql immutable set search_path='' as $$
  select lower(btrim(regexp_replace(normalize(coalesce(p_text,''), NFC),
    U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g')));
$$;
create function private.basic_answer_valid(p_answer text,p_letter text) returns boolean
language sql immutable set search_path='' as $$
  select p_answer<>'' and left(p_answer,1)=lower(p_letter)
    and p_answer ~ '^[абвгдѓежзѕијклљмнњопрстќуфхцчџш]+([ ''’-][абвгдѓежзѕијклљмнњопрстќуфхцчџш]+)*$';
$$;

create table private.round_participants (
  round_id uuid references public.rounds(id) on delete cascade,
  user_id uuid references auth.users(id) on delete restrict,
  nickname text not null,
  primary key(round_id,user_id)
);
create table private.validation_jobs (
  round_id uuid primary key references public.rounds(id) on delete cascade,
  status text not null default 'pending' check(status in ('pending','processing','retry','completed','failed')),
  rule_version text not null default 'mk-v1' check(rule_version='mk-v1'),
  attempts integer not null default 0 check(attempts between 0 and 5),
  next_attempt_at timestamptz not null default clock_timestamp(),
  lease_token uuid, lease_until timestamptz,
  last_error text, created_at timestamptz not null default clock_timestamp(), completed_at timestamptz
);
create index validation_jobs_due on private.validation_jobs(next_attempt_at) where status in ('pending','retry','processing');
create table private.answer_results (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.rounds(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete restrict,
  category_id uuid not null references public.categories(id) on delete restrict,
  category_key text not null,
  normalized_answer text not null,
  valid boolean,
  source text check(source in ('deterministic','dataset','cache','gemini')),
  points integer check(points in (0,5,10,20)),
  unique(round_id,user_id,category_id)
);
create index answer_results_round on private.answer_results(round_id);
create table private.round_scores (
  round_id uuid references public.rounds(id) on delete cascade,
  user_id uuid references auth.users(id) on delete restrict,
  points integer not null check(points>=0), primary key(round_id,user_id)
);
create table private.player_scores (
  room_id uuid references public.rooms(id) on delete cascade,
  user_id uuid references auth.users(id) on delete restrict,
  nickname text not null, points integer not null check(points>=0), primary key(room_id,user_id)
);
create table private.validation_knowledge (
  category_key text not null, normalized_answer text not null,
  rule_version text not null default 'mk-v1', valid boolean not null,
  source text not null check(source in ('dataset','ai')),
  provenance text not null, created_at timestamptz not null default clock_timestamp(), expires_at timestamptz,
  primary key(category_key,normalized_answer,rule_version,source),
  check(source<>'ai' or expires_at is not null)
);
-- Global lease and persistent, bounded Free Tier generation budgets.
create table private.validation_worker_state (
  id boolean primary key default true check(id),
  lease_until timestamptz, lease_token uuid,
  next_claim_at timestamptz not null default clock_timestamp(),
  api_day date, api_requests integer not null default 0,
  daily_limit integer not null default 20 check(daily_limit between 1 and 20),
  rpm_limit integer not null default 5 check(rpm_limit between 1 and 5),
  tpm_limit integer not null default 250000 check(tpm_limit between 72192 and 250000),
  api_retry_at timestamptz,
  quota_failures integer not null default 0
);
insert into private.validation_worker_state(id) values(true);
-- Only the last minute is needed. A reservation includes worst-case input/output.
create table private.validation_request_budget (
  token uuid primary key, reserved_at timestamptz not null default clock_timestamp()
);
revoke all on private.validation_request_budget from public,anon,authenticated;
alter table private.validation_request_budget enable row level security;

-- None of these tables is in the exposed schema or Realtime publication.
revoke all on private.round_participants,private.validation_jobs,private.answer_results,private.round_scores,private.player_scores,private.validation_knowledge,private.validation_worker_state from public,anon,authenticated;
alter table private.round_participants enable row level security;
alter table private.validation_jobs enable row level security;
alter table private.answer_results enable row level security;
alter table private.round_scores enable row level security;
alter table private.player_scores enable row level security;
alter table private.validation_knowledge enable row level security;
alter table private.validation_worker_state enable row level security;

create function private.capture_round_players() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into private.round_participants(round_id,user_id,nickname)
    select new.id,user_id,nickname from public.players where room_id=new.room_id;
  return new;
end; $$;
create trigger capture_round_players after insert on public.rounds for each row execute function private.capture_round_players();

create function private.enqueue_validation(p_round uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  insert into private.validation_jobs(round_id) select id from public.rounds where id=p_round and status='completed' on conflict do nothing;
  if not found then return; end if;
  insert into private.answer_results(round_id,user_id,category_id,category_key,normalized_answer,valid,source)
  select q.id,p.user_id,c.id,private.normalize_answer(c.name),n.answer,
    case when private.basic_answer_valid(n.answer,q.letter) then null else false end,
    case when private.basic_answer_valid(n.answer,q.letter) then null else 'deterministic' end
  from public.rounds q join private.round_participants p on p.round_id=q.id
    join public.categories c on c.room_id=q.room_id
    left join public.round_answers a on a.round_id=q.id and a.user_id=p.user_id
    cross join lateral (select private.normalize_answer(a.answers->>c.id::text) as answer) n
  where q.id=p_round;
end; $$;
create function private.on_round_completed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='completed' and old.status is distinct from new.status then perform private.enqueue_validation(new.id); end if;
  return new;
end; $$;
create trigger enqueue_completed_round after update of status on public.rounds for each row execute function private.on_round_completed();

-- Backfill existing rounds. Departed players with saved answers are retained;
-- older unsaved/departed identities cannot be reconstructed from Phase 3.
insert into private.round_participants(round_id,user_id,nickname)
select q.id,p.user_id,p.nickname from public.rounds q join public.players p on p.room_id=q.room_id on conflict do nothing;
insert into private.round_participants(round_id,user_id,nickname)
select a.round_id,a.user_id,'Поранешен играч' from public.round_answers a on conflict do nothing;
do $$ declare r record; begin for r in select id from public.rounds where status='completed' loop perform private.enqueue_validation(r.id); end loop; end $$;

-- Returns unresolved unique category/answer pairs, with opaque IDs unrelated to
-- player identities. Recomputed only within the fenced job transaction.
create function private.validation_requests(p_round uuid) returns jsonb
language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',g.id,'category',g.category_key,'answer',g.normalized_answer) order by g.id),'[]'::jsonb)
  from (select min(id::text) id,category_key,normalized_answer from private.answer_results
    where round_id=p_round and valid is null group by category_key,normalized_answer) g;
$$;

create function public.claim_validation_job() returns jsonb
language plpgsql security definer set search_path='' as $$
declare s private.validation_worker_state; j private.validation_jobs; v_token uuid:=gen_random_uuid();
begin
  select * into s from private.validation_worker_state where id for update;
  if s.next_claim_at>clock_timestamp() or s.lease_until>clock_timestamp() then return null; end if;
  -- A worker that dies on its last attempt cannot leave a permanently leased job.
  update private.validation_jobs set status='failed',last_error='INTERRUPTED',lease_token=null,lease_until=null
    where status='processing' and lease_until<=clock_timestamp() and attempts>=5;
  select * into j from private.validation_jobs
    where attempts<5 and ((status in ('pending','retry') and next_attempt_at<=clock_timestamp()) or (status='processing' and lease_until<=clock_timestamp()))
    order by next_attempt_at,created_at for update skip locked limit 1;
  if not found then return null; end if;
  update private.validation_jobs set status='processing',attempts=attempts+1,lease_token=v_token,lease_until=clock_timestamp()+interval '120 seconds' where round_id=j.round_id;
  update private.validation_worker_state set lease_token=v_token,lease_until=clock_timestamp()+interval '120 seconds' where id;
  update public.rounds set validation_status='processing' where id=j.round_id;
  -- Trusted dataset entries win over expiring AI cache entries.
  update private.answer_results a set valid=k.valid,source=case when k.source='dataset' then 'dataset' else 'cache' end
  from (select distinct on (r.id) r.id,k.valid,k.source from private.answer_results r join private.validation_knowledge k
    on k.category_key=r.category_key and k.normalized_answer=r.normalized_answer and k.rule_version=j.rule_version
    where r.round_id=j.round_id and r.valid is null and (k.expires_at is null or k.expires_at>clock_timestamp())
    order by r.id,(k.source='dataset') desc,k.created_at desc) k where a.id=k.id;
  return jsonb_build_object('round_id',j.round_id,'token',v_token,'letter',(select letter from public.rounds where id=j.round_id),
    'rule_version',j.rule_version,'items',private.validation_requests(j.round_id));
end; $$;

create function public.reserve_validation_request(p_round uuid,p_token uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s private.validation_worker_state; d date:=(clock_timestamp() at time zone 'America/Los_Angeles')::date;
  n integer; retry_at timestamptz; reason text:='QUOTA_WAIT';
begin
  select * into s from private.validation_worker_state where id for update;
  if not exists(select 1 from private.validation_jobs where round_id=p_round and lease_token=p_token and status='processing' and lease_until>clock_timestamp()) then raise exception 'STALE_LEASE'; end if;
  if s.api_day is distinct from d then update private.validation_worker_state set api_day=d,api_requests=0 where id; s.api_requests:=0; end if;
  if exists(select 1 from private.validation_request_budget where token=p_token) then return jsonb_build_object('allowed',true); end if;
  delete from private.validation_request_budget where reserved_at<=clock_timestamp()-interval '60 seconds';
  select count(*) into n from private.validation_request_budget;
  if s.api_requests>=s.daily_limit then
    retry_at:=((d+1)::timestamp at time zone 'America/Los_Angeles')+interval '5 seconds';
  elsif s.api_retry_at>clock_timestamp() then retry_at:=s.api_retry_at;
  elsif n>=s.rpm_limit or (n+1)*72192>s.tpm_limit then
    select min(reserved_at)+interval '61 seconds' into retry_at from private.validation_request_budget;
  end if;
  if retry_at is not null then
    return jsonb_build_object('allowed',false,'code',reason,'retry_seconds',greatest(1,ceil(extract(epoch from retry_at-clock_timestamp()))::integer));
  end if;
  insert into private.validation_request_budget(token) values(p_token);
  update private.validation_worker_state set api_requests=api_requests+1 where id;
  return jsonb_build_object('allowed',true);
end; $$;

create function public.fail_validation_job(p_round uuid,p_token uuid,p_error text,p_retry_seconds integer default 60) returns void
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
  update private.validation_jobs set status=case when not quota_wait and attempts>=5 then 'failed' else 'retry' end,
    attempts=case when quota_wait then greatest(0,attempts-1) else attempts end,
    last_error=p_error,next_attempt_at=clock_timestamp()+make_interval(secs=>delay),lease_token=null,lease_until=null where round_id=p_round;
  update public.rounds set validation_status='pending' where id=p_round;
  update private.validation_worker_state set lease_token=null,lease_until=null,
    api_retry_at=case when p_error in ('RATE_LIMIT','MODEL_UNAVAILABLE','CONFIGURATION') then greatest(api_retry_at,clock_timestamp()+make_interval(secs=>delay)) else api_retry_at end
    where id and lease_token=p_token;
end; $$;

create function public.complete_validation_job(p_round uuid,p_token uuid,p_results jsonb,p_model text) returns boolean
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
      clock_timestamp()+case when valid then interval '30 days' else interval '1 hour' end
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
    where id and lease_token=p_token;
  return true;
end; $$;

-- Administrator-only, optional import of verified/licensed datasets. Empty by
-- default. Provenance should include dataset URL, edition and license.
create function private.import_validation_knowledge(p_entries jsonb,p_provenance text) returns integer
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries)>10000 or length(btrim(coalesce(p_provenance,'')))<10 then raise exception 'INVALID_IMPORT'; end if;
  if exists(select 1 from jsonb_array_elements(p_entries) e where jsonb_typeof(e->'answer') is distinct from 'string'
    or jsonb_typeof(e->'category') is distinct from 'string' or jsonb_typeof(e->'valid') is distinct from 'boolean'
    or length(private.normalize_answer(e->>'category')) not between 2 and 24
    or not private.basic_answer_valid(private.normalize_answer(e->>'answer'),left(private.normalize_answer(e->>'answer'),1))) then raise exception 'INVALID_IMPORT'; end if;
  insert into private.validation_knowledge(category_key,normalized_answer,rule_version,valid,source,provenance)
    select private.normalize_answer(e->>'category'),private.normalize_answer(e->>'answer'),'mk-v1',(e->>'valid')::boolean,'dataset',p_provenance from jsonb_array_elements(p_entries) e
    on conflict(category_key,normalized_answer,rule_version,source) do update set valid=excluded.valid,provenance=excluded.provenance,created_at=clock_timestamp();
  get diagnostics n=row_count; return n;
end; $$;

create or replace function public.get_game(p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_result jsonb; v_final boolean;
begin
  select * into v_room from public.rooms where code=upper(btrim(p_code)) for update;
  if auth.uid() is null or not found or not private.is_member(v_room.id) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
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
      'stalled',exists(select 1 from private.validation_jobs j join public.rounds q on q.id=j.round_id where q.room_id=v_room.id and j.status='failed')),
    'standings',case when v_final then (select coalesce(jsonb_agg(x order by x.rank,x.nickname,x.user_id),'[]'::jsonb) from
      (select user_id,nickname,points,dense_rank() over(order by points desc) rank,user_id=auth.uid() is_me from private.player_scores where room_id=v_room.id) x) else '[]'::jsonb end)
  into v_result;
  return v_result;
end; $$;

revoke all on function private.normalize_answer(text),private.basic_answer_valid(text,text),private.capture_round_players(),private.enqueue_validation(uuid),private.on_round_completed(),private.validation_requests(uuid),private.import_validation_knowledge(jsonb,text) from public,anon,authenticated;
revoke all on function public.claim_validation_job(),public.reserve_validation_request(uuid,uuid),public.fail_validation_job(uuid,uuid,text,integer),public.complete_validation_job(uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.claim_validation_job(),public.reserve_validation_request(uuid,uuid),public.fail_validation_job(uuid,uuid,text,integer),public.complete_validation_job(uuid,uuid,jsonb,text) to service_role;
commit;
