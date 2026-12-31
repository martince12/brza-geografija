-- Phase 4.2. Additive: existing active/completed games retain AI mode and history.
begin;
alter table public.rooms add column validation_mode text not null default 'ai' check(validation_mode in ('manual','ai'));
alter table public.rooms alter column validation_mode set default 'manual';
update public.rooms set validation_mode='manual' where status='waiting';
alter table public.rooms drop constraint rooms_game_phase_check;
alter table public.rooms add constraint rooms_game_phase_check check(game_phase in ('waiting','roulette','active','intermission','review','completed'));

create table private.manual_reviews (
  round_id uuid references public.rounds(id) on delete cascade,
  user_id uuid references auth.users(id) on delete restrict,
  revision integer not null default 0,
  confirmed_revision integer,
  host_confirmed boolean not null default false,
  last_seen_at timestamptz not null default clock_timestamp(),
  primary key(round_id,user_id)
);
create table private.manual_scores (
  round_id uuid not null, user_id uuid not null,
  category_id uuid references public.categories(id) on delete restrict,
  answer text not null,
  points integer check(points in (0,5,10,20)),
  primary key(round_id,user_id,category_id),
  foreign key(round_id,user_id) references private.manual_reviews(round_id,user_id) on delete cascade,
  check(private.normalize_answer(answer)<>'' or points=0)
);
alter table private.manual_reviews enable row level security;
alter table private.manual_scores enable row level security;
revoke all on private.manual_reviews,private.manual_scores from public,anon,authenticated;

-- Preserve the AI implementation, but manual rounds cannot reach its queue.
alter function private.enqueue_validation(uuid) rename to enqueue_ai_validation;
create function private.enqueue_validation(p_round uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.rounds q join public.rooms r on r.id=q.room_id where q.id=p_round and r.validation_mode='ai') then
    perform private.enqueue_ai_validation(p_round);
  end if;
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
    from private.round_participants p join public.categories c on c.room_id=v_room.id
    left join public.round_answers a on a.round_id=p_round and a.user_id=p.user_id where p.round_id=p_round;
  update public.rooms set game_phase='review',next_transition_at=null,updated_at=clock_timestamp() where id=v_room.id;
end; $$;

