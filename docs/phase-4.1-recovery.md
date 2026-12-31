# Phase 4.1 findings and manual rollout

## Findings and confidence

- **Reproduced local SQL defect, not a proven attribution of the old hosted incident:** `complete_validation_job` selected `DISTINCT` answer/cache rows together with `clock_timestamp()` for their expiry. When multiple players supplied the same uncached answer and the timestamps differed, these were still distinct rows with the same cache primary key. PostgreSQL raised `21000: ON CONFLICT DO UPDATE command cannot affect row a second time`. The entire scoring/cache transaction rolled back. The old RPC transport reduced this to `WORKER_ERROR`, and the next attempt could spend another Gemini request. Reproduced using the original migration; the regression test forces timestamp differences because PGlite's clock resolution can otherwise hide it. The new migration uses one statement timestamp for cache expiry.
- **Hosted API_ERROR cause remains unknown.** The old code mapped non-400/403/404/429 HTTP errors, network failures and JSON decoding errors to the same label. Without the original status or runtime log, provider overload, network failure, and non-JSON upstream responses cannot be distinguished. Unsupported model/key/schema normally produced MODEL_UNAVAILABLE rather than API_ERROR, but RPC schema/auth errors all became WORKER_ERROR. Check the new diagnostics before deciding what to repair.
- User-provided logs cover **2026-12-29 20:35:08–20:48:31 UTC**: 79 invocations, all HTTP 200, 21 boot/shutdown events, no error details. The failed jobs' next-attempt times were around 20:29/20:30, before this window. HTTP 200 indicated a handled invocation, including `idle` or `deferred`, not successful scoring. Jobs at five attempts were no longer claimable, explaining why further scheduled invocations could not finish them.
- `api_requests=14`, `daily_limit=20`, no active lease/cooldown and zero quota failures **do not indicate local quota exhaustion**. The counter reserved attempts before metadata/generation and counted failures. It is not a measurement of successful Gemini generations or actual tokens. Actual historical token usage cannot be reconstructed from these counters.
- A second transport flaw parsed every successful RPC as JSON, although a void RPC can return HTTP 204. This could turn a successful failure-report RPC into another error. Empty successful void responses are now accepted. This does not, by itself, prove the cause of the stored WORKER_ERROR.

## Implemented changes

- New additive migration `supabase/migrations/202612310001_validation_reliability.sql`; previous migrations are unchanged. It fixes duplicate cache inserts, adds private staged decisions, allows two fenced job leases, accepts variable token reservations, and adds participant-only completed-game history. It does not reset counters, requeue failed jobs or change the scheduler.
- After exact ID/boolean validation, Gemini decisions are stored in a separate private transaction before scoring. A subsequent completion failure reuses those decisions. One immediate, idempotent **database-only** replay handles a lost completion response. If the staging transaction itself never commits, a later retry can still require a provider call; external API calls cannot be made transactional.
- Configuration, unavailable-model/auth and malformed-output failures stop that job for operator repair instead of spending all five generation attempts. Transient network/server failures keep the bounded existing backoff. Quota deferrals remain pending and do not exhaust the failure counter; no failed response is cached as an invalid answer.
- `gemini.ts` contains the provider prompt, request preparation, HTTP handling and decoding. `worker.ts` uses a small `ValidationProvider` interface; `rpc.ts`, `validation.ts` and `diagnostics.ts` are separate. No Jev integration or fallback was added. The configured production model is explicitly restricted to the existing `gemini-3.5-flash-lite`.
- Prompt shortened without removing Macedonian spelling rules, independent `{id,letter,category,answer}` objects, non-geographic/custom categories, category-specific decisions, injection resistance or exact output IDs. Output remains schema-constrained JSON booleans. Small batches get 512 output tokens; larger batches get 64 tokens per unique item up to 8,192. `MINIMAL` thinking is explicit. There are no tools, paid processing modes or additional token-count calls.
- Each request reserves its **actual full UTF-8 JSON body byte count + output cap + 512 framing allowance**, rather than always 72,192. This remains a conservative estimate, not an exact tokenizer. Provider input/output/thinking/total token counters are logged when supplied. The upper request cap remains 64,000 bytes. Existing reservations keep their old conservative amount; uncertain/failed attempts are not refunded. RPM, rolling TPM and Pacific-midnight RPD checks remain atomic and bounded by **5 / 250,000 / 20**. Configurable TPM now permits 1,024–250,000; choose a value large enough for the application's batches.
- No metadata GET on the hot path; verify model availability manually during setup. The scheduler checks every two seconds **but invokes Edge only when an eligible job exists and fewer than two jobs are leased**. This removes up to ten seconds of scheduler delay and avoids serializing every room behind one slow generation or invoking Edge continuously on an empty/failed queue. The claim RPC still enforces concurrency and the reservation RPC enforces aggregate quotas.
- The 15-second intermission is a **target**, not a guarantee. With quota available and no backlog, a useful hosted target is ≤2 seconds dispatch + provider work + database completion within the remaining ~13 seconds. Actual warm/cold provider latency, concurrent calls and token counts must be measured after deployment. A 35-second provider timeout still allows slow successful responses instead of prematurely retrying at 15 seconds. The 20 RPD limit necessarily defers sufficiently busy games to another day.
- Completed games show an explicit stopped/delayed state, with no final winner until every round is scored. Failed/final completion screens stop automatic polling; focus/reopening rechecks the snapshot. Pending completion polls every 15 seconds. Home navigation never submits a retry. The home page lists up to 20 completed games for the authenticated participant. Returning home, starting another game, or leaving membership does not remove completed-game access. Authentication remains required; clearing cookies, signing out or deleting the anonymous auth account cannot preserve guest identity across devices.

