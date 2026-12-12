/**
 * Private-voice browser test — local and remote (staging) modes.
 *
 * REMOTE mode (published site, deployed Render + LiveKit Cloud):
 *   STAGING_BASE_URL=https://pairbound-isle.lovable.app CHROME_PATH=/path/to/chrome \
 *     npm run test:voice-browser
 *   Opens the published HTTPS frontend and uses its deployed configuration.
 *   Skips every localhost check, never launches a local LiveKit binary, and
 *   needs no LiveKit API secret (tokens come from the game server, as for a
 *   real player). This is the mode that verifies voice on the actual site.
 *
 * LOCAL mode (default when STAGING_BASE_URL is unset):
 *   CHROME_PATH=/path/to/chrome LIVEKIT_SERVER_BIN=/path/to/livekit-server \
 *     npm run test:voice-browser
 *   Prereq: client built with VITE_GAME_SERVER_URL=ws://localhost:2567.
 *   Spawns a local LiveKit server, the game server, and the client preview
 *   (or reuses them if already running with voice configured).
 *
 * Both modes use Chrome's fake microphone (test tone) in isolated contexts.
 * Normal browser WebRTC networking is used by default; restrictive ICE
 * diagnostics are opt-in via VOICE_TEST_ICE_DIAGNOSTICS=1.
 * Exit code is nonzero if any check fails. Tokens/credentials are never printed.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";

const REMOTE = Boolean(process.env.STAGING_BASE_URL);
const BASE = (process.env.STAGING_BASE_URL ?? "http://localhost:4173").replace(/\/$/, "");
const CHROME = process.env.CHROME_PATH;
const LK_BIN = process.env.LIVEKIT_SERVER_BIN;
const LK_HOST = process.env.LIVEKIT_TEST_HOST ?? "127.0.0.1";

if (!CHROME || !existsSync(CHROME)) { console.error("Set CHROME_PATH to a Chrome/Chromium binary."); process.exit(2); }
if (REMOTE && !BASE.startsWith("https://")) {
  console.error(`STAGING_BASE_URL must be the published HTTPS frontend URL, got: ${BASE}`);
  process.exit(2);
}
if (!REMOTE && (!LK_BIN || !existsSync(LK_BIN))) {
  console.error("Local mode: set LIVEKIT_SERVER_BIN, or set STAGING_BASE_URL for remote mode.");
  process.exit(2);
}
console.log(`Mode: ${REMOTE ? `REMOTE staging (${BASE})` : "LOCAL (spawned LiveKit + game server + preview)"}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
};
async function waitFor(page, fn, label, timeout = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await page.evaluate(fn)) return true; } catch { /* navigating */ }
    await sleep(400);
  }
  console.log(`FAIL  timeout: ${label}`); failures++; return false;
}
const voiceOf = (page) => page.evaluate(() => window.__pairbound?.voiceState?.() ?? null).catch(() => null);
const clickButton = (page, text) =>
  page.evaluate((t) => [...document.querySelectorAll("button")].find((x) => x.textContent.includes(t))?.click(), text);

// --- Local services (skipped entirely in remote mode) ---
const children = [];
if (!REMOTE) {
  let reuse = false;
  try {
    const h = await (await fetch("http://localhost:2567/health")).json();
    reuse = Boolean(h.ok && h.voiceConfigured && (await fetch(BASE)).ok);
  } catch { /* spawn below */ }
  if (!reuse) {
    children.push(spawn(LK_BIN, ["--bind", "0.0.0.0", "--node-ip", LK_HOST, "--keys", "devkey: secret"], {
      env: { ...process.env, LIVEKIT_CONFIG: `port: 7880\nrtc:\n  tcp_port: 7881\n  udp_port: 7882\n  use_external_ip: false\n  node_ip: ${LK_HOST}\n` },
      stdio: "ignore",
    }));
    children.push(spawn("node", ["apps/server/dist/index.js"], {
      env: { ...process.env, PORT: "2567", LIVEKIT_URL: `ws://${LK_HOST}:7880`, LIVEKIT_API_KEY: "devkey", LIVEKIT_API_SECRET: "secret" },
      stdio: "ignore",
    }));
    children.push(spawn("npm", ["run", "preview", "-w", "@pairbound/client"], { stdio: "ignore" }));
    for (let i = 0; i < 60; i++) {
      try {
        const h = await (await fetch("http://localhost:2567/health")).json();
        if (h.ok && h.voiceConfigured && (await fetch(BASE)).ok) break;
      } catch { /* starting */ }
      await sleep(500);
    }
  }
}

