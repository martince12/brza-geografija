-- Run separately AFTER the Phase 3 migration, with explicit deployment approval.
-- Enable Supabase Cron / pg_cron in Integrations first (Postgres 15.1.1.61+).
select cron.schedule('brza-game-tick', '1 second', 'select private.tick_games();');
-- Verify after a game begins:
select jobid,jobname,schedule,active from cron.job where jobname='brza-game-tick';
select status,return_message,start_time,end_time from cron.job_run_details
where jobid=(select jobid from cron.job where jobname='brza-game-tick') order by start_time desc limit 10;
