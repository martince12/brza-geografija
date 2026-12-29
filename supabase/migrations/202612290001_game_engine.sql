-- Phase 3: apply AFTER 202612280001. Never edit/reapply the Phase 2 migration.
begin;
alter table public.players add column is_ready boolean not null default false;
alter table public.rooms drop constraint rooms_status_check;
alter table public.rooms add constraint rooms_status_check check(status in ('waiting','playing','completed','closed'));
alter table public.rooms add column game_phase text not null default 'waiting' check(game_phase in ('waiting','roulette','active','intermission','completed'));
alter table public.rooms add column current_round integer not null default 0 check(current_round between 0 and 15);
alter table public.rooms add column next_transition_at timestamptz;
create index rooms_due_games on public.rooms(next_transition_at) where status='playing';

create table public.rounds (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  round_number integer not null check(round_number between 1 and 15),
  status text not null default 'roulette' check(status in ('roulette','active','completed')),
  letter text check(letter = any(array['А','Б','В','Г','Д','Ѓ','Е','Ж','З','Ѕ','И','Ј','К','Л','Љ','М','Н','Њ','О','П','Р','С','Т','Ќ','У','Ф','Х','Ц','Ч','Џ','Ш'])),
  starts_at timestamptz not null,
  ends_at timestamptz not null check(ends_at>starts_at),
  completed_at timestamptz,
  completion_reason text check(completion_reason in ('stop','timeout')),
  stopped_by uuid references auth.users(id) on delete restrict,
  intermission_ends_at timestamptz,
  validation_status text not null default 'pending' check(validation_status in ('pending','processing','completed','failed')),
  scoring_status text not null default 'pending' check(scoring_status in ('pending','completed')),
  unique(room_id,round_number), unique(room_id,letter),
  check ((status='roulette' and letter is null) or (status<>'roulette' and letter is not null)),
  check ((status='completed' and completed_at is not null and completion_reason is not null and intermission_ends_at=completed_at+interval '15 seconds') or (status<>'completed' and completed_at is null and completion_reason is null and intermission_ends_at is null))
);
-- One versioned document per player per round. This makes full-draft autosave and STOP atomic.
create table public.round_answers (
  round_id uuid not null references public.rounds(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete restrict,
  answers jsonb not null default '{}'::jsonb check(jsonb_typeof(answers)='object'),
  revision integer not null default 0 check(revision>=0),
  updated_at timestamptz not null default clock_timestamp(),
  validation_status text not null default 'pending' check(validation_status in ('pending','processing','completed','failed')),
  scoring_status text not null default 'pending' check(scoring_status in ('pending','completed')),
  primary key(round_id,user_id)
);
create index round_answers_user on public.round_answers(user_id);
alter table public.rounds enable row level security;
alter table public.round_answers enable row level security;
revoke all on public.rounds,public.round_answers from public,anon,authenticated;
grant select on public.rounds,public.round_answers to authenticated;
create policy member_read_rounds on public.rounds for select to authenticated using(private.is_member(room_id));
create policy own_answers_only on public.round_answers for select to authenticated using(
  user_id=(select auth.uid()) and exists(select 1 from public.rounds r where r.id=round_id and private.is_member(r.room_id))
);
-- Deliberately do not publish rounds/answers. Only the existing room UPDATE signal
-- is published on transitions. Autosaves never touch rooms or other public state.

create function private.start_round(p_room uuid,p_number integer,p_at timestamptz) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms;
begin
  select * into strict v_room from public.rooms where id=p_room;
  insert into public.rounds(room_id,round_number,starts_at,ends_at)
    values(p_room,p_number,p_at+interval '3 seconds',p_at+interval '3 seconds'+make_interval(secs=>v_room.round_duration));
  update public.rooms set status='playing',game_phase='roulette',current_round=p_number,next_transition_at=p_at+interval '3 seconds' where id=p_room;
end; $$;

create function private.try_start_game(p_room uuid) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_categories text[];
begin
  select * into v_room from public.rooms where id=p_room for update;
  if not found or v_room.status<>'waiting' then return; end if;
  if (select count(*) from public.players where room_id=p_room)<2 or exists(select 1 from public.players where room_id=p_room and not is_ready) then return; end if;
  select array_agg(name order by display_order) into v_categories from public.categories where room_id=p_room;
  perform private.validate_config(v_room.rounds_count,v_room.round_duration,v_room.game_mode,v_room.max_players,v_categories);
  perform private.start_round(p_room,1,clock_timestamp());
end; $$;

create function private.finish_round(p_round uuid,p_at timestamptz,p_reason text,p_user uuid default null) returns void
language plpgsql security definer set search_path='' as $$
declare v_room uuid;
begin
  update public.rounds set status='completed',completed_at=p_at,completion_reason=p_reason,stopped_by=p_user,intermission_ends_at=p_at+interval '15 seconds'
    where id=p_round and status='active' returning room_id into v_room;
  if found then update public.rooms set game_phase='intermission',next_transition_at=p_at+interval '15 seconds' where id=v_room; end if;
end; $$;

create function private.advance_game(p_room uuid) returns void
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
    select * into strict v_round from public.rounds where room_id=p_room and round_number=v_room.current_round;
    if v_room.game_phase='roulette' then
      -- No future letter exists before the authoritative start. Uniform sampling
      -- from the remaining alphabet, rather than shuffling a client-visible queue.
      select array_agg(letter order by ord) into v_available
      from unnest(array['А','Б','В','Г','Д','Ѓ','Е','Ж','З','Ѕ','И','Ј','К','Л','Љ','М','Н','Њ','О','П','Р','С','Т','Ќ','У','Ф','Х','Ц','Ч','Џ','Ш']) with ordinality as a(letter,ord)
      where not exists(select 1 from public.rounds r where r.room_id=p_room and r.letter=a.letter);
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

create function public.set_ready(p_room_id uuid,p_ready boolean) returns void
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms;
begin
  select * into v_room from public.rooms where id=p_room_id for update;
  if auth.uid() is null or not found or not private.is_member(p_room_id) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  if v_room.status<>'waiting' then return; end if;
  if p_ready is null then raise exception 'INVALID_CONFIG'; end if;
  update public.players set is_ready=p_ready where room_id=p_room_id and user_id=auth.uid() and is_ready is distinct from p_ready;
  perform private.try_start_game(p_room_id);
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
  delete from public.categories where room_id=p_room_id;
  insert into public.categories(room_id,name,display_order) select p_room_id,c,ordinality-1 from unnest(p_categories) with ordinality as t(c,ordinality);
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
  if v_next is null then update public.rooms set host_id=null,status='closed',next_transition_at=null where id=p_room_id;
  elsif v_room.host_id=auth.uid() then update public.rooms set host_id=v_next where id=p_room_id;
  end if;
  if v_room.status='waiting' then perform private.try_start_game(p_room_id); end if;
end; $$;

create function private.validate_answers(p_room uuid,p_answers jsonb) returns void
language plpgsql set search_path='' as $$
begin
  if p_answers is null or jsonb_typeof(p_answers)<>'object' or octet_length(p_answers::text)>20000 then raise exception 'INVALID_ANSWERS'; end if;
  if exists(select 1 from jsonb_each(p_answers) a where jsonb_typeof(a.value)<>'string' or char_length(a.value#>>'{}')>100
    or not exists(select 1 from public.categories c where c.room_id=p_room and c.id::text=a.key)) then raise exception 'INVALID_ANSWERS'; end if;
end; $$;

-- Compare-and-swap revision: a stale request or another tab can never silently
-- overwrite newer accepted data. Identical retry at revision+1 is idempotent.
create function public.save_answers(p_round_id uuid,p_expected_revision integer,p_answers jsonb,p_stop boolean default false) returns jsonb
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
    if exists(select 1 from public.categories c where c.room_id=v_room.id and btrim(coalesce(p_answers->>c.id::text,''),U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')='') then raise exception 'STOP_INCOMPLETE'; end if;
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

create function public.get_game(p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v_room public.rooms; v_result jsonb;
begin
  select * into v_room from public.rooms where code=upper(btrim(p_code)) for update;
  if auth.uid() is null or not found or not private.is_member(v_room.id) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  perform private.advance_game(v_room.id);
  -- Keep the room lock until the single snapshot has been constructed.
  select jsonb_build_object('server_now',clock_timestamp(),'room',to_jsonb(r),
    'categories',(select coalesce(jsonb_agg(c order by c.display_order),'[]'::jsonb) from public.categories c where c.room_id=r.id),
    'rounds',(select coalesce(jsonb_agg(q order by q.round_number),'[]'::jsonb) from public.rounds q where q.room_id=r.id),
    'answers',(select coalesce(jsonb_agg(a),'[]'::jsonb) from public.round_answers a join public.rounds q on q.id=a.round_id where q.room_id=r.id and a.user_id=auth.uid()))
  into v_result from public.rooms r where r.id=v_room.id;
  return v_result;
end; $$;

-- Scheduled with pg_cron as postgres. Not callable by guests or through the API.
create function private.tick_games() returns integer
language plpgsql security definer set search_path='' as $$
declare v_room record; v_count integer:=0;
begin
  for v_room in select id from public.rooms where status='playing' and next_transition_at<=clock_timestamp()
    order by next_transition_at for update skip locked limit 100
  loop
    perform private.advance_game(v_room.id); v_count:=v_count+1;
  end loop;
  return v_count;
end; $$;

revoke all on function private.start_round(uuid,integer,timestamptz),private.try_start_game(uuid),private.finish_round(uuid,timestamptz,text,uuid),private.advance_game(uuid),private.validate_answers(uuid,jsonb),private.tick_games() from public,anon,authenticated;
revoke all on function public.set_ready(uuid,boolean),public.save_answers(uuid,integer,jsonb,boolean),public.get_game(text) from public,anon;
grant execute on function public.set_ready(uuid,boolean),public.save_answers(uuid,integer,jsonb,boolean),public.get_game(text) to authenticated;
commit;
