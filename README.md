# Брза Географија

A Macedonian geography party game built with Next.js App Router, strict TypeScript, Tailwind, Framer Motion, Lucide and Supabase. Phase 3 adds ready/autostart, server-authoritative multiplayer rounds, private autosaved answers, STOP/timed modes and game completion. The landing page, guest lobby, audio preferences and solo placeholder remain intact.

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
- Clients have member-only SELECT access and **no direct table write privileges**. Definer RPCs derive identity from `auth.uid()`, use an empty search path, and explicitly validate permissions and inputs. No client-supplied host or user ID is accepted.
- Room-row locks serialize joins, settings edits and leaves. Capacity and duplicate nicknames are enforced in the database; room codes have a unique constraint with collision retries. Creation requests use a stable request UUID to recover an uncertain response without creating a second room.
- A join retry restores the caller's existing membership before checking capacity/status and never renames another player. Nicknames are trimmed, 2–20 letters/numbers/spaces/underscores/hyphens; uniqueness is case-insensitive within a room. Categories are 1–12 unique names of 2–24 letters/numbers/spaces/hyphens.
- Only the host may change a waiting room's settings. Capacity cannot shrink below current membership. Settings and category replacement commit atomically. Reads use a single authorized snapshot.
- Only explicit leave removes membership. The earliest joined remaining player becomes host; ties use player ID. An empty room is marked closed and its host cleared. Closed rooms are retained, cannot be joined, and have no member-readable data.
- Realtime room UPDATE notifications cover joins/leaves, settings/categories, host and status changes. The client refetches after subscription and every 15 seconds, on focus and network restoration to reconcile missed events. Subscriptions, auth listeners, timers and event handlers are cleaned up.
- Presence labels are advisory connection indicators, not an identity/security mechanism. Offline or suspended tabs retain seats. Hosts are never transferred merely for disconnecting. There is no automatic abandonment/expiry policy in this phase.
- Scoring, AI validation, leaderboards and solo play remain deferred.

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

Phase 2 was manually verified against Supabase by the project owner. Phase 3 has not been applied or tested against the hosted project. See the Phase 3 verification notes below for the distinction between local SQL testing and hosted integration.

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

Hosted Auth, private Realtime delivery, actual pg_cron execution, real concurrent database sessions, and device-specific Macedonian speech remain unverified until this deployment review. No migration has been applied, no commit created and no push performed.

Implementation verification: ESLint, TypeScript and production build passed; all 16 local automated tests passed. A two-profile Chrome integration run used the actual migrations and RPCs in PGlite (fixture Auth and disabled WebSockets), and passed ready/autostart, hidden roulette inputs, matching letters, 320/390/1366px layouts, Enter navigation, autosave/refresh, answer privacy, latest-draft STOP, intermission, timed mode and overdue game completion. Screenshots in the ignored `out/` directory were visually inspected. These results do not substitute for the hosted checks above.
