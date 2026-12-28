-- Run AFTER the migration in a disposable Supabase project's SQL editor.
-- All fixtures are rolled back. This is a real DB test, not a browser mock.
begin;
insert into auth.users(id,is_anonymous) values
 ('11111111-1111-4111-8111-111111111111',true),
 ('22222222-2222-4222-8222-222222222222',true),
 ('33333333-3333-4333-8333-333333333333',true);
create function pg_temp.assert_true(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAILED: %',label; end if; end; $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.create_room('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Ѓорѓи',5,60,'stop',2,array['Држава','Град']);
select pg_temp.assert_true((select count(*)=1 from public.players),'host membership');
select pg_temp.assert_true((select count(*)=2 from public.categories),'categories inserted');
select pg_temp.assert_true(public.create_room('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Ѓорѓи',5,60,'stop',2,array['Држава','Град'])=(select code from public.rooms),'idempotent creation');
select set_config('test.room_code',(select code from public.rooms),true);
-- Direct writes must be denied even to the host.
do $$ begin
  begin update public.rooms set max_players=12;
    raise exception 'FAILED: direct room update allowed';
  exception when insufficient_privilege then null; end;
  begin insert into public.players(room_id,user_id,nickname) values('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','22222222-2222-4222-8222-222222222222','Измама');
    raise exception 'FAILED: identity injection allowed';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select pg_temp.assert_true((select count(*)=0 from public.rooms),'outsider cannot read rooms');
select pg_temp.assert_true((select count(*)=0 from public.players),'outsider cannot read players');
select pg_temp.assert_true((select count(*)=0 from public.categories),'outsider cannot read categories');
select pg_temp.assert_true(public.get_lobby(current_setting('test.room_code')) is null,'outsider cannot read snapshot');
do $$ begin
  begin perform public.join_room(current_setting('test.room_code'),'ѓорѓи');
    raise exception 'FAILED: duplicate nickname allowed';
  exception when raise_exception then if sqlerrm<>'NICKNAME_TAKEN' then raise; end if; end;
end $$;
select public.join_room(lower(current_setting('test.room_code')),'Ана');
select public.join_room(current_setting('test.room_code'),'Друго име');
select pg_temp.assert_true((select count(*)=2 from public.players),'join retry does not duplicate membership');
select pg_temp.assert_true((select nickname='Ана' from public.players where user_id=auth.uid()),'join retry preserves identity');
do $$ begin
  begin perform public.update_room('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',3,30,'timed',3,array['Река']);
    raise exception 'FAILED: guest changed settings';
  exception when raise_exception then if sqlerrm<>'HOST_ONLY' then raise; end if; end;
end $$;
select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
do $$ begin
  begin perform public.join_room(current_setting('test.room_code'),'Марко');
    raise exception 'FAILED: full room joined';
  exception when raise_exception then if sqlerrm<>'ROOM_FULL' then raise; end if; end;
end $$;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select public.update_room('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',10,90,'timed',3,array['Река','Животно']);
select pg_temp.assert_true((select rounds_count=10 and round_duration=90 and game_mode='timed' from public.rooms),'host settings update');
select public.leave_room('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
select pg_temp.assert_true((select count(*)=0 from public.rooms),'departed member loses access');
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
select pg_temp.assert_true((select host_id=auth.uid() from public.rooms),'earliest remaining player becomes host');
select public.leave_room('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
select public.leave_room('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
reset role;
select pg_temp.assert_true((select status='closed' and host_id is null from public.rooms where id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),'empty room closed');
select pg_temp.assert_true((select count(*)=0 from public.players where room_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),'empty room has no players');
rollback;
