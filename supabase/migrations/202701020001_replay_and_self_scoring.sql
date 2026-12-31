-- Phase 4.2 corrections. Apply AFTER 202701010001; no historical rows are deleted.
begin;
alter table public.rooms add column match_id uuid not null default gen_random_uuid();
alter table public.rooms add column replay_from uuid;
create table private.game_matches (
 id uuid primary key, room_id uuid not null references public.rooms(id) on delete cascade,
 room_snapshot jsonb not null, created_at timestamptz not null default clock_timestamp(), completed_at timestamptz
);
alter table private.game_matches enable row level security;
revoke all on private.game_matches from public,anon,authenticated;
insert into private.game_matches(id,room_id,room_snapshot,created_at,completed_at)
 select match_id,id,to_jsonb(r),created_at,case when game_phase='completed' then updated_at end from public.rooms r;
create function private.track_room_match() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into private.game_matches(id,room_id,room_snapshot,completed_at)
 values(new.match_id,new.id,to_jsonb(new),case when new.game_phase='completed' then clock_timestamp() end)
 on conflict(id) do update set room_snapshot=excluded.room_snapshot,completed_at=coalesce(private.game_matches.completed_at,excluded.completed_at);
 return null;
end; $$;
create trigger track_room_match after insert or update on public.rooms for each row execute function private.track_room_match();
alter table public.rounds add column match_id uuid references private.game_matches(id);
alter table public.categories add column match_id uuid references private.game_matches(id);
alter table private.player_scores add column match_id uuid references private.game_matches(id);
update public.rounds q set match_id=r.match_id from public.rooms r where r.id=q.room_id;
update public.categories c set match_id=r.match_id from public.rooms r where r.id=c.room_id;
update private.player_scores s set match_id=r.match_id from public.rooms r where r.id=s.room_id;
alter table public.rounds alter column match_id set not null;
alter table public.categories alter column match_id set not null;
alter table private.player_scores alter column match_id set not null;
alter table public.rounds drop constraint rounds_room_id_round_number_key, drop constraint rounds_room_id_letter_key;
alter table public.rounds add unique(match_id,round_number), add unique(match_id,letter);
alter table public.categories drop constraint categories_room_id_display_order_key;
drop index public.categories_room_name;
alter table public.categories add unique(match_id,display_order);
create unique index categories_match_name on public.categories(match_id,lower(name));
alter table private.player_scores drop constraint player_scores_pkey;
alter table private.player_scores add primary key(match_id,user_id);
create function private.assign_current_match() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.match_id is null then select match_id into new.match_id from public.rooms where id=new.room_id; end if;
 return new;
end; $$;
create trigger round_match before insert on public.rounds for each row execute function private.assign_current_match();
create trigger category_match before insert on public.categories for each row execute function private.assign_current_match();
drop policy member_read_rounds on public.rounds;
create policy member_read_rounds on public.rounds for select to authenticated using(private.is_member(room_id) and match_id=(select r.match_id from public.rooms r where r.id=room_id));
drop policy member_read_categories on public.categories;
create policy member_read_categories on public.categories for select to authenticated using(private.is_member(room_id) and match_id=(select r.match_id from public.rooms r where r.id=room_id));
create or replace function public.set_manual_score(p_round uuid,p_user uuid,p_category uuid,p_points integer,p_revision integer) returns integer
language plpgsql security definer set search_path='' as $$
declare r public.rooms; v private.manual_reviews; a private.manual_scores;
begin
  r:=private.lock_manual_review(p_round);
  if p_user is distinct from auth.uid() then raise exception 'SCORE_FORBIDDEN'; end if;
  select * into v from private.manual_reviews where round_id=p_round and user_id=p_user;
  if not found then raise exception 'PLAYER_NOT_FOUND'; end if;
  if p_revision is null or p_revision<>v.revision then raise exception 'REVISION_CONFLICT'; end if;
  if p_points is null or p_points not in (0,5,10,20) then raise exception 'INVALID_SCORE'; end if;
  select * into a from private.manual_scores where round_id=p_round and user_id=p_user and category_id=p_category;
  if not found then raise exception 'INVALID_CATEGORY'; end if;
  if private.normalize_answer(a.answer)='' and p_points<>0 then raise exception 'EMPTY_SCORE'; end if;
  if a.points is not distinct from p_points then return v.revision; end if;
  update private.manual_scores set points=p_points where round_id=p_round and user_id=p_user and category_id=p_category;
  update private.manual_reviews set revision=revision+1,confirmed_revision=null,host_confirmed=false where round_id=p_round and user_id=p_user returning revision into v.revision;
  update public.rooms set updated_at=clock_timestamp() where id=r.id;
  return v.revision;