## Sanitized diagnostics

Edge console emits JSON events `rpc`, `provider`, `validation`, and `job`. Filter by `round_id` and time. Logs contain only allowed operational fields:

- `stage`: claim, prepare, reserve, generate, decode, stage, restore, complete;
- RPC name, HTTP status, allowlisted SQLSTATE/PostgREST code, allowlisted provider status;
- duration in milliseconds, categorical network/timeout/invalid-JSON outcome;
- item count, input bytes, reserved tokens, output cap, and numeric provider token usage;
- safe finish-reason categories such as MAX_TOKENS or SAFETY.

There are no raw exceptions/stacks, headers, URLs, keys, prompts, answers, user IDs/nicknames, response messages/details, model reasoning or response bodies in these application logs. Round UUIDs are operational correlation IDs. HTTP 200 still means the invocation was handled; check the `job.outcome` and database status. A claim/failure-report infrastructure failure returns 503. Platform-generated logs are controlled by Supabase.

Examples: RPC `complete_validation_job`, HTTP 400, `rpc_code=21000` identifies the duplicate-row failure; `PGRST202` points to a missing/stale RPC signature; provider HTTP 503 with `provider_code=UNAVAILABLE` identifies a provider error rather than SQL. Never infer these codes from the old broad labels.

## Exact manual deployment order

Run these steps yourself after reviewing the diff. No commands below have been applied to hosted services.

1. Pause the existing worker schedule in Supabase SQL Editor:

   ```sql
   select cron.alter_job(jobid, active := false)
   from cron.job where jobname='brza-validation-worker';
   select round_id,status,lease_until from private.validation_jobs
   where status='processing' and lease_until>clock_timestamp();
   ```

   Wait for any active invocation to finish or its 120-second lease to expire. Do not clear a live lease. Keep `brza-game-tick` running. Copy the read-only diagnostics below for comparison.

2. Apply **only** `supabase/migrations/202612310001_validation_reliability.sql` in SQL Editor. Do not reapply Phase 2/3/4 migrations or run an unrestricted `db push` against manually applied history. The migration reloads PostgREST's schema cache and changes the reservation signature. Verify:

   ```sql
   select to_regprocedure('public.reserve_validation_request(uuid,uuid,integer)'),
          to_regprocedure('public.stage_validation_result(uuid,uuid,jsonb,text)'),
          to_regprocedure('public.list_completed_games()');
   select api_day,api_requests,daily_limit,rpm_limit,tpm_limit,api_retry_at
   from private.validation_worker_state;
   ```

   Compare counters to step 1; the migration must not reset them. Do not run the old function bundle with the new schema.

3. Keep existing server-only secrets: `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`, `VALIDATION_WORKER_SECRET`. Do not copy them into code or logs. Manually deploy the updated bundle:

   ```sh
   supabase functions deploy validate-round --project-ref YOUR_PROJECT_REF
   ```

   `supabase/config.toml` retains `verify_jwt=false`; the handler still requires the private `x-worker-secret`. Confirm an unauthenticated POST returns 401. If checking model access, use Google's model metadata endpoint in a secure operator environment without logging the key; do not switch models or enable billing on failure. Metadata verification does not consume a generation batch.

