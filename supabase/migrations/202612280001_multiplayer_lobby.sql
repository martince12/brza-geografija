begin;

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9]{6}$'),
  host_id uuid references auth.users(id) on delete restrict,
  status text not null default 'waiting' check (status in ('waiting', 'playing', 'closed')),
  rounds_count integer not null check (rounds_count in (3,5,10,15)),
  round_duration integer not null check (round_duration in (30,60,90,120)),
  game_mode text not null check (game_mode in ('stop','timed')),
  max_players integer not null check (max_players between 2 and 12),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'closed' and host_id is null) or (status <> 'closed' and host_id is not null))
);
create table public.players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete restrict,
  nickname text not null check (nickname = btrim(nickname) and char_length(nickname) between 2 and 20 and nickname ~ '^[[:alnum:]_ -]+$'),
  joined_at timestamptz not null default clock_timestamp(),
  unique(room_id,user_id)
);
create unique index players_room_nickname on public.players(room_id,lower(nickname));
create index players_user on public.players(user_id);
create index players_join_order on public.players(room_id,joined_at,id);
create index rooms_host on public.rooms(host_id);
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  name text not null check (name = btrim(name) and char_length(name) between 2 and 24 and name ~ '^[[:alnum:] -]+$'),
  display_order integer not null check (display_order between 0 and 11),
  created_at timestamptz not null default now(),
  unique(room_id,display_order)
);
create unique index categories_room_name on public.categories(room_id,lower(name));

-- Non-exposed helpers avoid recursive membership policies. Every definer uses an empty search path.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;
create function private.is_member(p_room uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.players where room_id=p_room and user_id=(select auth.uid()));
$$;
revoke all on function private.is_member(uuid) from public, anon;
grant execute on function private.is_member(uuid) to authenticated;

alter table public.rooms enable row level security;
alter table public.players enable row level security;
alter table public.categories enable row level security;
create policy member_read_rooms on public.rooms for select to authenticated using (private.is_member(id));
create policy member_read_players on public.players for select to authenticated using (private.is_member(room_id));
create policy member_read_categories on public.categories for select to authenticated using (private.is_member(room_id));
revoke all on public.rooms,public.players,public.categories from anon,authenticated;
grant select on public.rooms,public.players,public.categories to authenticated;

create function private.validate_config(p_rounds integer,p_duration integer,p_mode text,p_max integer,p_categories text[]) returns void
language plpgsql set search_path = '' as $$
begin
  if p_rounds is null or p_rounds not in (3,5,10,15) or p_duration is null or p_duration not in (30,60,90,120)
    or p_mode is null or p_mode not in ('stop','timed') or p_max is null or p_max not between 2 and 12
    or p_categories is null or coalesce(array_length(p_categories,1),0) not between 1 and 12
    or exists(select 1 from unnest(p_categories) c where c is null or c<>btrim(c) or char_length(c) not between 2 and 24 or c !~ '^[[:alnum:] -]+$')
    or (select count(*)<>count(distinct lower(c)) from unnest(p_categories) c)
  then raise exception 'INVALID_CONFIG'; end if;
end; $$;
revoke all on function private.validate_config(integer,integer,text,integer,text[]) from public,anon,authenticated;

create function public.create_room(p_request_id uuid,p_nickname text,p_rounds integer,p_duration integer,p_mode text,p_max integer,p_categories text[]) returns text
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_code text; v_existing public.rooms; v_attempt integer;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_request_id is null then raise exception 'INVALID_CONFIG'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text,0));
  select * into v_existing from public.rooms where id=p_request_id;
  if found then
    if v_existing.host_id=v_user and v_existing.status='waiting' then return v_existing.code; end if;
    raise exception 'REQUEST_CONFLICT';
  end if;
  perform private.validate_config(p_rounds,p_duration,p_mode,p_max,p_categories);
  if p_nickname is null or char_length(btrim(p_nickname)) not between 2 and 20 or btrim(p_nickname) !~ '^[[:alnum:]_ -]+$' then raise exception 'INVALID_NICKNAME'; end if;
  for v_attempt in 1..20 loop
    v_code := upper(substr(replace(gen_random_uuid()::text,'-',''),1,6));
    begin
      insert into public.rooms(id,code,host_id,rounds_count,round_duration,game_mode,max_players)
      values(p_request_id,v_code,v_user,p_rounds,p_duration,p_mode,p_max);
      exit;
    exception when unique_violation then
      if v_attempt=20 then raise exception 'CODE_UNAVAILABLE'; end if;
    end;
  end loop;
  insert into public.players(room_id,user_id,nickname) values(p_request_id,v_user,btrim(p_nickname));
  insert into public.categories(room_id,name,display_order) select p_request_id,c,ordinality-1 from unnest(p_categories) with ordinality as t(c,ordinality);
  return v_code;
end; $$;