end; $$;
create or replace function private.try_start_game(p_room uuid) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_categories text[];
begin
  select * into v_room from public.rooms where id=p_room for update;
  if not found or v_room.status<>'waiting' then return; end if;
  if (select count(*) from public.players where room_id=p_room)<2 or exists(select 1 from public.players where room_id=p_room and not is_ready) then return; end if;
  select array_agg(name order by display_order) into v_categories from public.categories where room_id=p_room and match_id=v_room.match_id;
  perform private.validate_config(v_room.rounds_count,v_room.round_duration,v_room.game_mode,v_room.max_players,v_categories);
  perform private.start_round(p_room,1,clock_timestamp());
end; $$;
create or replace function private.advance_game(p_room uuid) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_round public.rounds; v_available text[]; v_letter text; v_now timestamptz; i integer;
begin
  -- Every mutation uses the same room lock, including saves and STOP.
  select * into v_room from public.rooms where id=p_room for update;
  if not found or v_room.status<>'playing' then return; end if;
  for i in 1..48 loop
    v_now := clock_timestamp();
    select * into v_room from public.rooms where id=p_room;
    if v_room.status<>'playing' or v_room.next_transition_at>v_now then return; end if;
    select * into strict v_round from public.rounds where room_id=p_room and match_id=v_room.match_id and round_number=v_room.current_round;
    if v_room.game_phase='roulette' then
      -- No future letter exists before the authoritative start. Uniform sampling
      -- from the remaining alphabet, rather than shuffling a client-visible queue.
      select array_agg(letter order by ord) into v_available
      from unnest(array['А','Б','В','Г','Д','Ѓ','Е','Ж','З','Ѕ','И','Ј','К','Л','Љ','М','Н','Њ','О','П','Р','С','Т','Ќ','У','Ф','Х','Ц','Ч','Џ','Ш']) with ordinality as a(letter,ord)
      where not exists(select 1 from public.rounds r where r.room_id=p_room and r.match_id=v_room.match_id and r.letter=a.letter);
      v_letter := v_available[1+floor(random()*cardinality(v_available))::integer];
      update public.rounds set status='active',letter=v_letter where id=v_round.id;
      update public.rooms set game_phase='active',next_transition_at=v_round.ends_at where id=p_room;
    elsif v_room.game_phase='active' then
      perform private.finish_round(v_round.id,v_round.ends_at,'timeout');
    elsif v_room.game_phase='intermission' then
      if v_room.current_round>=v_room.rounds_count then
        update public.rooms set status='completed',game_phase='completed',next_transition_at=null where id=p_room;
      else
        -- Anchor catch-up to previous deadlines; outages never extend a round.
        perform private.start_round(p_room,v_room.current_round+1,v_round.intermission_ends_at);
      end if;
    else return;
    end if;
  end loop;