const chromeArgs = [
  "--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
];
if (process.env.VOICE_TEST_ICE_DIAGNOSTICS === "1") {
  // Opt-in diagnostics only; never the default networking path.
  chromeArgs.push("--disable-features=WebRtcHideLocalIpsWithMdns", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp");
  console.log("ICE diagnostics flags: ON (opt-in)");
}
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: chromeArgs });

async function newPlayer(name) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 800, height: 500, deviceScaleFactor: 0.7 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("pairbound-quality", "low"));
  page.on("pageerror", (e) => console.log(name, "pageerror:", e.message));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.type("input", name);
  return page;
}

try {
  const a = await newPlayer("Sohit");
  await clickButton(a, "Create couple");
  await waitFor(a, () => Boolean(document.querySelector(".top-left")), "A in island (Arrival Beach)");
  const code = await a.evaluate(() => new URLSearchParams(location.search).get("room"));
  check("A created couple island", /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code ?? ""), code ?? "no code");

  const b = await newPlayer("Partner");
  await b.goto(`${BASE}/?room=${code}`, { waitUntil: "domcontentloaded" });
  await waitFor(b, () => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Join island")), "B invite screen");
  await clickButton(b, "Join island");
  await waitFor(b, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2"), "B joined, 2/2");
  await waitFor(a, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2"), "A sees 2/2");

  // Milestone B: pairing required before private voice.
  await clickButton(a, "Pair with");
  await waitFor(b, () => document.body.innerText.includes("wants to pair with you"), "B pair request");
  await clickButton(b, "Accept pairing");
  await waitFor(a, () => window.__pairbound.couple().paired, "paired before voice");
  // Each player opts in independently.
  await clickButton(a, "Join private voice");
  const aConnected = await waitFor(a, () => window.__pairbound?.voiceState?.().status === "connected", "A voice connected", 60000);
  await clickButton(b, "Join private voice");
  const bConnected = await waitFor(b, () => window.__pairbound?.voiceState?.().status === "connected", "B voice connected", 60000);
  const aPartner = await waitFor(a, () => window.__pairbound?.voiceState?.().partnerInCall === true, "A sees partner in call", 30000);
  const bPartner = await waitFor(b, () => window.__pairbound?.voiceState?.().partnerInCall === true, "B sees partner in call", 30000);
  const va = await voiceOf(a); const vb = await voiceOf(b);
  check("both couple participants connected to private voice",
    aConnected && bConnected && aPartner && bPartner
      && va?.status === "connected" && vb?.status === "connected"
      && va?.partnerInCall === true && vb?.partnerInCall === true,
    `A: status=${va?.status} connection=${va?.connection} transport=${va?.transport || "unknown"} partner=${va?.partnerInCall}; `
    + `B: status=${vb?.status} connection=${vb?.connection} transport=${vb?.transport || "unknown"} partner=${vb?.partnerInCall}`);

  // Audio signal in each direction (fake-mic tone level at the receiver).
  const levelAtA = await waitFor(a, () => (window.__pairbound?.voiceState?.().remoteLevel ?? 0) > 0.03, "audio B->A received", 30000);
  const levelAtB = await waitFor(b, () => (window.__pairbound?.voiceState?.().remoteLevel ?? 0) > 0.03, "audio A->B received", 30000);
  check("audio received in both directions", levelAtA && levelAtB,
    `level at A=${(await voiceOf(a))?.remoteLevel?.toFixed(3)} level at B=${(await voiceOf(b))?.remoteLevel?.toFixed(3)}`);

  // Mute A -> silence at B; unmute A -> audio resumes at B.
  await clickButton(a, "Mute");
  await waitFor(a, () => window.__pairbound?.voiceState?.().muted === true, "A muted");
  await sleep(2500);
  const bMutedLevel = (await voiceOf(b))?.remoteLevel ?? 1;
  check("mute silences outgoing audio", bMutedLevel < 0.03, `level at B while A muted=${bMutedLevel.toFixed(3)}`);
  await clickButton(a, "Unmute");
  await waitFor(a, () => window.__pairbound?.voiceState?.().muted === false, "A unmuted");
  const resumed = await waitFor(b, () => (window.__pairbound?.voiceState?.().remoteLevel ?? 0) > 0.03, "audio resumes at B after unmute", 30000);
  check("unmute resumes audio", resumed, `level at B after unmute=${(await voiceOf(b))?.remoteLevel?.toFixed(3)}`);

  // Leaving voice releases the mic; avatar stays playable.
  await clickButton(b, "Leave voice");
  await waitFor(b, () => window.__pairbound?.voiceState?.().status === "idle", "B left voice");
  await waitFor(a, () => window.__pairbound?.voiceState?.().partnerInCall === false, "A sees partner left call");
  const posBefore = await b.evaluate(() => window.__pairbound.position());
  await b.keyboard.down("w"); await sleep(900); await b.keyboard.up("w"); await sleep(500);
  const posAfter = await b.evaluate(() => window.__pairbound.position());
  check("leaving voice keeps avatar playable", Math.abs(posAfter.z - posBefore.z) > 0.5,
    `z ${posBefore.z.toFixed(2)} -> ${posAfter.z.toFixed(2)}`);

  // Leaving the island ends voice.
  await clickButton(a, "Leave");
  await waitFor(a, () => document.body.innerText.includes("Create couple island"), "A left island");
  const aVoiceAfter = await voiceOf(a);
  check("leaving island ends voice (no silent mic)", !aVoiceAfter || aVoiceAfter.status === "idle",
    JSON.stringify(aVoiceAfter));

  // Mic denial: clear error, movement works, and a real chat message is
  // received by another browser on the same island.
  const ctxC = await browser.createBrowserContext();
  await ctxC.overridePermissions(new URL(BASE).origin, []); // no microphone grant
  const c = await ctxC.newPage();
  await c.setViewport({ width: 800, height: 500, deviceScaleFactor: 0.7 });
  await c.evaluateOnNewDocument(() => localStorage.setItem("pairbound-quality", "low"));
  await c.goto(BASE, { waitUntil: "domcontentloaded" });
  await c.type("input", "Denied");
  await clickButton(c, "Create couple");
  await waitFor(c, () => Boolean(document.querySelector(".top-left")), "C in island");
  const cCode = await c.evaluate(() => new URLSearchParams(location.search).get("room"));

  const d = await newPlayer("Witness");
  await d.goto(`${BASE}/?room=${cCode}`, { waitUntil: "domcontentloaded" });
  await waitFor(d, () => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Join island")), "D invite screen");
  await clickButton(d, "Join island");
  await waitFor(d, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2"), "D joined C's island");

  await clickButton(c, "Pair with");
  await waitFor(d, () => document.body.innerText.includes("wants to pair with you"), "D pair request");
  await clickButton(d, "Accept pairing");
  await waitFor(c, () => window.__pairbound.couple().paired, "C paired before voice");
  await clickButton(c, "Join private voice");
  await waitFor(c, () => window.__pairbound?.voiceState?.().status === "error", "C mic denied error", 30000);
  const cVoice = await voiceOf(c);
  const cPos1 = await c.evaluate(() => window.__pairbound.position());
  await c.keyboard.down("w"); await sleep(800); await c.keyboard.up("w"); await sleep(400);
  const cPos2 = await c.evaluate(() => window.__pairbound.position());
  const marker = `mic-denied-chat-${Date.now()}`;
  await c.evaluate(() => document.querySelector(".chat input").focus());
  await c.keyboard.type(marker, { delay: 15 });
  await c.keyboard.press("Enter");
  let chatOk = false;
  for (let i = 0; i < 50 && !chatOk; i++) {
    chatOk = await d.evaluate((m) => (document.querySelector(".chat-log")?.innerText ?? "").includes(m), marker).catch(() => false);
    if (!chatOk) await sleep(400);
  }
  if (!chatOk) { console.log("FAIL  chat after mic denial not received by other browser"); failures++; }
  check("mic denial: clear error, movement works, chat received by other browser",
    /denied|permission/i.test(cVoice?.error ?? "") && Math.abs(cPos2.z - cPos1.z) > 0.4 && chatOk,
    cVoice?.error ?? "");
} catch (e) {
  console.log("FAIL  unexpected error:", e instanceof Error ? e.message : e);
  failures++;
} finally {
  await browser.close().catch(() => undefined);
  for (const child of children) child.kill("SIGTERM");
}
console.log(failures === 0
  ? `\nVOICE BROWSER TEST (${REMOTE ? "REMOTE" : "LOCAL"}): ALL PASSED`
  : `\nVOICE BROWSER TEST (${REMOTE ? "REMOTE" : "LOCAL"}): ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
