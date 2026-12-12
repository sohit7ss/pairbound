# Acceptance table — Milestone A + correction pass (11 Dec 2026)

## Browser observations (`tests/browser.mjs`, two isolated contexts, headless Chrome, software rendering, low-quality mode)
Run: `CHROME_PATH=/path/to/chrome npm run test:browser` (spawns built server + client preview).

| Requirement | Observed result | Status |
|---|---|---|
| Create island, second player types full room code one character at a time | Code field stayed mounted+focused for every keystroke, typed code complete, Enter joined, both HUDs 2/2 | Passed |
| Invite-link join, name-first | Verified in original Milestone A run; invite view preserved in correction pass | Passed |
| Chat exactly once | Partner chat count = 1 before and after reconnect | Passed |
| Guest refresh restores same room/seat, no second avatar | After reload B back in same code, partner HUD still exactly 2 players | Passed |
| Temporary connection loss and return | Drop simulated via test hook: reconnect notice shown, partner saw "away, seat held", B returned, notice cleared, same avatar/seat, still 2 players | Passed |
| Movement immediately after reconnect | W held 1.4s moved z 17.00 → 11.13 after recovery | Passed |
| Explicit Leave | Partner saw 1/2; B refresh stayed on landing (session cleared, no auto-rejoin) | Passed |
| Solo hug button | Visible animation shipped: arms open wide, reach forward, lean in, squeeze (2.4s). Consent-based paired hug remains Milestone B | Passed |

## Server / unit tests (`npm test`)
| Requirement | Observed result | Status |
|---|---|---|
| Movement timing: server elapsed time governs distance | Deterministic shared tests: regular vs batched delivery over same 1s server time move identical distance (4.2 units); one tick with a 5-input batch advances one interval only; jump press in batch preserved and consumed; dt capped at 100ms | Passed |
| Walk/run/jump/collision/bounds | 7 shared unit tests pass | Passed |
| Meet by code, authoritative movement, wave, chat, invalid code | Integration test passes | Passed |
| Duplicate identity in friend room with spare seats | Specific "already in this room" rejection, no second avatar (separate from capacity) | Passed |
| Capacity rejection | Full couple room and 5th friend join rejected (Colyseus "locked"/full); client pre-check shows full-island message | Passed |
| Reconnect restores same seat (4-player room) | Seat held while away, same seat on return, count stays 4 | Passed |
| Seat release after grace expiry | Test grace shortened to 1s via server env `PAIRBOUND_RECONNECT_GRACE_SECONDS` (production default remains 60s): seat held inside grace, released after, newcomer joined | Passed |

## Build measurements
| Item | Observed | Status |
|---|---|---|
| Clean install | `npm ci` from lockfile: 394 packages | Passed |
| Typecheck | Strict TS clean (shared/server/client) | Passed |
| Production build | Client JS 1,224 KB raw / ~347 KB gzip + CSS 1.3 KB gzip — under 5 MB budget | Passed |
| Invite-to-control ~10s warm | ~1.1s locally in original run (headless, software rendering) | Passed (local) |

## Still pending / unverified
| Item | Why |
|---|---|
| 60 FPS integrated-GPU laptop, 30 FPS mid-range phone | No representative hardware in this environment |
| Keyboard-only / touch on real devices | Implemented; exercised only via headless keyboard |
| Deployed staging URL, cold-start timing | No Vercel/Fly credentials provided; config ready, `/health` verified locally |
| Pairing, Sync Meter, voice, activities, home, photos | Milestones B–D, restart point in `docs/ROADMAP.md` |

## Exact commands run for this handoff
```bash
npm install            # update lockfile (puppeteer-core devDependency)
rm -rf node_modules apps/*/node_modules packages/*/node_modules
npm ci                 # clean install from lockfile
npm run build          # shared + server + client
npm run typecheck      # strict TS, all workspaces
npm test               # 7 shared unit + 4 server integration tests
CHROME_PATH=<chrome> npm run test:browser   # 13 browser checks, all passed
```

## Staging release prep (Lovable + Render + LiveKit) — 11 Dec 2026

Baseline at 7ca69fd before changes: `npm ci` ok, build ok, typecheck ok,
11 unit/integration tests passed, browser suite 13/13 passed.