end; $$;
create or replace function public.update_room(p_room_id uuid,p_rounds integer,p_duration integer,p_mode text,p_max integer,p_categories text[]) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms;
begin
  select * into v_room from public.rooms where id=p_room_id for update;
  if auth.uid() is null or not found or v_room.host_id<>auth.uid() or not private.is_member(p_room_id) then raise exception 'HOST_ONLY'; end if;
  if v_room.status<>'waiting' then raise exception 'GAME_STARTED'; end if;
  perform private.validate_config(p_rounds,p_duration,p_mode,p_max,p_categories);
  if (select count(*) from public.players where room_id=p_room_id)>p_max then raise exception 'CAPACITY_TOO_SMALL'; end if;
  update public.players set is_ready=false where room_id=p_room_id and is_ready;
  update public.rooms set rounds_count=p_rounds,round_duration=p_duration,game_mode=p_mode,max_players=p_max where id=p_room_id;
  delete from public.categories where room_id=p_room_id and match_id=v_room.match_id;
  insert into public.categories(room_id,name,display_order) select p_room_id,c,ordinality-1 from unnest(p_categories) with ordinality as t(c,ordinality);
end; $$;
create or replace function private.validate_answers(p_room uuid,p_answers jsonb) returns void
language plpgsql set search_path='' as $$
begin
  if p_answers is null or jsonb_typeof(p_answers)<>'object' or octet_length(p_answers::text)>20000 then raise exception 'INVALID_ANSWERS'; end if;
  if exists(select 1 from jsonb_each(p_answers) a where jsonb_typeof(a.value)<>'string' or char_length(a.value#>>'{}')>100
    or not exists(select 1 from public.categories c where c.room_id=p_room and c.match_id=(select match_id from public.rooms where id=p_room) and c.id::text=a.key)) then raise exception 'INVALID_ANSWERS'; end if;
end; $$;
create or replace function public.save_answers(p_round_id uuid,p_expected_revision integer,p_answers jsonb,p_stop boolean default false) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_round public.rounds; v_saved public.round_answers; v_now timestamptz; v_user uuid := auth.uid();
begin
  select room_id into v_room.id from public.rounds where id=p_round_id;
  if v_user is null or v_room.id is null or not private.is_member(v_room.id) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  select * into v_room from public.rooms where id=v_room.id for update;
  if not private.is_member(v_room.id) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  perform private.advance_game(v_room.id);
  select * into v_round from public.rounds where id=p_round_id;
  v_now:=clock_timestamp();
  if v_room.status<>'playing' or v_round.status<>'active' or v_now<v_round.starts_at or v_now>=v_round.ends_at then
    return jsonb_build_object('ok',false,'error','ROUND_CLOSED');
  end if;
  if p_expected_revision is null or p_expected_revision<0 or p_expected_revision>=2147483646 or p_stop is null then raise exception 'INVALID_ANSWERS'; end if;
  perform private.validate_answers(v_room.id,p_answers);
  if p_stop then
    if v_room.game_mode<>'stop' then raise exception 'STOP_NOT_ALLOWED'; end if;
    -- Match JavaScript trim's Unicode whitespace, independent of database locale.
    if exists(select 1 from public.categories c where c.room_id=v_room.id and c.match_id=v_room.match_id and btrim(coalesce(p_answers->>c.id::text,''),U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')='') then raise exception 'STOP_INCOMPLETE'; end if;
  end if;
  v_now:=clock_timestamp();
  if v_now>=v_round.ends_at then
    perform private.advance_game(v_room.id);
    return jsonb_build_object('ok',false,'error','ROUND_CLOSED');
  end if;
  select * into v_saved from public.round_answers where round_id=p_round_id and user_id=v_user;
  if coalesce(v_saved.revision,0)<>p_expected_revision then
    if v_saved.revision=p_expected_revision+1 and v_saved.answers=p_answers then
      if p_stop then perform private.finish_round(p_round_id,v_now,'stop',v_user); end if;
      return jsonb_build_object('ok',true,'revision',v_saved.revision,'answers',v_saved.answers);
    end if;
    return jsonb_build_object('ok',false,'error','REVISION_CONFLICT','revision',coalesce(v_saved.revision,0),'answers',coalesce(v_saved.answers,'{}'::jsonb));
  end if;
  -- Check the clock after validation as well; lock waits/large inputs cannot buy time.
  if clock_timestamp()>=v_round.ends_at then
    perform private.advance_game(v_room.id);
    return jsonb_build_object('ok',false,'error','ROUND_CLOSED');
  end if;
  insert into public.round_answers(round_id,user_id,answers,revision) values(p_round_id,v_user,p_answers,p_expected_revision+1)
    on conflict(round_id,user_id) do update set answers=excluded.answers,revision=excluded.revision,updated_at=clock_timestamp();
  if p_stop then perform private.finish_round(p_round_id,v_now,'stop',v_user); end if;
  return jsonb_build_object('ok',true,'revision',p_expected_revision+1,'answers',p_answers);
end; $$;
create or replace function private.finish_round(p_round uuid,p_at timestamptz,p_reason text,p_user uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms;
begin
  select r.* into v_room from public.rooms r join public.rounds q on q.room_id=r.id where q.id=p_round for update of r;
  update public.rounds set status='completed',completed_at=p_at,completion_reason=p_reason,stopped_by=p_user,intermission_ends_at=p_at+interval '15 seconds'
    where id=p_round and status='active';
  if not found then return; end if;
  if v_room.validation_mode='ai' then
    update public.rooms set game_phase='intermission',next_transition_at=p_at+interval '15 seconds' where id=v_room.id;
    return;
  end if;
  insert into private.manual_reviews(round_id,user_id) select round_id,user_id from private.round_participants where round_id=p_round;
  insert into private.manual_scores(round_id,user_id,category_id,answer,points)
    select p_round,p.user_id,c.id,coalesce(a.answers->>c.id::text,''),
      case when private.normalize_answer(a.answers->>c.id::text)='' then 0 else null end
    from private.round_participants p join public.categories c on c.room_id=v_room.id and c.match_id=v_room.match_id
    left join public.round_answers a on a.round_id=p_round and a.user_id=p.user_id where p.round_id=p_round;
  update public.rooms set game_phase='review',next_transition_at=null,updated_at=clock_timestamp() where id=v_room.id;
end; $$;
create or replace function private.finalize_manual_round(p_round uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare r public.rooms; q public.rounds;
begin
  select room.* into r from public.rooms room join public.rounds rd on rd.room_id=room.id where rd.id=p_round for update of room;
  select * into q from public.rounds where id=p_round;
  if r.validation_mode<>'manual' or q.match_id<>r.match_id or q.scoring_status='completed' then return false; end if;
  if r.game_phase<>'review' or q.round_number<>r.current_round or q.status<>'completed' then raise exception 'REVIEW_CLOSED'; end if;
  if not exists(select 1 from private.manual_reviews where round_id=p_round)
    or exists(select 1 from private.manual_reviews where round_id=p_round and confirmed_revision is distinct from revision)
    or exists(select 1 from private.manual_scores where round_id=p_round and points is null) then return false; end if;
  insert into private.round_scores(round_id,user_id,points)
    select round_id,user_id,sum(points)::integer from private.manual_scores where round_id=p_round group by round_id,user_id
    on conflict(round_id,user_id) do update set points=excluded.points;
  insert into private.player_scores(room_id,match_id,user_id,nickname,points)
    select r.id,r.match_id,s.user_id,max(p.nickname),sum(s.points)::integer from private.round_scores s join public.rounds rd on rd.id=s.round_id
    join private.round_participants p on p.round_id=rd.id and p.user_id=s.user_id where rd.room_id=r.id and rd.match_id=r.match_id group by s.user_id
    on conflict(match_id,user_id) do update set nickname=excluded.nickname,points=excluded.points;
  update public.rounds set validation_status='completed',scoring_status='completed' where id=p_round;
  update public.round_answers set validation_status='completed',scoring_status='completed' where round_id=p_round;
  if q.round_number>=r.rounds_count then
    update public.rooms set status='completed',game_phase='completed',next_transition_at=null,updated_at=clock_timestamp() where id=r.id;
  else
    perform private.start_round(r.id,q.round_number+1,clock_timestamp());
  end if;
  return true;
end; $$;
create or replace function private.enqueue_ai_validation(p_round uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  insert into private.validation_jobs(round_id) select id from public.rounds where id=p_round and status='completed' on conflict do nothing;
  if not found then return; end if;
  insert into private.answer_results(round_id,user_id,category_id,category_key,normalized_answer,valid,source)
  select q.id,p.user_id,c.id,private.normalize_answer(c.name),n.answer,
    case when private.basic_answer_valid(n.answer,q.letter) then null else false end,
    case when private.basic_answer_valid(n.answer,q.letter) then null else 'deterministic' end
  from public.rounds q join private.round_participants p on p.round_id=q.id
    join public.categories c on c.room_id=q.room_id and c.match_id=q.match_id
    left join public.round_answers a on a.round_id=q.id and a.user_id=p.user_id
    cross join lateral (select private.normalize_answer(a.answers->>c.id::text) as answer) n
  where q.id=p_round;
end; $$;
create or replace function public.complete_validation_job(p_round uuid,p_token uuid,p_results jsonb,p_model text) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.validation_jobs; v_room uuid; v_match uuid; requested jsonb;
begin
  -- Lock order: global worker, room, job; game engine never waits on worker locks.
  perform 1 from private.validation_worker_state where id for update;
  select room_id,match_id into v_room,v_match from public.rounds where id=p_round;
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
  insert into private.player_scores(room_id,match_id,user_id,nickname,points)
    select v_room,v_match,s.user_id,max(p.nickname),sum(s.points)::integer from private.round_scores s join public.rounds q on q.id=s.round_id
      join private.round_participants p on p.round_id=q.id and p.user_id=s.user_id where q.room_id=v_room and q.match_id=v_match group by s.user_id
    on conflict(match_id,user_id) do update set nickname=excluded.nickname,points=excluded.points;
  update private.validation_jobs set status='completed',completed_at=clock_timestamp(),last_error=null,lease_token=null,lease_until=null where round_id=p_round;
  update public.rounds set validation_status='completed',scoring_status='completed' where id=p_round;
  update public.round_answers set validation_status='completed',scoring_status='completed' where round_id=p_round;
  update public.rooms set updated_at=clock_timestamp() where id=v_room;
  update private.validation_worker_state set lease_token=null,lease_until=null,
    quota_failures=case when jsonb_array_length(p_results)>0 then 0 else quota_failures end
    where id;
  return true;
end; $$;
create or replace function private.match_snapshot(p_match uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_result jsonb; v_final boolean; reviews jsonb;
begin
  select (jsonb_populate_record(null::public.rooms,room_snapshot)).* into v_room from private.game_matches where id=p_match;
  if not found then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  v_final:=v_room.status='completed' and (select count(*) from public.rounds where match_id=p_match and scoring_status='completed')=v_room.rounds_count;
  select jsonb_build_object('server_now',clock_timestamp(),'room',to_jsonb(v_room),
    'categories',(select coalesce(jsonb_agg(c order by c.display_order),'[]'::jsonb) from public.categories c where c.match_id=p_match),
    'rounds',(select coalesce(jsonb_agg(q order by q.round_number),'[]'::jsonb) from public.rounds q where q.match_id=p_match),
    'answers',(select coalesce(jsonb_agg(a),'[]'::jsonb) from public.round_answers a join public.rounds q on q.id=a.round_id where q.match_id=p_match and a.user_id=auth.uid()),
    'results',(select coalesce(jsonb_agg(jsonb_build_object('round_id',a.round_id,'category_id',a.category_id,'valid',a.valid,'points',a.points)),'[]'::jsonb)
      from private.answer_results a join public.rounds q on q.id=a.round_id where q.match_id=p_match and a.user_id=auth.uid() and q.scoring_status='completed'),
    'validation',jsonb_build_object('final',v_final,'completed',(select count(*) from public.rounds where match_id=p_match and scoring_status='completed'),
      'state',case when v_final then 'completed' when exists(select 1 from private.validation_jobs j join public.rounds q on q.id=j.round_id where q.match_id=p_match and j.status='failed') then 'failed' when exists(select 1 from private.validation_jobs j join public.rounds q on q.id=j.round_id where q.match_id=p_match and j.status='retry') then 'delayed' else 'pending' end,
      'stalled',exists(select 1 from private.validation_jobs j join public.rounds q on q.id=j.round_id where q.match_id=p_match and j.status='failed')),
    'standings',case when v_final then (select coalesce(jsonb_agg(x order by x.rank,x.nickname,x.user_id),'[]'::jsonb) from
      (select user_id,nickname,points,dense_rank() over(order by points desc) rank,user_id=auth.uid() is_me from private.player_scores where match_id=p_match) x) else '[]'::jsonb end)
  into v_result;
  select coalesce(jsonb_agg(jsonb_build_object('round_id',v.round_id,'user_id',v.user_id,'nickname',p.nickname,
    'revision',v.revision,'confirmed',v.confirmed_revision=v.revision,'host_confirmed',v.host_confirmed,
    'absent',v.last_seen_at<=clock_timestamp()-interval '90 seconds' or not exists(select 1 from public.players where room_id=v_room.id and user_id=v.user_id),
    'total',(select coalesce(sum(s.points),0) from private.manual_scores s where s.round_id=v.round_id and s.user_id=v.user_id),
    'scores',(select jsonb_agg(jsonb_build_object('category_id',s.category_id,'answer',s.answer,'points',s.points,'empty',private.normalize_answer(s.answer)='') order by c.display_order)
      from private.manual_scores s join public.categories c on c.id=s.category_id where s.round_id=v.round_id and s.user_id=v.user_id)) order by q.round_number,p.nickname,v.user_id),'[]'::jsonb)
    into reviews from private.manual_reviews v join public.rounds q on q.id=v.round_id join private.round_participants p on p.round_id=v.round_id and p.user_id=v.user_id
    where q.match_id=p_match and q.status='completed';
  return v_result||jsonb_build_object('viewer_id',auth.uid(),'manual_reviews',reviews);
end; $$;

-- Only completed-match participants may read an archived snapshot.
create function public.get_match(p_code text,p_match uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not exists(
   select 1 from private.game_matches m join public.rooms r on r.id=m.room_id
   where m.id=p_match and r.code=upper(btrim(p_code)) and m.completed_at is not null
   and exists(select 1 from private.round_participants p join public.rounds q on q.id=p.round_id where q.match_id=m.id and p.user_id=auth.uid())
 ) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
 return private.match_snapshot(p_match);
end; $$;

create or replace function public.get_game(p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r public.rooms; historical uuid;
begin
 select * into r from public.rooms where code=upper(btrim(p_code)) for update;
 if auth.uid() is null or not found then raise exception 'MEMBERSHIP_REQUIRED'; end if;
 if not private.is_member(r.id) then
   select m.id into historical from private.game_matches m where m.room_id=r.id and m.completed_at is not null
     and exists(select 1 from private.round_participants p join public.rounds q on q.id=p.round_id where q.match_id=m.id and p.user_id=auth.uid())
     order by m.created_at desc,m.id limit 1;
   if historical is null then raise exception 'MEMBERSHIP_REQUIRED'; end if;
   return private.match_snapshot(historical);
 end if;
 perform private.advance_game(r.id);
 select * into r from public.rooms where id=r.id;
 update private.manual_reviews v set last_seen_at=clock_timestamp() from public.rounds q
   where v.round_id=q.id and q.match_id=r.match_id and q.round_number=r.current_round and r.game_phase='review' and v.user_id=auth.uid();
 return private.match_snapshot(r.match_id);
end; $$;

create or replace function public.list_completed_games() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(x order by x.created_at desc,x.match_id),'[]'::jsonb) from (
   select r.code,m.id match_id,m.created_at,(m.room_snapshot->>'rounds_count')::integer rounds_count,
     (select count(*) from public.rounds q where q.match_id=m.id and q.scoring_status='completed') validated_rounds
   from private.game_matches m join public.rooms r on r.id=m.room_id
   where m.completed_at is not null and auth.uid() is not null
     and exists(select 1 from private.round_participants p join public.rounds q on q.id=p.round_id where q.match_id=m.id and p.user_id=auth.uid())
   order by m.created_at desc,m.id limit 20
 ) x;
$$;

create function public.play_again(p_room uuid,p_match uuid) returns text
language plpgsql security definer set search_path='' as $$
declare r public.rooms; v_nickname text; next_match uuid;
begin
 select * into r from public.rooms where id=p_room for update;
 if auth.uid() is null or not found then raise exception 'MEMBERSHIP_REQUIRED'; end if;
 select p.nickname into v_nickname from private.round_participants p join public.rounds q on q.id=p.round_id
   join private.game_matches m on m.id=q.match_id
   where q.room_id=p_room and q.match_id=p_match and m.completed_at is not null and p.user_id=auth.uid()
   order by q.round_number desc limit 1;
 if v_nickname is null then raise exception 'MEMBERSHIP_REQUIRED'; end if;
 if r.match_id=p_match and r.status='completed' then
   next_match:=gen_random_uuid();
   -- Membership is per upcoming game: nobody is enrolled by another player's click.
   delete from public.players where room_id=p_room;
   update public.rooms set match_id=next_match,replay_from=p_match,host_id=auth.uid(),status='waiting',game_phase='waiting',
     current_round=0,next_transition_at=null,validation_mode='manual' where id=p_room;
   insert into public.categories(room_id,match_id,name,display_order)
     select p_room,next_match,name,display_order from public.categories where match_id=p_match;
   select * into r from public.rooms where id=p_room;
 elsif r.replay_from is distinct from p_match then raise exception 'MATCH_CHANGED';
 end if;
 if r.status='closed' and r.current_round=0 and not exists(select 1 from public.players where room_id=p_room) then
   update public.rooms set host_id=auth.uid(),status='waiting',game_phase='waiting' where id=p_room;
   select * into r from public.rooms where id=p_room;
 end if;
 -- A lost-response retry does not reset readiness or start another match.
 if private.is_member(p_room) then return r.code; end if;
 if r.status<>'waiting' then raise exception 'GAME_STARTED'; end if;
 if (select count(*) from public.players where room_id=p_room)>=r.max_players then raise exception 'ROOM_FULL'; end if;
 if exists(select 1 from public.players p where p.room_id=p_room and lower(p.nickname)=lower(v_nickname)) then raise exception 'NICKNAME_TAKEN'; end if;
 insert into public.players(room_id,user_id,nickname,is_ready) values(p_room,auth.uid(),v_nickname,false);
 return r.code;
end; $$;

-- Former participants must explicitly opt in using Play Again, not an old join retry.
alter function public.join_room(text,text) rename to join_room_v42;
alter function public.join_room_v42(text,text) set schema private;
revoke all on function private.join_room_v42(text,text) from public,anon,authenticated;
create function public.join_room(p_code text,p_nickname text) returns text
language plpgsql security definer set search_path='' as $$
declare r public.rooms;
begin
 select * into r from public.rooms where code=upper(btrim(p_code)) for update;
 if r.replay_from is not null and not private.is_member(r.id) and exists(
   select 1 from private.round_participants p join public.rounds q on q.id=p.round_id where q.match_id=r.replay_from and p.user_id=auth.uid()
 ) then raise exception 'PLAY_AGAIN_REQUIRED'; end if;
 return private.join_room_v42(p_code,p_nickname);
end; $$;

revoke all on function private.track_room_match(),private.assign_current_match(),private.match_snapshot(uuid) from public,anon,authenticated;
revoke all on function public.get_match(text,uuid),public.play_again(uuid,uuid),public.join_room(text,text) from public,anon;
grant execute on function public.get_match(text,uuid),public.play_again(uuid,uuid),public.join_room(text,text) to authenticated;
notify pgrst, 'reload schema';
commit;
