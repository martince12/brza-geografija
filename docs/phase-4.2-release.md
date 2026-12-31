# Phase 4.2 manual MVP release

This release makes manual review the default for new rooms and existing waiting rooms. STOP and timed play remain separate settings. AI validation is unavailable in the public room configuration. Existing active/completed AI games, validation jobs, cache entries and quota counters are preserved. Nothing in this implementation applies hosted migrations, changes hosted schedules, deploys, commits or pushes.

## Behavior and implementation

- Completed manual rounds enter an untimed review. Answers freeze and become visible to participants by category; active opponents' answers remain private. Empty answers receive 0. Every nonempty answer requires an explicit 0/5/10/20 selection.
- Players, including the host, can modify only their own scores. Database RPCs check membership, ownership, allowed scores and revision numbers. A changed score clears that player's confirmation. Totals update through room notifications and the existing two-second polling fallback. Host-controlled absent-player recovery remains a separate operation.
- All current confirmations finalize scores under the room lock exactly once. The next round uses the existing three-second roulette; the final round produces saved standings, shared ranks, round totals and category details.
- After 90 seconds without review reads/actions, the host may explicitly confirm an absent player, retaining assigned scores and setting unassigned scores to 0. A departed member can be resolved immediately. A participating player can explicitly take over an inactive host's role after the same interval. These operations require confirmation in the UI and are enforced server-side. This is an inactivity threshold, not proof of disconnection. Returning players can edit before finalization, clearing any host confirmation.
- Home lists completed matches for the same anonymous identity, with separate match URLs (`/game/CODE?match=UUID`). Results remain accessible after leaving a completed room or playing another match. Clearing cookies, changing browsers or losing that identity loses access.
- Play Again returns the caller to the same room ID and code. The first returning player hosts a new waiting lobby; other previous players are not enrolled automatically. Each must opt in before the next match starts. Readiness resets, settings remain editable, and the existing minimum-two/all-ready rule starts play. Retry requests do not reset readiness or create another match. A late opt-in after play starts is rejected. An obsolete match's button cannot reset a newer game. A replay lobby emptied before starting can be reopened by another eligible returning player.
- Manual rounds cannot enqueue AI work. No Gemini key, Edge Function invocation or AI quota is needed for manual gameplay. The existing provider implementation and limits (5 RPM, 250,000 TPM, 20 RPD), cache and recovery machinery remain unchanged for historical AI games.

Main additions: `supabase/migrations/202701010001_manual_validation.sql`, `src/features/game/manual-review.tsx`, and `tests/manual-scoring.test.mjs`. Game/lobby models, RPC types, review routing, round-end audio and responsive styles integrate these additions. The migration filename follows the previous migration's ordering; it is not a deployment timestamp.

## Manual Supabase deployment

1. Take the normal database backup and review the migration. Check which migrations are already installed; SQL Editor executions may not appear in CLI migration history. Do not rerun installed migrations or run an unreviewed bulk push.
2. For a project already through Phase 4.1, apply `supabase/migrations/202701010001_manual_validation.sql`, then `supabase/migrations/202701020001_replay_and_self_scoring.sql`. If the first Phase 4.2 migration is already installed, apply only the second. Run each entire file in SQL Editor as administrator. They are transactional. On an error, issue `ROLLBACK`, fix the cause and retry the complete file. Do not edit or reapply the older migrations. The correction migration backfills match IDs and scopes rounds, categories and totals by match; it retains historical answers, scores, participants and AI jobs.
3. For a fresh project, enable anonymous sign-ins, then apply these files once, in order:
   - `202612280001_multiplayer_lobby.sql`
   - `202612290001_game_engine.sql`
   - `202612300001_validation_scoring.sql`
   - `202612310001_validation_reliability.sql`
   - `202701010001_manual_validation.sql`
   - `202701020001_replay_and_self_scoring.sql`