4. Deploy the updated Next.js app using your normal process. No new public environment variables are required. Verify a participant sees completed games and an unrelated guest sees none. Keep the same anonymous session to reopen results.

5. Run `supabase/setup/validation_scheduler.sql`. This updates the existing named schedule to two seconds and adds the eligible-job filter. Re-enable explicitly if your cron version retained the disabled state:

   ```sql
   select cron.alter_job(jobid, active := true)
   from cron.job where jobname='brza-validation-worker';
   select jobid,jobname,schedule,active from cron.job where jobname='brza-validation-worker';
   ```

   An all-failed queue should produce no new worker invocations. Ordinary pending jobs may now run; previously failed jobs remain failed. Check the runtime JSON logs, not only `net._http_response` or HTTP 200.

## Recovery: inspect first, then one chosen job

These queries contain no submitted answers or secret values:

```sql
select j.round_id,q.round_number,j.status,j.attempts,j.last_error,j.next_attempt_at,
       j.lease_until,(j.staged_results is not null) as has_staged_decisions,
       q.validation_status,q.scoring_status
from private.validation_jobs j join public.rounds q on q.id=j.round_id
where j.status<>'completed' order by j.created_at;
select api_day,api_requests,daily_limit,rpm_limit,tpm_limit,api_retry_at,quota_failures
from private.validation_worker_state;
select count(*) as minute_requests,coalesce(sum(tokens),0) as reserved_minute_tokens
from private.validation_request_budget where reserved_at>clock_timestamp()-interval '60 seconds';
```

For the **old WORKER_ERROR job**, inspect whether uncached answer groups were shared, without exposing their text:

```sql
select count(*) as duplicate_unresolved_groups
from (select category_key,normalized_answer from private.answer_results
      where round_id='CHOSEN_ROUND_UUID'::uuid and valid is null
      group by category_key,normalized_answer having count(*)>1) groups;
```

Duplicates are consistent with the reproduced defect, not proof of the historical failure. For the old API_ERROR job there is no sufficient historical status evidence: first verify deployment/configuration, current provider availability and remaining budget. If the original cause is still unknown, an operator may explicitly authorize **one diagnostic attempt** of one selected job after the fixed deployment. Do not requeue all failed jobs. This may consume one of the remaining six daily reservations if there are no staged decisions or cache hits. To permit only one attempt, preserve existing diagnostics and set `attempts=4`:

```sql
begin;
update private.validation_jobs
set status='retry',attempts=4,next_attempt_at=clock_timestamp(),lease_token=null,lease_until=null
where round_id='CHOSEN_ROUND_UUID'::uuid and status='failed'
  and (lease_until is null or lease_until<=clock_timestamp())
returning round_id,status,attempts,last_error,(staged_results is not null) as has_staged_decisions;
commit;
```

If zero rows return, investigate rather than broadening the update. Watch that round's runtime events and verify `scoring_status='completed'` and unchanged totals on duplicate completion. If it fails again, stop and fix the logged stage/code; do not repeat the update blindly. Quota denials still wait automatically without consuming the allowed failure attempt. Do not reset `api_requests`, delete reservations, clear a quota cooldown or switch to a paid API. Repeat for the other job only after understanding the first attempt and checking remaining quota. Reopen/focus the game's page to see recovered final results.

## Validation and sources

Local verification: **40 automated tests passed**, lint and Next/Edge type checks passed, and the production build passed. Tests cover duplicate-cache rollback and additive migration recovery, unchanged quota counters, staged-result reuse without AI, duplicate completion replay, two fenced leases, variable rolling token budgets (including a single request exceeding the configured cap), exact response IDs, safe RPC/provider logs, 204/timeout handling, private history and completed-game access after all members leave. A two-profile Chrome test with local SQL and mocked Gemini passed stopped 1/3 validation, return home, history reopening, final results after local recovery and 320/390/1366px overflow checks; mobile failure/history screenshots were visually inspected. A one-answer sample reserves 3,784 tokens (2,760 full body bytes + 512 output + 512 framing), versus the old 72,192. This is a reservation comparison, not measured Gemini token usage. These tests do not establish live accuracy or a hosted latency guarantee.

References: [Gemini model](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [thinking configuration](https://aistudio.google.com/docs/thinking), [Supabase runtime logs](https://supabase.com/docs/guides/functions/logging), [Edge limits](https://supabase.com/docs/guides/functions/limits). Hosted rollout, actual token/latency measurement and operator-selected recovery remain manual.
