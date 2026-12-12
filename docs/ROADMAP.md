# Roadmap & restart point

## Done — Milestone A: two people meet on an island
Procedural island (Arrival Beach, path, Heart Plaza + heart tree, café, fashion studio, cherry forest, pier, home-plot marker), create/join by invite link or room code, couple (2) and friend (4) rooms, distinct avatars + names + occupancy, walk/run/jump, keyboard-only camera, touch joystick + drag camera, collisions + island bounds, sequenced inputs with server simulation, client prediction + reconciliation, remote interpolation, invalid/full/duplicate handling, 60-second seat reservation + reconnect, wave/dance/hug/sit emotes, rate-limited plain-text chat.

## Next — Milestone B (exact restart point)
1. Pairing request/accept state machine on the server (one active pair per player, two pairs per room), unpair rules.
2. Sync Meter (0–100, shared tuning config, server time, documented reset), consent-based follow with instant cancel.
3. Chat filter, mute/block/report; block separates the shared session.
4. LiveKit: opt-in proximity voice, then private couple room with server-issued scoped tokens verified against pair membership + block state; revoke on unpair/block. Needs real LiveKit credentials to verify.
5. Targeted hug requires acceptance (current solo hug emote has a visible arms-open/lean/squeeze animation).

## Then
- C: treasure hunt, café cooking, balloon duel, daily quest + streak (UTC, atomic, idempotent).
- D: Supabase anonymous auth + account linking, persistent shared home (~10 furniture items, revision conflicts), photo mode + 1080×1920 story card, RLS + private storage, age gate, deletion flows. Migration skeleton already in `supabase/migrations/0001_core.sql` (deny-by-default RLS until policies land with auth).
- E: full zone polish, accessibility settings, bundle/FPS budgets measured on real devices, staging deploy.

## Known limitations of the current build
- No persistence: rooms, pairing, homes, and streaks do not survive a server restart (Milestone D).
- No voice yet (Milestone B) — intentionally no inactive voice button in the UI.
- Guest identity is a localStorage UUID; clearing site data creates a new guest.