4. Enable Supabase Cron and run `supabase/setup/game_scheduler.sql` if the core scheduler has not been installed. Keep `brza-game-tick` active. Do not run `validation_scheduler.sql` for the manual MVP. No AI worker deployment or Vault secret setup is required for a fresh manual installation.
5. On an existing AI installation, pause only its validation schedule using the following administrator SQL. Do not delete jobs, reset counters, clear leases, retry failed work or alter the game tick:

```sql
select cron.alter_job(jobid, active := false)
from cron.job where jobname = 'brza-validation-worker';

select jobid, jobname, schedule, active
from cron.job
where jobname in ('brza-validation-worker', 'brza-game-tick');
```

Pausing cron does not cancel an invocation already running. Allow existing work to finish before recording a baseline. Historical AI games may remain pending while the worker is paused; they are not converted to manual scores. Investigate those separately using [Phase 4.1 recovery](phase-4.1-recovery.md), without blindly retrying them. Do not re-enable the AI schedule as part of this release.

6. Keep only `rooms` published for game state notifications. Do not publish answers/manual score tables or expose the `private` schema. Preserve private Realtime authorization and disable public channel access as described in the README.
7. Confirm schema/defaults and take a job-count baseline:

```sql
select column_default from information_schema.columns
where table_schema = 'public' and table_name = 'rooms'
  and column_name = 'validation_mode'; -- 'manual'

select validation_mode, status, count(*)
from public.rooms group by validation_mode, status;

select count(*) as existing_ai_jobs from private.validation_jobs;
```

After a new manual game, verify its mode and absence of AI jobs (replace the room UUID):

```sql
select id, validation_mode, status, game_phase from public.rooms
where id = 'REPLACE_WITH_ROOM_UUID'::uuid;

select count(*) as manual_game_ai_jobs
from private.validation_jobs j join public.rounds q on q.id = j.round_id
join public.rooms r on r.id = q.room_id and r.match_id = q.match_id
where r.id = 'REPLACE_WITH_ROOM_UUID'::uuid; -- 0 for the current manual match
```

Use counts/statuses for diagnostics; avoid exporting player answers. Other historical AI work can change global counts until existing invocations finish.

## Manual Vercel deployment

1. Review the working tree and commit/push the intended release yourself. Import the repository in Vercel, select **Next.js**, and use the directory containing `package.json` as Root Directory. Keep automatic output-directory detection. Use `npm ci` to install and `npm run build` to build.
2. Set the following variables for the intended Production and Preview environments before building:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_SUPABASE_PUBLISHABLE_KEY
```

Use the intended backend for each environment; Preview can use a separate staging project with the same migrations. Never put service-role keys, database passwords, Gemini keys or worker credentials in Vercel public variables. `.env.example` contains placeholders; `.env.local` stays untracked.
3. In Supabase Authentication, enable **Anonymous Sign-Ins**. Set **URL Configuration → Site URL** to the final HTTPS production URL. Add the exact production URL, any authorized stable preview URL and `http://localhost:3000` to the redirect allowlist as needed. Anonymous login itself does not use a redirect, but these settings should match the deployment.
4. Trigger deployment manually in Vercel. Environment changes require a new build/deployment because `NEXT_PUBLIC_*` values are bundled into the browser. Run the staging acceptance checks below before promoting the release or sharing it broadly.

