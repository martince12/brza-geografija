# Брза Географија

A Macedonian geography party game built with Next.js App Router, strict TypeScript, Tailwind, Framer Motion, Lucide and Supabase. Phase 4.2 makes manual validation the public MVP default: frozen category review, self-only player scoring, confirmations, same-room replay and saved per-match standings. The earlier AI implementation is preserved but unavailable for new public games. The landing page, guest lobby, audio preferences and solo placeholder remain intact.

## Phase 4.2 release setup

Follow [the manual MVP release guide](docs/phase-4.2-release.md) for the exact migration order, pausing only the AI scheduler, Vercel environment/auth setup, tests and hosted acceptance checks. Existing Phase 4.1 projects need the manual-validation migration followed by `202701020001_replay_and_self_scoring.sql`; projects already through the first Phase 4.2 migration need only the latter. The older phase sections below are historical setup references; do not enable the AI scheduler for this release.

## Connect a Supabase project

1. Create a Supabase project and wait for the database to become available.
2. In **Authentication → Sign In / Providers → Anonymous**, enable anonymous sign-ins. No email/password provider or registration UI is required. In **Authentication → URL Configuration**, set the Site URL to `http://localhost:3000` for development and to your HTTPS domain for deployment.
3. In the project's **Connect** dialog or **Settings → API Keys**, copy the Project URL and **publishable key** (the legacy `anon` key also works in the same variable). Never use a secret key, service-role key or JWT signing secret in either variable.
4. Copy `.env.example` to `.env.local` and fill in:
   ```dotenv
   NEXT_PUBLIC_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
   ```
   `.env.local` is ignored by Git. `.env.example` contains no credentials. No privileged key is needed by this application.
5. Open Supabase **SQL Editor**, create a new query, paste the complete contents of `supabase/migrations/202612280001_multiplayer_lobby.sql`, and run it once. It is transactional: fix any error before proceeding. For an existing CLI-managed project, apply the migration with your normal migration workflow instead; do not apply it twice.
6. The migration adds `rooms` to `supabase_realtime`. Check **Database → Publications → supabase_realtime**: `rooms` should be present. Do not add `players` or `categories`; their changes update the parent room and cause members to fetch a fresh authorized snapshot. This avoids publishing deleted player/category rows.
7. The migration also creates member-only policies on `realtime.messages` for private Presence. In **Realtime → Settings**, disable **Allow public access** to enforce private channels. Keep the `private` schema out of the Data API's exposed schemas (the default is `public`). Do not add broad table write grants or permissive RLS/Realtime policies. Review pre-existing policies if applying this to a nonempty project.
8. Run `npm install`, then `npm run dev`. Restart the dev server after changing environment variables. Deployment needs the same two public variables set **before building**, followed by a rebuild/redeploy.
9. Open two independent browser profiles (or separate normal/incognito sessions). Each receives a distinct guest session. Tabs in one profile deliberately share a session and count as one player.

Without configuration, the app still builds and renders. Create/join show a Macedonian availability notice and a safe error on submission; no rooms are simulated.

