/**
 * Milestone B browser test: pairing, Sync Meter, hold-hands/follow, unpair.
 * Prereqs: npm run build (client with VITE_GAME_SERVER_URL=ws://localhost:2567).
 * Run: CHROME_PATH=/path/to/chrome npm run test:couple-browser
 * Spawns game server with fast sync + short request TTL for testability
 * (production defaults: 0.35%/s, 30s expiry). Saves screenshots to docs/.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";

const BASE = "http://localhost:4173";
const CHROME = process.env.CHROME_PATH;
if (!CHROME || !existsSync(CHROME)) { console.error("Set CHROME_PATH"); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? ` — ${extra}` : ""}`); if (!cond) failures++; };
async function waitFor(page, fn, label, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await page.evaluate(fn)) return true; } catch { /* navigating */ }
    await sleep(350);
  }
  console.log(`FAIL  timeout: ${label}`); failures++; return false;
}
const click = (page, text) => page.evaluate((t) =>
  [...document.querySelectorAll("button")].find((x) => x.textContent.includes(t))?.click(), text);
const hasBtn = (text) => [...document.querySelectorAll("button")].some((x) => x.textContent.includes(text));
const couple = (page) => page.evaluate(() => window.__pairbound.couple());

const children = [
  spawn("node", ["apps/server/dist/index.js"], {
    env: { ...process.env, PORT: "2567", PAIRBOUND_SYNC_RATE_PER_SEC: "20", PAIRBOUND_PAIR_TTL_MS: "6000" },
    stdio: "ignore",
  }),
  spawn("npm", ["run", "preview", "-w", "@pairbound/client"], { stdio: "ignore" }),
];
for (let i = 0; i < 40; i++) {
  try { if ((await fetch("http://localhost:2567/health")).ok && (await fetch(BASE)).ok) break; } catch { /* starting */ }
  await sleep(500);
}
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
async function player(name, viewport = { width: 900, height: 560, deviceScaleFactor: 0.8 }) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => localStorage.setItem("pairbound-quality", "low"));
  page.on("pageerror", (e) => console.log(name, "pageerror:", e.message));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.type("input", name);
  return page;
}
try {
  const a = await player("Sohit");
  await click(a, "Create couple");
  await waitFor(a, () => Boolean(document.querySelector(".top-left")), "A in island");
  const code = await a.evaluate(() => new URLSearchParams(location.search).get("room"));
  const b = await player("Partner");
  await b.goto(`${BASE}/?room=${code}`, { waitUntil: "domcontentloaded" });
  await waitFor(b, () => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Join island")), "B invite");
  await click(b, "Join island");
  await waitFor(b, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2"), "B joined");
  await waitFor(a, () => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Pair with") && !x.disabled), "A pair button ready");

  // Voice gated before pairing
  check("voice locked before pairing", await a.evaluate(() => document.body.innerText.includes("Pair up for private voice")));

  // Decline, then expiry, then accept
  await b.bringToFront();
  for (let i = 0; i < 20; i++) {
    const seen = await b.evaluate(() => document.body.innerText.includes("wants to pair with you"));
    if (seen) break;
    const canRequest = await a.evaluate(() =>
      [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Pair with") && !x.disabled));
    if (canRequest) await click(a, "Pair with");
    await sleep(1500);
  }
  await waitFor(b, () => document.body.innerText.includes("wants to pair with you"), "B sees pair request", 15000);
  await b.screenshot({ path: "docs/pairing-request.png" });
  await click(b, "Decline");
  await waitFor(a, () => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Pair with")), "decline clears");
  check("decline clears request both sides", !(await couple(a)).pairFrom && !(await couple(b)).paired);

  await click(a, "Pair with");
  await waitFor(b, () => document.body.innerText.includes("wants to pair with you"), "B sees request 2");
  await sleep(7000); // test TTL 6s (prod 30s)
  check("request expires", !(await couple(a)).pairFrom && !(await couple(b)).paired);

  await click(a, "Pair with");
  await waitFor(b, () => document.body.innerText.includes("wants to pair with you"), "B sees request 3");
  await click(b, "Accept pairing");
  await waitFor(a, () => window.__pairbound.couple().paired, "A paired");
  await waitFor(b, () => window.__pairbound.couple().paired, "B paired");
  check("both see paired status + Sync Meter",
    await a.evaluate(() => document.body.innerText.includes("paired") && document.body.innerText.includes("Sync Meter")));
  check("voice join appears after pairing", await a.evaluate(hasBtn, "Join private voice"));

  // Sync rises while close+active
  await click(a, "Actions"); await click(a, "wave"); await click(b, "Actions"); await click(b, "wave"); // activity without moving apart
  await sleep(3000);
  const sync1 = (await couple(a)).sync;
  check("sync rises while paired+close", sync1 > 20, `sync=${sync1.toFixed(1)}`);
  await a.screenshot({ path: "docs/sync-meter.png" });

  // Chat still works
  await a.evaluate(() => document.querySelector(".chat input").focus());
  await a.keyboard.type("hi love", { delay: 10 }); await a.keyboard.press("Enter");
  await waitFor(b, () => (document.querySelector(".chat-log")?.innerText ?? "").includes("hi love"), "chat received");
  check("chat works while paired", true);

  // Hold hands: A requests, B accepts (B leads), B walks, A follows
  await click(a, "Hold hands");
  await waitFor(b, () => document.body.innerText.includes("hold hands and follow you"), "B sees follow request");
  await click(b, "Accept hold hands");
  await waitFor(a, () => Boolean(window.__pairbound.couple().followFollower), "follow active");
  const aPos1 = await a.evaluate(() => window.__pairbound.position());
  await b.keyboard.down("w"); await sleep(2500); await b.keyboard.up("w"); await sleep(800);
  const aPos2 = await a.evaluate(() => window.__pairbound.position());
  check("follower moves with leader (hold hands)", aPos2.z < aPos1.z - 2, `z ${aPos1.z.toFixed(1)} -> ${aPos2.z.toFixed(1)}`);
  await a.screenshot({ path: "docs/hold-hands.png" });

  // Manual movement cancels (blur chat first so keys reach the game)
  await a.evaluate(() => document.activeElement?.blur());
  await a.keyboard.down("d"); await sleep(500); await a.keyboard.up("d");
  await waitFor(a, () => !window.__pairbound.couple().followFollower, "manual cancel");
  check("manual movement cancels follow", true);

  // Disconnect/reconnect preserves pairing
  await b.evaluate(() => window.__pairbound.simulateDrop());
  await sleep(2500);
  check("pairing preserved during reconnect grace", (await couple(a)).paired);
  await waitFor(b, () => window.__pairbound.couple().paired, "B reconnected paired", 30000);

  // Unpair with confirmation ends pairing + sync reset + voice locked
  await click(a, "Unpair");
  await waitFor(a, () => document.body.innerText.includes("End pairing?"), "unpair confirm");
  await click(a, "Yes, unpair");
  await waitFor(b, () => !window.__pairbound.couple().paired, "B unpaired");
  const after = await couple(a);
  check("unpair clears pairing + sync + voice locked",
    !after.paired && after.sync === 0 &&
    await a.evaluate(() => document.body.innerText.includes("Pair up for private voice")));

  // Mobile viewport layout
  const m = await player("Mobile", { width: 390, height: 780, isMobile: true, hasTouch: true });
  await click(m, "Create couple");
  await waitFor(m, () => Boolean(document.querySelector(".top-left")), "mobile in island");
  await m.screenshot({ path: "docs/mobile-layout.png" });
  check("mobile viewport renders HUD", await m.evaluate(() => Boolean(document.querySelector(".couple"))));

  // Friend room regression: no couple panel
  const f = await player("Friend");
  await click(f, "Create friend");
  await waitFor(f, () => Boolean(document.querySelector(".top-left")), "friend island");
  check("friend room has no pairing panel", await f.evaluate(() => !document.querySelector(".couple")));
} catch (e) {
  console.log("FAIL  unexpected:", e instanceof Error ? e.message : e); failures++;
} finally {
  await browser.close().catch(() => undefined);
  for (const c of children) c.kill("SIGTERM");
}
console.log(failures === 0 ? "\nCOUPLE BROWSER TEST: ALL PASSED" : `\nCOUPLE BROWSER TEST: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