create function private.finalize_manual_round(p_round uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare r public.rooms; q public.rounds;
begin
  select room.* into r from public.rooms room join public.rounds rd on rd.room_id=room.id where rd.id=p_round for update of room;
  select * into q from public.rounds where id=p_round;
  if r.validation_mode<>'manual' or q.scoring_status='completed' then return false; end if;
  if r.game_phase<>'review' or q.round_number<>r.current_round or q.status<>'completed' then raise exception 'REVIEW_CLOSED'; end if;
  if not exists(select 1 from private.manual_reviews where round_id=p_round)
    or exists(select 1 from private.manual_reviews where round_id=p_round and confirmed_revision is distinct from revision)
    or exists(select 1 from private.manual_scores where round_id=p_round and points is null) then return false; end if;
  insert into private.round_scores(round_id,user_id,points)
    select round_id,user_id,sum(points)::integer from private.manual_scores where round_id=p_round group by round_id,user_id
    on conflict(round_id,user_id) do update set points=excluded.points;
  insert into private.player_scores(room_id,user_id,nickname,points)
    select r.id,s.user_id,max(p.nickname),sum(s.points)::integer from private.round_scores s join public.rounds rd on rd.id=s.round_id
    join private.round_participants p on p.round_id=rd.id and p.user_id=s.user_id where rd.room_id=r.id group by s.user_id
    on conflict(room_id,user_id) do update set nickname=excluded.nickname,points=excluded.points;
  update public.rounds set validation_status='completed',scoring_status='completed' where id=p_round;
  update public.round_answers set validation_status='completed',scoring_status='completed' where round_id=p_round;
  if q.round_number>=r.rounds_count then
    update public.rooms set status='completed',game_phase='completed',next_transition_at=null,updated_at=clock_timestamp() where id=r.id;
  else
    perform private.start_round(r.id,q.round_number+1,clock_timestamp());
  end if;
  return true;
end; $$;

-- All manual mutations lock the room first, matching autosave/STOP and finalization.
create function private.lock_manual_review(p_round uuid) returns public.rooms
language plpgsql security definer set search_path='' as $$
declare r public.rooms; q public.rounds;
begin
  select room.* into r from public.rooms room join public.rounds rd on rd.room_id=room.id where rd.id=p_round for update of room;
  if auth.uid() is null or not found or not private.is_member(r.id) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  select * into q from public.rounds where id=p_round;
  if r.validation_mode<>'manual' or r.game_phase<>'review' or r.current_round<>q.round_number or q.scoring_status='completed' then raise exception 'REVIEW_CLOSED'; end if;
  update private.manual_reviews set last_seen_at=clock_timestamp() where round_id=p_round and user_id=auth.uid();
  return r;
end; $$;

create function public.set_manual_score(p_round uuid,p_user uuid,p_category uuid,p_points integer,p_revision integer) returns integer
language plpgsql security definer set search_path='' as $$
declare r public.rooms; v private.manual_reviews; a private.manual_scores;
begin
  r:=private.lock_manual_review(p_round);
  if p_user is distinct from auth.uid() and r.host_id is distinct from auth.uid() then raise exception 'SCORE_FORBIDDEN'; end if;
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

create function public.confirm_manual_scores(p_round uuid,p_revision integer) returns boolean
language plpgsql security definer set search_path='' as $$
declare r public.rooms; v private.manual_reviews;
begin
  select room.* into r from public.rooms room join public.rounds rd on rd.room_id=room.id where rd.id=p_round for update of room;
  if auth.uid() is null or not found or not private.is_member(r.id) then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  select * into v from private.manual_reviews where round_id=p_round and user_id=auth.uid();
  if not found then raise exception 'PLAYER_NOT_FOUND'; end if;
  if exists(select 1 from public.rounds where id=p_round and scoring_status='completed') then return true; end if;
  r:=private.lock_manual_review(p_round);
  if p_revision is null or p_revision<>v.revision then raise exception 'REVISION_CONFLICT'; end if;
  if exists(select 1 from private.manual_scores where round_id=p_round and user_id=auth.uid() and points is null) then raise exception 'SCORES_INCOMPLETE'; end if;
  update private.manual_reviews set confirmed_revision=revision,last_seen_at=clock_timestamp() where round_id=p_round and user_id=auth.uid();
  update public.rooms set updated_at=clock_timestamp() where id=r.id;
  return private.finalize_manual_round(p_round);
end; $$;

create function public.resolve_absent_reviewer(p_round uuid,p_user uuid,p_revision integer) returns boolean
language plpgsql security definer set search_path='' as $$
declare r public.rooms; v private.manual_reviews;
begin
  r:=private.lock_manual_review(p_round);
  if r.host_id is distinct from auth.uid() or p_user=auth.uid() then raise exception 'HOST_ONLY'; end if;
  select * into v from private.manual_reviews where round_id=p_round and user_id=p_user;
  if not found then raise exception 'PLAYER_NOT_FOUND'; end if;
  if p_revision is null or p_revision<>v.revision then raise exception 'REVISION_CONFLICT'; end if;
  if v.last_seen_at>clock_timestamp()-interval '90 seconds' and exists(select 1 from public.players where room_id=r.id and user_id=p_user) then raise exception 'PLAYER_ACTIVE'; end if;
  update private.manual_scores set points=0 where round_id=p_round and user_id=p_user and points is null;
  update private.manual_reviews set confirmed_revision=revision,host_confirmed=true where round_id=p_round and user_id=p_user;
  update public.rooms set updated_at=clock_timestamp() where id=r.id;
  return private.finalize_manual_round(p_round);
end; $$;

create function public.take_over_review_host(p_round uuid) returns void
language plpgsql security definer set search_path='' as $$
declare r public.rooms;
begin
  r:=private.lock_manual_review(p_round);
  if not exists(select 1 from private.manual_reviews where round_id=p_round and user_id=auth.uid()) then raise exception 'PLAYER_NOT_FOUND'; end if;
  if r.host_id=auth.uid() then return; end if;
  if exists(select 1 from private.manual_reviews where round_id=p_round and user_id=r.host_id and last_seen_at>clock_timestamp()-interval '90 seconds') then raise exception 'HOST_ACTIVE'; end if;
  update public.rooms set host_id=auth.uid(),updated_at=clock_timestamp() where id=r.id;
  update private.manual_reviews set last_seen_at=clock_timestamp() where round_id=p_round and user_id=auth.uid();
end; $$;

create function public.set_validation_mode(p_room uuid,p_mode text) returns void
language plpgsql security definer set search_path='' as $$
declare r public.rooms;
begin
  select * into r from public.rooms where id=p_room for update;
  if auth.uid() is null or not found or r.host_id is distinct from auth.uid() or not private.is_member(p_room) then raise exception 'HOST_ONLY'; end if;
  if r.status<>'waiting' then raise exception 'GAME_STARTED'; end if;
  if p_mode is distinct from 'manual' then raise exception 'AI_UNAVAILABLE'; end if;
  update public.rooms set validation_mode=p_mode,updated_at=clock_timestamp() where id=p_room;
end; $$;

-- Reuse the previous authorized private snapshot, then reveal only completed
-- manual rounds. No active-round opponent answers enter the response/publication.
alter function public.get_game(text) rename to game_snapshot_v41;
alter function public.game_snapshot_v41(text) set schema private;
revoke all on function private.game_snapshot_v41(text) from public,anon,authenticated;
create function public.get_game(p_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare snapshot jsonb; r public.rooms; reviews jsonb;
begin
  snapshot:=private.game_snapshot_v41(p_code);
  select * into r from public.rooms where id=(snapshot->'room'->>'id')::uuid;
  if r.validation_mode<>'manual' then return snapshot; end if;
  update private.manual_reviews v set last_seen_at=clock_timestamp()
    from public.rounds q where v.round_id=q.id and q.room_id=r.id and q.round_number=r.current_round and r.game_phase='review' and v.user_id=auth.uid();
  select coalesce(jsonb_agg(jsonb_build_object('round_id',v.round_id,'user_id',v.user_id,'nickname',p.nickname,
    'revision',v.revision,'confirmed',v.confirmed_revision=v.revision,'host_confirmed',v.host_confirmed,
    'absent',v.last_seen_at<=clock_timestamp()-interval '90 seconds' or not exists(select 1 from public.players where room_id=r.id and user_id=v.user_id),
    'total',(select coalesce(sum(s.points),0) from private.manual_scores s where s.round_id=v.round_id and s.user_id=v.user_id),
    'scores',(select jsonb_agg(jsonb_build_object('category_id',s.category_id,'answer',s.answer,'points',s.points,'empty',private.normalize_answer(s.answer)='') order by c.display_order)
      from private.manual_scores s join public.categories c on c.id=s.category_id where s.round_id=v.round_id and s.user_id=v.user_id)) order by q.round_number,p.nickname,v.user_id),'[]'::jsonb)
    into reviews from private.manual_reviews v join public.rounds q on q.id=v.round_id join private.round_participants p on p.round_id=v.round_id and p.user_id=v.user_id
    where q.room_id=r.id and q.status='completed';
  return snapshot||jsonb_build_object('viewer_id',auth.uid(),'manual_reviews',reviews);
end; $$;

revoke all on function private.enqueue_validation(uuid),private.lock_manual_review(uuid),private.finalize_manual_round(uuid) from public,anon,authenticated;
revoke all on function public.get_game(text),public.set_manual_score(uuid,uuid,uuid,integer,integer),public.confirm_manual_scores(uuid,integer),public.resolve_absent_reviewer(uuid,uuid,integer),public.take_over_review_host(uuid),public.set_validation_mode(uuid,text) from public,anon;
grant execute on function public.get_game(text),public.set_manual_score(uuid,uuid,uuid,integer,integer),public.confirm_manual_scores(uuid,integer),public.resolve_absent_reviewer(uuid,uuid,integer),public.take_over_review_host(uuid),public.set_validation_mode(uuid,text) to authenticated;
notify pgrst, 'reload schema';
commit;
