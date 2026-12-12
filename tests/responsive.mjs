/**
 * Responsive HUD test: 7 viewports, real pointer/touch taps, overlap checks.
 * Prereqs: build with VITE_GAME_SERVER_URL=ws://localhost:2567.
 * Run: CHROME_PATH=/path/to/chrome npm run test:responsive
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

const children = [
  spawn("node", ["apps/server/dist/index.js"], {
    env: { ...process.env, PORT: "2567", PAIRBOUND_SYNC_RATE_PER_SEC: "20" }, stdio: "ignore",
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
async function player(name) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 900, height: 560, deviceScaleFactor: 0.6 });
  await page.evaluateOnNewDocument(() => localStorage.setItem("pairbound-quality", "low"));
  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.type("input", name);
  return page;
}
const overlapReport = () => {
  const els = [...document.querySelectorAll(".hud, .joystick, .touch-actions")]
    .filter((el) => {
      const r = el.getBoundingClientRect(); const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.display !== "none" && st.visibility !== "hidden";
    })
    .map((el) => ({ name: el.className, r: el.getBoundingClientRect() }));
  const bad = [];
  for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
    const a = els[i].r, b = els[j].r;
    const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (ox > 6 && oy > 6) bad.push(`${els[i].name} x ${els[j].name} (${Math.round(ox)}x${Math.round(oy)})`);
  }
  const offscreen = els.filter(({ r }) => r.left < -2 || r.top < -2 || r.right > innerWidth + 2 || r.bottom > innerHeight + 2)
    .map(({ name }) => name);
  return { bad, offscreen, count: els.length };
};

try {
  const a = await player("Sohit");
  await click(a, "Create couple");
  await waitFor(a, () => Boolean(document.querySelector(".top-left")), "A in island");
  const code = await a.evaluate(() => new URLSearchParams(location.search).get("room"));
  const b = await player("Partner");
  await b.goto(`${BASE}/?room=${code}`, { waitUntil: "domcontentloaded" });
  await waitFor(b, () => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Join island")), "B invite");
  await click(b, "Join island");
  await waitFor(a, () => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("Pair with") && !x.disabled), "pair ready");
  await b.bringToFront();
  for (let i = 0; i < 8; i++) {
    await click(a, "Pair with"); await sleep(2000);
    if (await b.evaluate(() => document.body.innerText.includes("wants to pair with you"))) break;
  }
  for (let i = 0; i < 10; i++) {
    await click(b, "Accept pairing"); await sleep(1500);
    if (await a.evaluate(() => window.__pairbound.couple().paired)) break;
    await click(a, "Pair with"); await sleep(1000);
  }
  await waitFor(a, () => window.__pairbound.couple().paired, "paired", 15000);
  await a.bringToFront();
  await click(a, "Hold hands");
  await b.bringToFront();
  await waitFor(b, () => document.body.innerText.includes("hold hands and follow you"), "follow request");
  for (let i = 0; i < 10; i++) {
    await click(b, "Accept hold hands"); await sleep(1500);
    if (await a.evaluate(() => Boolean(window.__pairbound.couple().followFollower))) break;
    await click(a, "Hold hands"); await sleep(1000);
  }
  await a.bringToFront();
  await waitFor(a, () => Boolean(window.__pairbound.couple().followFollower), "following");
  await sleep(2500); // sync rises (test rate)

  const sizes = [
    [360, 800, true], [390, 844, true], [412, 915, true], [844, 390, true],
    [768, 1024, true], [1366, 768, false], [1920, 1080, false],
  ];
  for (const [w, h, touch] of sizes) {
    await a.setViewport({ width: w, height: h, isMobile: touch, hasTouch: touch, deviceScaleFactor: 0.6 });
    await sleep(500);
    const report = await a.evaluate(overlapReport);
    check(`${w}x${h} no HUD overlap/offscreen`, report.bad.length === 0 && report.offscreen.length === 0,
      [...report.bad, ...report.offscreen].join("; ") || `${report.count} elements`);
    if (w === 390) await a.screenshot({ path: "docs/mobile-layout.png" });
    if (w === 844) await a.screenshot({ path: "docs/landscape-layout.png" });
  }

  // Touch interactions at phone size: chat toggle, actions menu, joystick tap, jump tap
  await a.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await sleep(800);
  const tapButton = async (text) => {
    const box = await a.evaluate((t) => {
      const el = [...document.querySelectorAll("button")].find((x) => x.textContent.includes(t));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, text);
    if (!box) return false;
    await a.touchscreen.tap(box.x, box.y);
    await sleep(600);
    return true;
  };
  check("tap Actions opens emote menu", await tapButton("Actions") &&
    await a.evaluate(() => [...document.querySelectorAll("button")].some((x) => x.textContent.includes("wave"))));
  check("tap wave emote closes menu", await tapButton("wave") &&
    await a.evaluate(() => ![...document.querySelectorAll("button")].some((x) => x.textContent.includes("dance"))));
  const chatWasOpen = await a.evaluate(() => Boolean(document.querySelector(".chat-log")));
  await tapButton("Chat");
  const chatNowOpen = await a.evaluate(() => Boolean(document.querySelector(".chat-log")));
  check("tap Chat toggles chat", chatWasOpen !== chatNowOpen, `open ${chatWasOpen} -> ${chatNowOpen}`);
  if (!chatNowOpen) await tapButton("Chat");
  check("tap Jump reachable", await tapButton("Jump"));
  const joy = await a.evaluate(() => {
    const r = document.querySelector(".joystick").getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, bottom: innerHeight - r.bottom };
  });
  check("joystick bottom-left", joy.left < 60 && joy.bottom < 60, JSON.stringify(joy));
  const posBefore = await a.evaluate(() => window.__pairbound.position());
  await a.touchscreen.touchStart(joy.x, joy.y);
  await a.touchscreen.touchMove(joy.x, joy.y - 34);
  await sleep(1400);
  await a.touchscreen.touchEnd();
  await sleep(600);
  const posAfter = await a.evaluate(() => window.__pairbound.position());
  check("joystick touch changes avatar coordinates",
    Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z) > 0.5,
    `${posBefore.x.toFixed(1)},${posBefore.z.toFixed(1)} -> ${posAfter.x.toFixed(1)},${posAfter.z.toFixed(1)}`);
  check("follower manual joystick movement releases hand-holding",
    await a.evaluate(() => !window.__pairbound.couple().followFollower));
  // Jump changes vertical position
  const jumpSample = a.evaluate(() => new Promise((resolve) => {
    let m = 0; const t0 = Date.now();
    const iv = setInterval(() => {
      m = Math.max(m, window.__pairbound.position().y);
      if (Date.now() - t0 > 2500) { clearInterval(iv); resolve(m); }
    }, 30);
  }));
  await tapButton("Jump");
  const maxY = await jumpSample;
  check("Jump changes vertical position", maxY > 0.25, `maxY=${maxY.toFixed(2)}`);
  // Expanded chat + Actions menu + voice: no overlap on narrow phone
  await tapButton("Actions");
  await sleep(500);
  const expanded = await a.evaluate(overlapReport);
  check("expanded chat + Actions + voice no overlap (390px)",
    expanded.bad.length === 0 && expanded.offscreen.length === 0, expanded.bad.join("; "));
  await a.screenshot({ path: "docs/mobile-expanded.png" });
  await tapButton("Actions");
  await a.screenshot({ path: "docs/mobile-gameplay.png" });

  // Desktop screenshot: paired, follow (re-request if released), chat open, voice visible
  await a.setViewport({ width: 1366, height: 768, deviceScaleFactor: 0.6 });
  await sleep(800);
  if (!(await a.evaluate(() => Boolean(window.__pairbound.couple().followFollower)))) {
    await click(a, "Hold hands");
    await waitFor(b, () => document.body.innerText.includes("hold hands and follow you"), "follow again");
    await click(b, "Accept hold hands");
    await waitFor(a, () => Boolean(window.__pairbound.couple().followFollower), "following again");
  }
  if (!(await a.evaluate(() => Boolean(document.querySelector(".chat-log"))))) await click(a, "Chat");
  await sleep(600);
  const report = await a.evaluate(overlapReport);
  check("desktop final no overlap", report.bad.length === 0, report.bad.join("; "));
  await a.screenshot({ path: "docs/desktop-gameplay.png" });
  await a.screenshot({ path: "docs/hold-hands.png" });

  // Incoming pair + follow request layouts on a narrow phone (player B)
  await click(a, "Unpair");
  await sleep(700);
  await click(a, "Yes, unpair");
  await waitFor(b, () => !window.__pairbound.couple().paired, "unpaired for request layout");
  await b.setViewport({ width: 360, height: 800, isMobile: true, hasTouch: true, deviceScaleFactor: 0.8 });
  await b.bringToFront();
  for (let i = 0; i < 8; i++) {
    await click(a, "Pair with"); await sleep(1800);
    if (await b.evaluate(() => document.body.innerText.includes("wants to pair with you"))) break;
  }
  const pairLayout = await b.evaluate(overlapReport);
  check("incoming pairing request layout no overlap (360px)",
    pairLayout.bad.length === 0 && pairLayout.offscreen.length === 0, pairLayout.bad.join("; "));
  await b.screenshot({ path: "docs/mobile-pair-request.png" });
  for (let i = 0; i < 8; i++) {
    await click(b, "Accept pairing"); await sleep(1400);
    if (await a.evaluate(() => window.__pairbound.couple().paired)) break;
    await click(a, "Pair with"); await sleep(900);
  }
  await a.bringToFront();
  await click(a, "Hold hands");
  await b.bringToFront();
  await waitFor(b, () => document.body.innerText.includes("hold hands and follow you"), "follow request mobile", 20000);
  const followLayout = await b.evaluate(overlapReport);
  check("incoming follow request + expanded couple controls no overlap (360px)",
    followLayout.bad.length === 0 && followLayout.offscreen.length === 0, followLayout.bad.join("; "));
  await b.screenshot({ path: "docs/mobile-follow-request.png" });
} catch (e) {
  console.log("FAIL  unexpected:", e instanceof Error ? e.message : e); failures++;
} finally {
  await browser.close().catch(() => undefined);
  for (const c of children) c.kill("SIGTERM");
}
console.log(failures === 0 ? "\nRESPONSIVE TEST: ALL PASSED" : `\nRESPONSIVE TEST: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