References: [Vercel Next.js](https://vercel.com/docs/frameworks/full-stack/nextjs), [environment variables](https://vercel.com/docs/environment-variables), [Supabase anonymous authentication](https://supabase.com/docs/guides/auth/auth-anonymous).

## Verification and remaining hosted checks

Local automated verification: 50 tests passed, including the existing game engine and AI regression tests. ESLint, application/worker TypeScript checks and the Next.js production build also passed. New database tests execute the real migrations in PGlite and cover active-answer privacy, frozen review, self-only scoring (including host denial), empty/nonempty scoring, stale revisions, self-correction invalidation, queued simultaneous confirmations, idempotent finalization, timed expiry, room UPDATE signals, departed/returning players, host takeover, ties and zero AI jobs/API reservations. Replay tests complete three matches in one room, change categories between matches, verify opt-in/readiness/retry behavior, and check participant-only historical results. A separate upgrade test completes preserved AI jobs after a manual replay begins, without mixing totals.

A local two-browser-session run against the migrated fixture database verified self-only controls, score synchronization via polling, self-correction/reconfirmation, refresh, three-round progression, tied standings, home/reopen, same-code opt-in replay, editable lobby settings, readiness and archived result URLs, with zero AI jobs/requests. Review layouts were checked at 320/390/1366px and results at 320/1366px with no horizontal overflow or browser page errors. This is not a hosted Supabase Realtime or genuine multi-connection contention test.

Run locally:

```sh
npm ci
npm test
npm run lint
npm run typecheck
npm run build
```

Tests require Node 22.6+ with type stripping. Before release, use independent guest browser profiles against staging:

1. Create/join a manual room; confirm both STOP and timed configurations work. Verify opponent answers cannot be fetched while active, and all frozen answers appear in review.
2. Assign 0/5/10/20, confirm empty answers stay 0 and incomplete scores prevent confirmation. Check score/total updates through hosted Realtime, then repeat with WebSocket connectivity disabled to verify polling recovery.
3. Confirm as one player, edit that player's own score and verify confirmation clears. Attempt to modify another player's score as both host and non-host; both must fail. Race final confirmations across profiles and verify one next round and one set of totals.
4. Refresh/reconnect during review. Close a player tab, wait 90 seconds and resolve explicitly as host. Close the host tab and test explicit takeover after 90 seconds. Check a returning participant can correct unfinalized scores.
5. Complete three rounds with a tie. Verify final category/round totals, home/reopen after leaving, and play again. Inspect 320px mobile and desktop. Confirm the manual game's AI-job count is zero and the AI cron remains inactive while the game tick stays active.
6. Choose Play Again in only one profile: verify the same code, one unready participant and editable settings. Opt in from a second profile, ready both and verify a new game starts. The remaining profile must stay outside the new game and retain its old results. Complete another match, then open both matches from home and verify independent totals and category names.

Known MVP limits: self-scoring relies on the group's agreement; there is no vote, dictionary or automated correctness check. Inactivity recovery is explicit and cannot finish a review when nobody is present. Anonymous identity is browser-bound. Auth abuse protection and rate limits need operational review before broad public traffic; enabling CAPTCHA also requires a client challenge integration, which is not included here. Historical AI failures retain their prior recovery requirements.

## Correction rollout and changed files

Apply `202701020001_replay_and_self_scoring.sql` after the first Phase 4.2 migration, then deploy this frontend manually and refresh existing tabs. No new environment variables, worker deployment or scheduler changes are needed. Keep the AI scheduler paused and the core game scheduler active. The older frontend's history links cannot distinguish repeated matches, so deploy the matching frontend before enabling replay for players. Verify the staging checks above. Do not revert the match-scoped schema or reapply earlier migrations.

Files changed for these two corrections:

- `supabase/migrations/202701020001_replay_and_self_scoring.sql` (new)
- `src/features/game/manual-review.tsx`, `play-again.tsx` (new), `game.tsx`, `use-game.ts`, `completed-games.tsx`
- `src/app/game/[code]/page.tsx`
- `src/features/lobby/model.ts`, `src/lib/supabase/database.types.ts`
- `tests/manual-scoring.test.mjs`, `tests/replay.test.mjs` (new)
- `README.md`, `docs/phase-4.2-release.md`

Rollback: keep the additive schema and saved data. If frontend rollback is necessary, first stop admitting new games and resolve active manual reviews; the previous frontend does not understand the review phase. Do not drop manual tables or revert the migration to force compatibility.