create function public.join_room(p_code text,p_nickname text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_room public.rooms;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_code is null or upper(btrim(p_code)) !~ '^[A-Z0-9]{6}$' then raise exception 'INVALID_CODE'; end if;
  select * into v_room from public.rooms where code=upper(btrim(p_code)) for update;
  if not found or v_room.status='closed' then raise exception 'ROOM_NOT_FOUND'; end if;
  -- A reconnect is idempotent, even when the room is full or has started.
  if exists(select 1 from public.players where room_id=v_room.id and user_id=v_user) then return v_room.code; end if;
  if v_room.status<>'waiting' then raise exception 'GAME_STARTED'; end if;
  if (select count(*) from public.players where room_id=v_room.id)>=v_room.max_players then raise exception 'ROOM_FULL'; end if;
  if p_nickname is null or char_length(btrim(p_nickname)) not between 2 and 20 or btrim(p_nickname) !~ '^[[:alnum:]_ -]+$' then raise exception 'INVALID_NICKNAME'; end if;
  if exists(select 1 from public.players where room_id=v_room.id and lower(nickname)=lower(btrim(p_nickname))) then raise exception 'NICKNAME_TAKEN'; end if;
  insert into public.players(room_id,user_id,nickname) values(v_room.id,v_user,btrim(p_nickname));
  return v_room.code;
end; $$;

create function public.update_room(p_room_id uuid,p_rounds integer,p_duration integer,p_mode text,p_max integer,p_categories text[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_room public.rooms;
begin
  select * into v_room from public.rooms where id=p_room_id for update;
  if auth.uid() is null or not found or v_room.host_id<>auth.uid() or not private.is_member(p_room_id) then raise exception 'HOST_ONLY'; end if;
  if v_room.status<>'waiting' then raise exception 'GAME_STARTED'; end if;
  perform private.validate_config(p_rounds,p_duration,p_mode,p_max,p_categories);
  if (select count(*) from public.players where room_id=p_room_id)>p_max then raise exception 'CAPACITY_TOO_SMALL'; end if;
  update public.rooms set rounds_count=p_rounds,round_duration=p_duration,game_mode=p_mode,max_players=p_max where id=p_room_id;
  delete from public.categories where room_id=p_room_id;
  insert into public.categories(room_id,name,display_order) select p_room_id,c,ordinality-1 from unnest(p_categories) with ordinality as t(c,ordinality);
end; $$;

create function public.leave_room(p_room_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_room public.rooms; v_next uuid;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  select * into v_room from public.rooms where id=p_room_id for update;
  if not found or not private.is_member(p_room_id) then return; end if;
  delete from public.players where room_id=p_room_id and user_id=auth.uid();
  select user_id into v_next from public.players where room_id=p_room_id order by joined_at,id limit 1;
  if v_next is null then update public.rooms set host_id=null,status='closed' where id=p_room_id;
  elsif v_room.host_id=auth.uid() then update public.rooms set host_id=v_next where id=p_room_id;
  end if;
end; $$;

-- One snapshot avoids mixing settings and categories from separate transactions.
create function public.get_lobby(p_code text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('room',to_jsonb(r),'players',coalesce((select jsonb_agg(p order by p.joined_at,p.id) from public.players p where p.room_id=r.id),'[]'::jsonb),
    'categories',coalesce((select jsonb_agg(c order by c.display_order) from public.categories c where c.room_id=r.id),'[]'::jsonb))
  from public.rooms r where r.code=upper(btrim(p_code));
$$;

-- Publish only room UPDATE events. Membership/category changes touch the room;
-- clients re-read through RLS. No player/category DELETE data is broadcast.
create function private.touch_room() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name='rooms' then new.updated_at=clock_timestamp(); return new; end if;
  update public.rooms set updated_at=clock_timestamp() where id=coalesce(new.room_id,old.room_id);
  return null;
end; $$;
revoke all on function private.touch_room() from public,anon,authenticated;
create trigger room_updated before update on public.rooms for each row execute function private.touch_room();
create trigger players_changed after insert or update or delete on public.players for each row execute function private.touch_room();
create trigger categories_changed after insert or update or delete on public.categories for each row execute function private.touch_room();
alter publication supabase_realtime add table public.rooms;

-- Presence is advisory connection information, never identity or authorization.
create policy lobby_presence_read on realtime.messages for select to authenticated using (
  extension='presence' and exists(select 1 from public.rooms r where 'lobby:'||r.id::text=realtime.topic())
);
create policy lobby_presence_write on realtime.messages for insert to authenticated with check (
  extension='presence' and exists(select 1 from public.rooms r where 'lobby:'||r.id::text=realtime.topic())
);

revoke all on function public.create_room(uuid,text,integer,integer,text,integer,text[]) from public,anon;
revoke all on function public.join_room(text,text) from public,anon;
revoke all on function public.update_room(uuid,integer,integer,text,integer,text[]) from public,anon;
revoke all on function public.leave_room(uuid) from public,anon;
revoke all on function public.get_lobby(text) from public,anon;
grant execute on function public.create_room(uuid,text,integer,integer,text,integer,text[]) to authenticated;
grant execute on function public.join_room(text,text) to authenticated;
grant execute on function public.update_room(uuid,integer,integer,text,integer,text[]) to authenticated;
grant execute on function public.leave_room(uuid) to authenticated;
grant execute on function public.get_lobby(text) to authenticated;
commit;
