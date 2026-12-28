# Брза Географија

A Macedonian geography party game built with Next.js App Router, strict TypeScript, Tailwind, Framer Motion, Lucide and Supabase. Phase 2 adds anonymous guests, room configuration, joining and a realtime lobby. The landing page, audio preferences and solo placeholder remain intact. Active gameplay is not implemented.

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
- Gameplay, starting a game, letters, rounds, answers, scoring, AI, and solo play remain deferred.

## Verification

```sh
npm run lint
npx tsc --noEmit
npm run build
node --experimental-strip-types --test tests/lobby-model.test.mjs
```

The unit tests require Node 22.6+ (the Node 22 type-stripping warning is expected). No test dependency is added to the app.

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
8. In a disposable room, use SQL Editor as administrator to set `status='playing'` (there is no start-game RPC). Existing members should receive the status and retain recovery access; new guests must receive `GAME_STARTED`, and settings edits must fail.
9. Check 320px/390px mobile and 1366px desktop layouts, dialog keyboard focus, copy-code fallback, independent audio toggles and reduced motion.

**Live database/Auth/Realtime and concurrent-join verification requires a configured project.** No credentials were present during implementation; these live checks and the SQL security suite were not executed against Supabase. Browser fixture tests, when reported, validate frontend behavior only and do not establish database security or Realtime delivery.

## Operational follow-up

For a public deployment, configure Supabase Auth rate limits and abuse protection appropriate to your project. CAPTCHA requires a corresponding client challenge integration and is not silently enabled here. Room-code admission is invitation-by-code; six-character codes are not passwords. Room creation/admission rate limiting and abandoned-room retention jobs are deployment follow-up work; persistent membership is not deleted by a timer in this phase. Do not delete anonymous auth users that still own room memberships without an explicit room-cleanup procedure.
