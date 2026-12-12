# Staging deployment guide — Lovable frontend + Render server + LiveKit Cloud voice

Source of truth: **this monorepo**. Lovable's Git sync cannot import an existing
repository (connecting creates a new repo and syncs one branch two-way), so the
frontend reaches Lovable through the repeatable export in step 3. Publishing in
Lovable deploys a snapshot; pushing commits alone does not update the site.
`VITE_` values are build-time and public — they belong in the project's `.env`,
not in Lovable Secrets — and changing them requires republishing.

## Execution order

### 1. LiveKit Cloud (voice)
1. Create a project at cloud.livekit.io.
2. Copy the project URL (`wss://<project>.livekit.cloud`) and create an API key/secret pair.
3. Keep the secret for Render only (step 2). Recording stays disabled: the game
   never requests a record grant and never starts egress.

### 2. Render (game server)
1. Push this monorepo to GitHub.
2. Render Dashboard → **New → Blueprint** → select the repo. `render.yaml`
   creates one Docker Web Service (`pairbound-isle-server`, 1 instance,
   health check `/health`, Dockerfile `apps/server/Dockerfile`, context = repo root).
3. When prompted, enter:
   - `ALLOWED_ORIGINS` = your Lovable origin, e.g. `https://pairbound-isle.lovable.app`
     (if you don't know it yet, deploy first, then set it and redeploy)
   - `LIVEKIT_URL` = `wss://<project>.livekit.cloud`
   - `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` = from step 1
4. Verify: open `https://pairbound-isle-server.onrender.com/health` →
   `{"ok":true,"voiceConfigured":true,...}`.
5. Note the service URL; the game server address is the same host with `wss://`.
   Free tier spins down when idle: first join after idle is slow and any live
   island is lost. Upgrade to Starter for always-on staging (paid — owner decision).
   A restart/deploy destroys in-memory islands: players see connection loss,
   the 60s seat hold cannot help across a restart, and they must create/join a
   fresh island with a new code. Voice ends with the game session.

### 3. Lovable (frontend)
1. In this repo: `npm run export:lovable` → generates `lovable-frontend/`
   (standalone Vite app; shared movement code copied mechanically from
   `packages/shared`, never hand-edited).
2. Create a Lovable project, connect GitHub (Lovable creates its repository),
   clone that repository, replace its contents with `lovable-frontend/`,
   commit, and push to the synced branch.
3. In the Lovable project's `.env` (code editor or synced repo), set:
   `VITE_GAME_SERVER_URL=wss://pairbound-isle-server.onrender.com`
4. **Publish** in Lovable. Open the published URL, create a couple island,
   copy the invite link (generated from the published origin), send it to a phone.
5. If the Lovable origin differs from what you set in Render step 2, update
   `ALLOWED_ORIGINS` on Render and redeploy the server.
6. Future frontend changes: edit this monorepo → `npm run export:lovable` →
   copy into the Lovable repo clone → push → Publish again in Lovable.

### 4. Verify staging
- [ ] `GET https://<render-host>/health` returns ok + voiceConfigured true
- [ ] Published invite link opens on phone, name → Arrival Beach with partner
- [ ] Room-code lookup (HTTPS) and gameplay (WSS) both work from published origin
- [ ] Both tap **Join private voice**, hear each other, mute/unmute, leave voice
      independently (avatar stays), leave island (voice ends)
- [ ] Refresh / brief disconnect recovers the same seat; voice needs a fresh tap

## Environment variables

| Variable | Service | Public/Secret | Read when |
|---|---|---|---|
| `VITE_GAME_SERVER_URL` | Lovable frontend (`.env`) | Public | Build time — change requires republishing |
| `ALLOWED_ORIGINS` | Render server | Public config | Server start |
| `LIVEKIT_URL` | Render server | Public config | Server start; returned to authorized client with token |
| `LIVEKIT_API_KEY` | Render server | Secret | Server start |
| `LIVEKIT_API_SECRET` | Render server | Secret | Server start |
| `PORT` | Render (provided) | — | Server start; binds `0.0.0.0:$PORT` |
| `NODE_ENV=production` | Render (Blueprint) | Public config | Server start |

Local development: no variables needed — client defaults to
`ws://localhost:2567` in dev only; a production build without
`VITE_GAME_SERVER_URL` shows an actionable configuration error instead of
silently trying localhost. For local voice, run a local LiveKit server and set
the three `LIVEKIT_*` variables for the game server (see `tests/voice-browser.mjs`).

## Verify private voice on the published site (remote test)

After publishing, run the automated voice test against the actual site.
It needs only Chrome and the published URL — no LiveKit secret, no local
LiveKit binary, no localhost services. Windows PowerShell example:

```powershell
cd path\to\pairbound-isle
npm install
$env:STAGING_BASE_URL = "https://pairbound-isle.lovable.app"  # your published Lovable URL
$env:CHROME_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
npm run test:voice-browser
```

The test creates a couple island on the published site, joins a second
browser by invite link, taps Join private voice in both, and asserts:
both participants connected (with connection state + selected transport,
e.g. `udp` or `relay/udp`), test-tone audio received in each direction,
mute → silence, unmute → audio resumes, leave voice keeps the avatar
playable, leaving the island ends voice, and after microphone denial a
chat message is received by the other browser. Exit code is nonzero on
any failure. Normal WebRTC networking is used; set
`VOICE_TEST_ICE_DIAGNOSTICS=1` only for opt-in ICE diagnostics.

### What each check actually proves
| Level | Evidence | Proves |
|---|---|---|
| Healthy Render process | `GET /health` → `ok:true` | Server process is up |
| Voice credentials configured | `/health` → `voiceConfigured:true` | LiveKit env vars are set (not that they are valid) |
| Successful signalling | Remote test: both participants `status=connected` | Tokens issued by game server accepted by LiveKit Cloud, rooms joined |
| Received audio | Remote test: level > threshold both ways, mute/unmute cycle | Media actually flows between browsers through LiveKit |
| Real-device listening test | You + partner, laptop + phone, different networks | Human hearing, phone mic/speaker, mobile network behaviour — automation cannot prove this |
