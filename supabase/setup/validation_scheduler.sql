-- Run only after approved migration, Edge deployment, and Vault secret setup.
-- Enable pg_net and pg_cron in Integrations. In Vault create:
--   validation_project_url: https://YOUR_PROJECT_REF.supabase.co
--   validation_worker_secret: same 32+ character random secret as the Edge secret
-- Never put actual secrets in this file, browser variables or source control.
select cron.schedule('brza-validation-worker','2 seconds', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='validation_project_url') || '/functions/v1/validate-round',
    headers := jsonb_build_object('Content-Type','application/json','x-worker-secret',
      (select decrypted_secret from vault.decrypted_secrets where name='validation_worker_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 60000
  )
  -- Do not spend Edge invocations polling an empty, failed, or deferred queue.
  where exists(select 1 from private.validation_jobs
    where attempts<5 and ((status in ('pending','retry') and next_attempt_at<=clock_timestamp())
      or (status='processing' and lease_until<=clock_timestamp())))
    and (select count(*) from private.validation_jobs where status='processing' and lease_until>clock_timestamp())<2;
$job$);
-- Independent from brza-game-tick. Do not change the game's one-second job.
select jobid,jobname,schedule,active from cron.job where jobname='brza-validation-worker';
-- HTTP success is separate from successful cron submission:
select id,status_code,timed_out,error_msg,created from net._http_response order by created desc limit 10;
select status,count(*) from private.validation_jobs group by status;
