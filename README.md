# Pairbound Isle

Browser-based multiplayer island for couples (2) and friend groups (up to 4).
Send a private link → enter a name → meet on Arrival Beach. No account or microphone needed to start moving.

**Status: Milestone A implemented** (meet on the island). Milestones B–E are planned in `docs/ROADMAP.md`; Supabase/LiveKit are configured by example only until those milestones — the game runs fully without them, and no fake voice/persistence is shown in the UI.

## Stack
- Client: React 19 + Vite 7 + Three.js + React Three Fiber 9 + Zustand (`apps/client`)
- Server: Node + Colyseus 0.16 (authoritative rooms, 20 Hz tick) (`apps/server`)
- Shared deterministic movement/collision used by both server simulation and client prediction (`packages/shared`)
- Later milestones: Supabase Auth/Postgres/Storage (migration in `supabase/migrations/`), LiveKit voice

## Run locally (clean checkout)
```bash
npm install
npm run build -w @pairbound/shared
npm run dev:server   # terminal 1 — ws://localhost:2567, GET /health
npm run dev:client   # terminal 2 — http://localhost:5173
```
Open the client, create a couple island, copy the invite link, open it in a second browser/profile, enter a name, join.
Controls: WASD move, Shift run, Space jump, arrow keys camera, F wave, drag to look; touch joystick + buttons on phones. Chat input releases gameplay keys while typing.

## Test / build
```bash
npm run typecheck
npm test        # shared movement unit tests + server multiplayer integration tests
npm run build
CHROME_PATH=/path/to/chrome npm run test:browser  # two-context browser acceptance (tests/browser.mjs)
```

## Configuration
Copy `.env.example` values into your host's environment settings. Only `VITE_*` values reach the browser.
`VITE_GAME_SERVER_URL` must be the public `wss://…` URL of the game server in production.
LiveKit secret and Supabase service-role key are server-only.

## Deploy
- Client: Vercel (`vercel.json` included). Set `VITE_GAME_SERVER_URL=wss://<your-server>`.
- Server: Fly.io (`fly.toml` + `apps/server/Dockerfile`) or Render (Docker, port from `PORT`, health check `/health`).
- Database (Milestone D): create a Supabase project, run `supabase db push` with the included migration, create a **private** `pair-album` storage bucket.

## Milestone A acceptance
See `docs/ACCEPTANCE.md` for requirement / method / observed result / status, including what remains unverified without real hardware or deployed services.