Supabase documentation: [SSR clients](https://supabase.com/docs/guides/auth/server-side/creating-a-client), [anonymous sign-ins](https://supabase.com/docs/guides/auth/auth-anonymous), [database changes](https://supabase.com/docs/guides/realtime/postgres-changes), [Realtime authorization](https://supabase.com/docs/guides/realtime/authorization).

## Architecture and guarantees

- `src/lib/supabase/`: typed cookie-based browser client, request-specific server client, shared configuration and migration-aligned database types. `src/proxy.ts` refreshes/validates sessions and prevents shared caching of authenticated routes. Only caller-scoped publishable credentials are used.
- `src/features/lobby/`: create/join forms, shared configuration editor, immersive shell, lobby UI, validation, error translation and subscription/recovery hook.
- `src/app/lobby/[code]/`: dynamic lobby route; room codes normalize to uppercase.
- `supabase/migrations/202612280001_multiplayer_lobby.sql`: rooms, players, categories, constraints, indexes, RLS, transactional RPCs and Realtime setup.
- Anonymous auth is created only for create/join and reused thereafter. Missing lobby sessions require joining again; the lobby does not silently invent a replacement identity. Clearing cookies loses the guest identity.
- Clients have member-only SELECT access and **no direct table write privileges**. Definer RPCs derive identity from `auth.uid()`, use an empty search path, and explicitly validate permissions and inputs. Caller identity always comes from the session; manual score target IDs are checked against participation and self-only permissions.
- Room-row locks serialize joins, settings edits and leaves. Capacity and duplicate nicknames are enforced in the database; room codes have a unique constraint with collision retries. Creation requests use a stable request UUID to recover an uncertain response without creating a second room.
- A join retry restores the caller's existing membership before checking capacity/status and never renames another player. Nicknames are trimmed, 2–20 letters/numbers/spaces/underscores/hyphens; uniqueness is case-insensitive within a room. Categories are 1–12 unique names of 2–24 letters/numbers/spaces/hyphens.
- Only the host may change a waiting room's settings. Capacity cannot shrink below current membership. Settings and category replacement commit atomically. Reads use a single authorized snapshot.
- Explicit leave removes membership; starting a replay clears the previous roster and enrolls only players who opt in. The earliest joined remaining player becomes host; ties use player ID. An empty room is marked closed and its host cleared. Closed rooms are retained, cannot be joined, and have no member-readable data.
- Realtime room UPDATE notifications cover joins/leaves, settings/categories, host and status changes. The client refetches after subscription and every 15 seconds, on focus and network restoration to reconcile missed events. Subscriptions, auth listeners, timers and event handlers are cleaned up.
- Presence labels are advisory connection indicators, not an identity/security mechanism. Offline or suspended tabs retain seats. During manual review only, a participant can explicitly take over after 90 seconds of host inactivity. There is no automatic abandonment/expiry policy.
- Phase 4.2 implements manual review and server-authoritative score totals and standings; the earlier automatic validation remains available only for historical AI games. Solo play and advanced statistics remain deferred.

## Verification

```sh
npm run lint
npx tsc --noEmit
npm run build
node --experimental-strip-types --test tests/*.test.mjs
```

The unit tests require Node 22.6+ (the Node 22 type-stripping warning is expected). PGlite is a development-only dependency for executing the real PostgreSQL migrations locally.

### Database tests after connecting

Use a disposable Supabase project for `supabase/tests/lobby_security.sql`. Paste it into SQL Editor after the migration. It impersonates three authenticated guests, checks private reads, direct-write denial, duplicate nickname rejection, retry idempotence, capacity, non-host denial, settings updates, host transfer and empty-room closure, then rolls back all fixtures. A successful run raises no assertion exceptions. If a run aborts in a transaction, issue `ROLLBACK` before retrying. The fixture UUIDs must not already exist.

### Multi-session acceptance checks

1. In profile A create a room with capacity 2, custom categories and a Macedonian nickname. Confirm the host appears once and the code contains six characters.
2. In profile B try A's nickname: expect a duplicate-nickname error. Join with a different name and a lowercase room code; both lobbies should update.
3. Refresh both profiles; verify unchanged user IDs/memberships and no duplicate players. Open another tab in profile A: it must still count as one player.
4. In profile C try to join the full room: expect `ROOM_FULL`. Try reading the room, players and categories using C's authenticated API client: RLS must return no rows. Try `update_room` as B: expect `HOST_ONLY`. Direct table mutations must be denied for every guest, including the host.
5. In A update rounds, time, mode, capacity and categories. Confirm B receives the complete update. Race two independent guest joins for the last seat: only one may succeed and the player count must never exceed capacity. Race a capacity decrease against a join and check the same invariant.
6. Temporarily take B offline, then restore its network and focus the tab. Membership must remain, and the snapshot must catch up. No host transfer should occur from closing A's tab.
7. Reopen A and explicitly leave. B must become host and gain editing controls; A must lose private read access. Have the last player leave: the room must become closed and reject new joins.
8. After applying Phase 3, ready both players to start. Existing members must retain recovery access; new guests must receive GAME_STARTED, and settings edits must fail.
9. Check 320px/390px mobile and 1366px desktop layouts, dialog keyboard focus, copy-code fallback, independent audio toggles and reduced motion.

Phase 2 was manually verified against Supabase by the project owner. Phase 3 was subsequently deployed and manually verified by the project owner. See the Phase 3 verification notes below for the distinction between local SQL testing and hosted integration.

## Operational follow-up

For a public deployment, configure Supabase Auth rate limits and abuse protection appropriate to your project. CAPTCHA requires a corresponding client challenge integration and is not silently enabled here. Room-code admission is invitation-by-code; six-character codes are not passwords. Room creation/admission rate limiting and abandoned-room retention jobs are deployment follow-up work; persistent membership is not deleted by a timer in this phase. Do not delete anonymous auth users that still own room memberships without an explicit room-cleanup procedure.

## Phase 3 deployment (manual, after review)

The already-applied Phase 2 migration is unchanged. No hosted migration or scheduler changes have been performed by this implementation.

1. Review `supabase/migrations/202612290001_game_engine.sql`. After approving deployment, paste the **entire file** into Supabase SQL Editor and run it once as the project administrator. For a CLI-managed deployment, use the normal migration workflow instead; never apply the same migration twice. Do not rerun Phase 2. If an error aborts the transaction, issue `ROLLBACK`, resolve the error, then retry the full file.
2. Enable **Cron / pg_cron** in Supabase Integrations. One-second schedules require Postgres 15.1.1.61 or newer. Run `supabase/setup/game_scheduler.sql` as administrator. It creates/updates the named `brza-game-tick` job. Confirm `active = true` and successful recent entries in `cron.job_run_details`. See [Supabase Cron quickstart](https://supabase.com/docs/guides/cron/quickstart).
3. Keep only `rooms` published for this feature. **Do not publish `round_answers` or `rounds`**, expose the `private` schema, grant guests table writes, or grant guests `private.tick_games()`. The existing private `lobby:<room UUID>` channel signals state changes; answer saves publish no progress signal.
4. Deploy/restart the app using the existing public URL and publishable key. No new secrets or runtime environment variables are required. Verify two independent guest sessions using the checks below before making gameplay available broadly.
5. Monitor scheduler errors and execution lag. The job handles up to 100 due rooms per invocation, using `SKIP LOCKED`. Increase capacity through measured operational tuning if queues form. Disable it with `select cron.unschedule('brza-game-tick');` only for intentional maintenance; browsers are not the required timer service.

Without Cron, authorized snapshot/save requests can repair overdue states, but unattended games do not advance until a request arrives. **Cron setup is required** for the no-connected-player guarantee. Recovery anchors subsequent rounds to original deadlines and can catch up all 15 rounds without extending answering windows.

## Phase 3 implementation map

- `supabase/migrations/202612290001_game_engine.sql`: readiness, room lifecycle fields, `rounds`, private versioned `round_answers`, RLS, locked RPCs and scheduler function. `set_ready` only changes the caller; `update_room` resets everyone's readiness. Every game mutation uses the room lock. `get_game` returns a consistent snapshot and only the caller's answers.
- `src/features/game/model.ts`, `use-game.ts`: typed game snapshots, monotonic server-clock estimate, private Realtime subscription plus two-second reconciliation, focus/network recovery and identity-change handling.
- `src/features/game/answer-draft.ts`, `answer-form.tsx`: 450ms autosave, serialized requests, compare-and-swap revisions, identical-request retries, explicit duplicate-tab conflict resolution and latest-draft STOP. Saved text survives refresh; unsaved offline text is only retained in the mounted round and is never claimed as saved.
- `src/features/game/game.tsx`, `src/app/game/[code]/page.tsx`, `src/app/globals.css`: roulette, responsive inputs, timer, own-answer intermission and completion history. Inputs are not mounted during roulette; the backend does not select/store the letter until activation.
- `src/features/lobby/lobby.tsx`, `model.ts`: readiness UI and automatic routing for playing/completed rooms. No manual Start action.
- `src/lib/audio.ts`, `src/components/settings/audio-provider.tsx`, `src/features/game/use-game-audio.ts`: original short oscillator effects, optional installed Macedonian speech voice, preference handling and per-round/tab cue deduplication. Missing Macedonian voices fall back to effects and visible messages; autoplay still requires browser permission/user interaction. Background music remains the existing reserved preference, without an added music asset.
- `src/lib/supabase/database.types.ts`, `src/proxy.ts`: typed RPC/table additions and session refresh on game routes.
- `tests/game-engine.test.mjs`, `tests/game-client.test.mjs`: PostgreSQL engine/RLS and client queue/timer tests. `package.json`/lockfile add PGlite only as a dev dependency.

Lifecycle: waiting → three-second roulette (no selected letter) → active → completed round plus 15-second intermission → next roulette, or completed game after the final intermission. Selection samples uniformly from all unused Macedonian letters, with a database uniqueness constraint. Round completion reason and timestamps persist. Validation/scoring statuses remain pending; future trusted asynchronous workers can update results independently without delaying play. No AI requests, scores or winners are produced.

## Phase 3 verification and remaining live checks

Local automated tests execute both migrations against PGlite with isolated Auth/Realtime schema fixtures. They cover permissions, hidden letters, readiness/settings resets, unique letters across 15 rounds, authoritative expiry, own-answer reads, invalid answers, revision conflicts, identical retries, atomic latest-draft STOP, timed mode and scheduler catch-up. Client tests cover overlapping saves/STOP, network failure retries, duplicate-tab conflicts, closed-round locking and monotonic countdowns. PGlite serializes connections: queued race tests establish deterministic operation outcomes but **do not establish real multi-connection PostgreSQL lock behavior**.

After approved migration/scheduler setup, verify on Supabase:

1. Create/join in two independent profiles; settings changes reset all ready flags. One ready player cannot start alone. Ready both simultaneously, including a duplicate same-session tab: exactly one round should exist. New joins/settings edits must fail after start.
2. Observe the same letter and deadline in both profiles; before activation, direct round reads show `letter = null` and no answer form. Repeat in reduced-motion mode.
3. Type, refresh and reconnect. Only the caller's saved answers should restore. In another tab of the same identity, race different drafts at one revision: one wins and the stale tab must explicitly reload. Attempt raw API reads/writes as a different guest and verify RLS/direct-write denial.
4. Race two independent valid STOP requests, and STOP against expiry. Exactly one completion reason/timestamp and one intermission must persist. Check the winner's last keystroke is saved atomically. Subsequent saves must be rejected. STOP with blank/whitespace answers or in timed mode must fail.
5. Close every browser during an active round. Check Cron transitions in SQL Editor without opening a client; reopen after the deadline and after an intermission. Verify no extended deadlines, repeated letters or duplicate rounds. Repeat across the final round and recover the own-answer summary.
6. Verify actual private Realtime delivery locks peer UI promptly; disable the socket to verify polling recovery. Check weak-network behavior, mobile keyboard access, 320px layouts, audio preference toggles and announcements on target browsers. An installed Macedonian system voice is platform-dependent.

At the original Phase 3 handoff, hosted Auth/Realtime, pg_cron, concurrent sessions and device-specific speech were unverified. The project owner subsequently deployed and manually tested Phase 3. The Phase 4 deployment status is documented below.

Implementation verification: ESLint, TypeScript and production build passed; all 16 local automated tests passed. A two-profile Chrome integration run used the actual migrations and RPCs in PGlite (fixture Auth and disabled WebSockets), and passed ready/autostart, hidden roulette inputs, matching letters, 320/390/1366px layouts, Enter navigation, autosave/refresh, answer privacy, latest-draft STOP, intermission, timed mode and overdue game completion. Screenshots in the ignored `out/` directory were visually inspected. These results do not substitute for the hosted checks above.

## Phase 4 — Gemini validation and scoring

Phase 3 was deployed and manually tested by the project owner. Phase 4 adds one durable job per completed round, a small Supabase Edge worker, a private knowledge/cache table, transactional scores, own-answer validation during intermission, and final standings after every round is scored. Earlier migrations and the existing `brza-game-tick` scheduler are unchanged.

### Fresh installation, in order

No hosted migrations, function deployments, secret creation, commits or pushes were performed during implementation.

For an already deployed Phase 4 project, use the [Phase 4.1 upgrade guide](docs/phase-4.1-recovery.md) instead of these fresh-install steps.

1. After the Phase 2/3 migrations, apply `supabase/migrations/202612300001_validation_scoring.sql` and then `supabase/migrations/202612310001_validation_reliability.sql`, each once, before deploying the current worker. In SQL Editor run the complete file once as administrator, or use your normal version-controlled migration workflow. Do not rerun earlier migrations. On a transaction error, `ROLLBACK`, fix the cause, and retry the complete new file. The migration creates jobs for existing completed rounds as well as future rounds. Prefer deploying between games. For old rounds, participants are reconstructed from current room membership and saved answers; a departed player who never saved an answer cannot be reconstructed from the old schema.
2. In Google AI Studio, create/use an API key for a **Free Tier project** and inspect that project's actual model quotas. Set these **Supabase Edge Function secrets** in the dashboard (not Next.js environment variables):
   - `GEMINI_API_KEY`: your Gemini Developer API key.
   - `GEMINI_MODEL`: `gemini-3.5-flash-lite` initially.
   - `VALIDATION_WORKER_SECRET`: a new, random, private token of at least 32 characters; use 32 random bytes encoded as hex. For example, generate one locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`, then store it securely. Never commit the generated value.
   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are built-in Edge runtime secrets used only for the worker's trusted RPC calls. They are never included in browser bundles, responses or Gemini requests. Do not add any of these secrets to a `NEXT_PUBLIC_*` variable.
3. Verify model access without a generation request: call `GET https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite` with the key in the `x-goog-api-key` header (not in the URL). Confirm `name`, `supportedGenerationMethods` containing `generateContent`, `inputTokenLimit >= 65536` and `outputTokenLimit >= 8192`. This is a manual setup check; the current worker does not make metadata requests on the processing path. An unavailable/unsupported configured model leaves work pending; it does not silently choose another model.
4. From the repository, using an installed/authenticated Supabase CLI, deploy manually:
   ```sh
   supabase functions deploy validate-round --project-ref YOUR_PROJECT_REF
   ```
   `supabase/config.toml` sets `verify_jwt = false` **for this function only** because it uses the dedicated `x-worker-secret` header. The handler requires that secret and POST before accessing jobs. Guest JWTs and the public publishable key cannot invoke it. Do not remove the in-function authorization check. No new SDK/runtime dependencies are required.
5. Enable **pg_net** in Supabase Integrations; keep the existing **pg_cron** integration enabled. In **Vault**, create exactly these named secrets:
   - `validation_project_url`: `https://YOUR_PROJECT_REF.supabase.co`
   - `validation_worker_secret`: the identical value stored as `VALIDATION_WORKER_SECRET` above.
   Run `supabase/setup/validation_scheduler.sql` in SQL Editor as administrator. It checks for eligible jobs every two seconds and invokes Edge only when work is due. Leave `brza-game-tick` running once per second. Check both the cron job and `net._http_response`: successful cron submission alone does not prove the HTTP function ran successfully.
6. Deploy/restart the Next.js app. Its existing public Supabase URL/key remain the only browser configuration. Complete the hosted checks below before relying on official scores.

Google documents [this model](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite), [model metadata](https://aistudio.google.com/api-reference/models), [structured JSON output](https://aistudio.google.com/docs/structured-output), and [project-specific quotas](https://aistudio.google.com/docs/rate-limits). Supabase documents [scheduled functions and Vault](https://supabase.com/docs/guides/functions/schedule-functions) and [function configuration](https://supabase.com/docs/guides/functions/function-configuration). Model availability is documented, but **access and Free Tier quota for your particular key have not been tested here**. The app cannot disable billing on a Google project: use a Free Tier project and do not enable automatic paid capacity. There is no alternate model, paid-provider fallback, grounding tool, or per-answer API request.

### Phase 4.1 reliability upgrade

**For an existing hosted Phase 4 installation, follow [Phase 4.1 findings, deployment and recovery](docs/phase-4.1-recovery.md).** Apply only the new additive migration, then deploy the worker/app and update the scheduler in the documented order. Do not reapply prior migrations, reset quota counters or blindly retry failed jobs. A fresh installation applies all migrations in filename order before deploying the current worker.

The reproduced duplicate-cache SQL failure, limitations of the historical hosted logs, sanitized diagnostic fields, manual rollout commands and one-job recovery procedure are documented there. The original hosted API_ERROR cannot be attributed without a status/error log.

- PostgreSQL remains authoritative: strict Macedonian normalization, local invalid-answer checks, exact category/answer/rule cache keys, independent JSON objects and exact boolean output IDs. Locally resolvable rounds never call Gemini. Trusted dataset entries override AI cache; valid AI entries expire after 30 days, invalid entries after one hour. Failures are never cached as invalid answers.
- One grouped request per uncached round; no per-answer calls. Gemini-specific code is isolated in `gemini.ts`. No Jev integration, alternate provider or paid-model fallback. The shorter prompt still rejects spelling mistakes and supports non-geographic/custom categories.
- Persistent global budgets remain **5 RPM, 250,000 TPM and 20 RPD**, configurable downward in `private.validation_worker_state`. Daily reset is midnight America/Los_Angeles. Reservations now use actual complete JSON UTF-8 bytes plus a bounded output allowance and 512 framing tokens instead of a fixed 72,192 per batch. Small batches receive 512 output tokens; the cap remains 8,192. This is a conservative estimate; logs record actual provider usage when available. No token-count request is added, and uncertain attempts are not refunded.
- The two-second scheduler invokes Edge only for eligible queued work. Two jobs may hold separate 120-second leases; short database locks atomically enforce aggregate quotas and claims. Model metadata checks are manual setup checks rather than a cold-start request. Validation within the 15-second intermission is a target dependent on provider latency, queue depth and remaining quota, not a guarantee.
- Successful model decisions are durably staged before scoring, so scoring retries reuse them without new AI calls. Configuration/model/malformed-output failures stop for operator repair. Transient failures retain bounded retries; 429s use shared backoff, and quota waits never mark answers invalid or exhaust retry attempts.
- Scoring remains invalid/empty **0**, duplicate valid normalized text **5**, unique valid with other valid answers **10**, sole valid **20**. Scores are recomputed transactionally; duplicate completion cannot add points twice. Final standings and tied ranks appear only after all rounds are scored.
- The completion view explicitly reports stopped/delayed validation, permits returning home, and exposes only the viewer's answers. Home lists the authenticated participant's completed games, even after leaving membership. Failed/final views stop automatic polling; reopening/focus checks recovered results. Keep the same guest session; clearing cookies cannot preserve anonymous identity.

### Optional verified knowledge import

Dataset collection is intentionally deferred. No external dataset was imported and no AI-generated bulk entries were added. If you obtain a verified, openly licensed dataset with correct Macedonian spellings, map records to JSON `{ "category": "…", "answer": "…", "valid": true }` and, as database administrator, call:

```sql
select private.import_validation_knowledge(
  '[]'::jsonb,
  'REPLACE with verified dataset URL, version and license'
);
```

Replace the empty array with your reviewed records (up to 10,000 per transaction). Exact duplicates in one batch should be removed first. This imports `dataset` entries with provenance; it does not use AI or validate the licensing/factual quality for you. Both Macedonian and international names correctly written in Macedonian can be imported. Missing entries continue to Gemini. Changing normalization or category semantics requires a new rule version/migration, so old cache entries are not silently reused under new rules.

### Files and verification

New files: `supabase/migrations/202612300001_validation_scoring.sql`; `supabase/functions/validate-round/{index,worker,gemini,validation,rpc,diagnostics}.ts`; `supabase/functions/{deno.d.ts,tsconfig.json}`; `supabase/config.toml`; `supabase/setup/validation_scheduler.sql`; `src/features/game/validation-results.tsx`; `tests/helpers/validation-db.mjs`; `tests/validation-{engine,worker}.test.mjs`. Updated: game snapshot types and rendering, CSS, package scripts, TypeScript exclusions and this README. Phase 2/3 migrations are unchanged.

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

`typecheck` covers both Next.js and the Edge worker. Tests use the actual SQL migrations in local PGlite and mocked Gemini responses; they make no live AI requests. Coverage includes Cyrillic/NFC/whitespace rules, wrong letters, duplicates, all scoring rules, dataset/cache hits and expiry, grouped requests, malformed/incomplete outputs, rate limits/timeouts, daily budget, worker authorization, fenced leases, duplicate execution, idempotent totals, cross-round processing and pending/tied completion. PGlite serializes database operations; hosted multi-connection contention and Edge-runtime behavior still need verification.

After approved deployment, check: unauthorized worker requests return 401; one guest cannot read/modify another's results; duplicate scheduler invocations claim once; an interrupted worker recovers after its lease; malformed/429 responses leave results pending; real `pg_net`/Cron invokes the Edge Function; the configured key/model accepts one small real grouped request; validation can finish during a later round; and final standings appear only after every job is scored, including ties. Check actual device speech/Realtime behavior as in Phase 3. Do not stress-test free-tier quotas with live requests.

Phase 4/4.1 local verification completed: **40 automated tests passed**, ESLint passed, both Next.js and Edge TypeScript checks passed, and the production build passed. A two-profile Chrome test against the actual local PostgreSQL migration and mocked Gemini passed pending/scored intermissions, private own-answer points, duplicate scoring, pending completion with no standings, tied final standings after all jobs, and 320/390/1366px overflow checks. Phase 4.1 browser checks also passed the stopped 1/3-results screen, return-home history, reopening the same completed game, and final results after local recovery. Mobile and desktop screenshots were visually inspected. Auth/Realtime transport was simulated; no live Gemini request or hosted Supabase change was made. With 20 uncached generation batches/day, busy or long games can leave a backlog until a later day; gameplay continues and the UI keeps final results pending.