| Requirement | Method | Observed | Status |
|---|---|---|---|
| Corrected multiplayer baseline still passes after staging/voice changes | `npm run typecheck`, `npm test`, `npm run test:browser` (client built with `VITE_GAME_SERVER_URL=ws://localhost:2567`) | Typecheck clean; 14 tests passed (7 shared + 7 server incl. voice); browser suite ALL PASSED | Passed |
| Production build without server config | Build without `VITE_GAME_SERVER_URL`, open preview | Actionable configuration error shown; localhost default confined to dev | Passed |
| Lovable frontend export builds from clean checkout | `npm run export:lovable`, copy export to clean dir, `npm install`, build with `.env` | Standalone build succeeds, server URL embedded, no workspace imports; livekit chunk lazy (171 KB gzip, only on voice tap) | Passed |
| Voice authorization matrix | Server integration tests with fake LiveKit service | Both couple seats same opaque voice room; other island different room; friend room denied; departed/disconnected participant removed server-side | Passed |
| Token grants | Real LiveKit SDK token decoded in test | Mic-only publish, subscribe, no data/camera/screen/admin/record, 10-min TTL, server-assigned identity | Passed |
| Private audio signal end to end | `tests/voice-browser.mjs` vs local LiveKit server v1.14.0, fake-mic tone, two contexts | Signalling + token flow reached LiveKit; WebRTC peer connection could not establish in this sandbox (ICE media path blocked: "could not establish pc connection"), so audio levels/mute/leave-voice checks could not complete here. Script is repeatable on a normal machine / staging Cloud | Unverified |
| Mic denial keeps gameplay | Scenario added to voice browser script | Not reached in this environment (ICE failure earlier in script) | Unverified |
| Render deployment + health, Lovable publish, laptop↔phone on different networks | No owner accounts/credentials provided; nothing provisioned or published | `render.yaml`, Dockerfile, origin allowlist, `/health` (incl. voiceConfigured) ready and verified locally; exact dashboard steps in `docs/DEPLOYMENT.md` | Unverified |
| Remote voice test mode | `STAGING_BASE_URL` + `CHROME_PATH` in `tests/voice-browser.mjs` | Remote mode skips localhost/LiveKit binary/secrets, requires HTTPS URL (guard verified, exit 2); normal WebRTC flags by default, ICE diagnostics opt-in; assertions cover both participants, audio both ways, mute silence, unmute resume, denial chat received by other browser; connection state + selected transport reported without tokens | Implemented; remote audio **Unverified** — no staging URL exists yet |
| Milestone B pairing | Server integration (`couple.test.ts`) + two-context browser (`tests/couple-browser.mjs`) | Request/accept/decline/cancel/30s expiry (6s test TTL)/simultaneous=mutual consent; spoofed payloads ignored; pairing survives 60s grace reconnect, ends on leave/grace expiry/block | Passed 2026-12-12 |
| Milestone B Sync Meter | Integration (fast rate env) + browser | Rises only paired+connected+active+within 6 units; pauses when far; clamps 100; resets on unpair; browser observed 60.0% at test rate | Passed 2026-12-12 |
| Milestone B hold-hands/follow | Integration + browser | Consent roles, side-by-side target w/ behind fallback, collision step, no teleport (max step <1.2), manual movement cancels, disconnect/unpair/block stop | Passed 2026-12-12 (follower z 17.0→6.3 with leader) |
| Milestone B voice gating | `voice.test.ts` fake LiveKit + browser UI | Unpaired denied ("Pair up first"), paired tokens issued, friend denied, disconnect removes participant; unpair removes both (server) | Passed 2026-12-12; real LiveKit audio on deployed site: user-confirmed working pre-B, re-verify after deploy — Unverified for B build |
| Milestone B regressions | `npm test` 20 passed; `test:browser` ALL PASSED; `test:couple-browser` ALL PASSED (13 checks); Lovable export standalone build passed | Friend room: no pairing panel; mobile viewport HUD renders | Passed 2026-12-12 |
| Milestone B correction: responsive HUD | `tests/responsive.mjs` 7 viewports (360x800, 390x844, 412x915, 844x390, 768x1024, 1366x768, 1920x1080), bounding-box overlap/offscreen checks + real touch taps | All 7 no overlap; Actions/chat/Jump taps work; joystick bottom-left; screenshots docs/mobile-gameplay.png, desktop-gameplay.png, landscape-layout.png; before: docs/before/ | Passed 2026-12-12 |
| Milestone B correction: block/sync/follow/voice | `npm test` 25 passed (7 shared + 18 server) | Block recompute on leave/replacement, both-block, unblock permission; sync full precision (100s @0.35 ≈35% at 5 tick sizes), seq-validated activity; single physics step follower; voice both-removed on unpair/block, delayed token denied, re-pair fresh identity, leave-voice preserves pair, reconnect no auto-issue | Passed 2026-12-12 |
| Milestone B correction regressions | build, typecheck, test:browser, test:couple-browser, test:responsive, export:lovable + clean standalone build | All passed | Passed 2026-12-12 |
| Milestone B final targeted correction | `npm test` 27 passed; responsive strengthened | Pairing generation + fresh voice room per pairing; delayed grant after unpair+re-pair rejected, obsolete participant removed; seq validation before side effects (safe-integer, stale/duplicate never cancel follow/move); follower idle physics at target; mobile: joystick coords 1.2,17.0->1.2,7.2, jump maxY 0.97, manual release, expanded chat/Actions/voice + incoming pair/follow layouts no overlap | Passed 2026-12-12 |
