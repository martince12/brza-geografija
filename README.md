# Брза Географија

Phase 1 foundation for a Macedonian geography party game.

## Development

```sh
npm install
npm run dev
```

## Verification

```sh
npm run lint
npx tsc --noEmit
npm run build
```

## Structure

- `src/app`: server-rendered landing page, metadata and `/create`, `/join`, `/solo` placeholders.
- `src/components/home`: play menu, rules and deterministic decorative alphabet.
- `src/components/layout`: navigation and shared mode placeholder.
- `src/components/settings`: audio preferences and provider.
- `src/components/ui`: accessible native dialog with focus restoration and keyboard containment.
- `src/hooks`: hydration-safe persistent browser preferences, with a session fallback when storage is blocked.
- `src/lib`: safe storage and lazy Web Audio management.
- `src/constants`: Macedonian alphabet, storage keys and nickname validation.

The interface uses system fonts with Macedonian Cyrillic coverage and requires no remote font downloads. Animation respects reduced-motion preferences. Nicknames accept 2–20 letters, numbers, spaces, hyphens or underscores and are trimmed before navigation.

Both audio preferences default to enabled. Interface clicks use short original procedural cues. The audio manager exposes future letter, countdown, round-completion and victory cues. No music asset is bundled and no music is currently playing. A future integration can supply an authorized asset with `setMusicSource` and invoke `startMusic` from a user gesture; its returned boolean indicates actual playback success.

Game modes, rooms, timers, scoring, Supabase and OpenAI integration are deliberately deferred. Multiplayer scoring is documented in the rules; solo scoring remains undecided.
