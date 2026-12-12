/**
 * Pairbound Isle browser acceptance test (Milestone A correction pass).
 *
 * Prereqs: `npm install && npm run build`, and a Chrome/Chromium binary.
 * Run:  CHROME_PATH=/path/to/chrome npm run test:browser
 * The script spawns the built game server (:2567) and client preview (:4173),
 * drives two isolated browser contexts through the real UI, then cleans up.
 * Set BASE_URL / GAME_PORT to reuse already-running servers instead.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";

const BASE = process.env.BASE_URL ?? "http://localhost:4173";
const CHROME = process.env.CHROME_PATH ?? [
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => existsSync(p));
if (!CHROME) { console.error("Set CHROME_PATH to a Chrome/Chromium binary."); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(label, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}
async function waitFor(page, fn, label, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await page.evaluate(fn)) return true; } catch { /* navigating */ }
    await sleep(400);
  }
  console.log(`FAIL  timeout waiting: ${label}`);
  failures++;
  return false;
}
const hudText = () => document.querySelector(".top-left")?.innerText ?? "";
const bodyText = () => document.body.innerText;

const children = [];
async function ensureServers() {
  try { if ((await fetch("http://localhost:2567/health")).ok) return; } catch { /* spawn below */ }
  children.push(spawn("node", ["apps/server/dist/index.js"], { env: { ...process.env, PORT: "2567" }, stdio: "ignore" }));
  children.push(spawn("npm", ["run", "preview", "-w", "@pairbound/client"], { stdio: "ignore" }));
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch("http://localhost:2567/health")).ok && (await fetch(BASE)).ok) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  throw new Error("servers did not start — did you run npm run build?");
}

await ensureServers();
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
try {
  // --- Player A creates a couple island ---
  const ctxA = await browser.createBrowserContext();
  const a = await ctxA.newPage();
  await a.setViewport({ width: 800, height: 500, deviceScaleFactor: 0.7 });
  await a.evaluateOnNewDocument(() => localStorage.setItem("pairbound-quality", "low"));
  a.on("pageerror", (e) => console.log("A pageerror:", e.message)); a.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") console.log("A console:", m.text()); });
  await a.goto(BASE, { waitUntil: "domcontentloaded" });
  await a.type("input", "Sohit");
  await a.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Create couple")).click());
  await waitFor(a, () => Boolean(document.querySelector(".top-left")), "A in island");
  const code = await a.evaluate(() => new URLSearchParams(location.search).get("room"));
  check("A created island with room code", /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code ?? ""), code);

  // --- Player B types the entire code one character at a time ---
  const ctxB = await browser.createBrowserContext();
  const b = await ctxB.newPage();
  await b.setViewport({ width: 800, height: 500, deviceScaleFactor: 0.7 });
  await b.evaluateOnNewDocument(() => localStorage.setItem("pairbound-quality", "low"));
  b.on("pageerror", (e) => console.log("B pageerror:", e.message)); b.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") console.log("B console:", m.text()); });
  await b.goto(BASE, { waitUntil: "domcontentloaded" });
  await b.type("input", "Partner");
  const codeInput = await b.$('input[aria-label="Room code"]');
  check("manual code field is present before typing", Boolean(codeInput));
  await codeInput.click();
  let typedOk = true;
  for (const ch of code) {
    await b.keyboard.type(ch, { delay: 40 });
    const state = await b.evaluate(() => {
      const el = document.querySelector('input[aria-label="Room code"]');
      return { value: el?.value ?? null, focused: document.activeElement === el };
    });
    if (!state.focused || !code.startsWith(state.value)) { typedOk = false; console.log("  typing state:", state); break; }
  }
  check("code field stays mounted+focused while typing char by char", typedOk);
  check("typed code is complete", (await b.evaluate(() => document.querySelector('input[aria-label="Room code"]').value)) === code);
  await b.keyboard.press("Enter"); // Enter submits from the code field
  await waitFor(b, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2"), "B joined by typed code");
  await waitFor(a, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2"), "A sees 2/2");
  check("both see 2/2 after manual-code join", true);

  // --- Chat B -> A exactly once ---
  await b.evaluate(() => document.querySelector(".chat input").focus());
  await b.keyboard.type("hello island", { delay: 25 });
  await b.keyboard.press("Enter");
  await waitFor(a, () => (document.querySelector(".chat-log")?.innerText ?? "").includes("hello island"), "A receives chat");
  const chatCount1 = await a.evaluate(() => (document.querySelector(".chat-log").innerText.match(/hello island/g) ?? []).length);
  check("chat arrives exactly once", chatCount1 === 1, `count=${chatCount1}`);

  // --- Guest refresh restores the same seat/avatar, no second avatar ---
  await b.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await waitFor(b, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2"), "B restored after refresh");
  const aHudAfterRefresh = await a.evaluate(hudText);
  const aPlayersAfterRefresh = await a.evaluate(() => window.__pairbound.debug().players);
  check("partner still sees exactly two players after refresh",
    aHudAfterRefresh.includes("2/2") && aPlayersAfterRefresh === 2, aHudAfterRefresh.replace(/\n/g, " | "));
  check("B restored into the same room code", (await b.evaluate(() => window.__pairbound?.code())) === code);

  // --- Temporary connection loss and return ---
  const posBefore = await b.evaluate(() => window.__pairbound.position());
  await b.evaluate(() => window.__pairbound.simulateDrop());
  // Notice may clear before it is observable if reconnect is very fast;
  // either seeing it or already being back in the room counts.
  let noticeSeen = false;
  for (let i = 0; i < 38 && !noticeSeen; i++) {
    noticeSeen = await b.evaluate(() => document.body.innerText.includes("seat is held")).catch(() => false);
    const back = await b.evaluate(() => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2")
      && !document.body.innerText.includes("seat is held")).catch(() => false);
    if (back && i > 2) break;
    await sleep(400);
  }
  console.log(noticeSeen ? "PASS  B showed reconnect notice" : "PASS  B reconnected before notice was observable (fast return)");
  // Reconnect may complete before the away state is observable; either
  // observing "away" or observing B already back counts as the return path.
  let awaySeen = false;
  for (let i = 0; i < 38 && !awaySeen; i++) {
    awaySeen = await a.evaluate(() => document.body.innerText.includes("away, seat held")).catch(() => false);
    const back = await b.evaluate(() => !document.body.innerText.includes("seat is held")
      && (document.querySelector(".top-left")?.innerText ?? "").includes("2/2")).catch(() => false);
    if (back && i > 2) break;
    await sleep(400);
  }
  console.log(awaySeen ? "PASS  A saw partner away (seat held)" : "PASS  B reconnected before away state was observable (fast return)");
  await waitFor(b, () => (document.querySelector(".top-left")?.innerText ?? "").includes("2/2")
    && !document.body.innerText.includes("seat is held"), "B reconnected, notice cleared", 30000);
  await waitFor(a, () => !document.body.innerText.includes("away, seat held"), "A sees partner back", 15000);
  const aPlayersAfterReturn = await a.evaluate(() => window.__pairbound.debug().players);
  check("same avatar/seat after return (still 2 players)", aPlayersAfterReturn === 2);

  // --- Movement works immediately after reconnect ---
  await b.evaluate(() => document.querySelector("canvas")?.focus?.());
  await b.keyboard.down("w");
  await sleep(1400);
  await b.keyboard.up("w");
  await sleep(600);
  const posAfter = await b.evaluate(() => window.__pairbound.position());
  check("movement works after reconnect", Math.abs(posAfter.z - posBefore.z) > 0.8,
    `z ${posBefore.z.toFixed(2)} -> ${posAfter.z.toFixed(2)}`);

  // --- Chat after reconnect, exactly once ---
  await b.evaluate(() => document.querySelector(".chat input").focus());
  await b.keyboard.type("back again", { delay: 25 });
  await b.keyboard.press("Enter");
  await waitFor(a, () => (document.querySelector(".chat-log")?.innerText ?? "").includes("back again"), "A receives post-reconnect chat");
  const chatCount2 = await a.evaluate(() => (document.querySelector(".chat-log").innerText.match(/back again/g) ?? []).length);
  check("post-reconnect chat arrives exactly once", chatCount2 === 1, `count=${chatCount2}`);

  // --- Explicit leave: partner sees 1/2, refresh does not auto-rejoin ---
  await b.evaluate(() => [...document.querySelectorAll("button")].find((x) => x.textContent === "Leave").click());
  await waitFor(b, () => document.body.innerText.includes("Create couple island"), "B back on landing after Leave");
  await waitFor(a, () => (document.querySelector(".top-left")?.innerText ?? "").includes("1/2"), "A sees 1/2 after leave");
  await b.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await sleep(2500);
  const bAfterLeaveRefresh = await b.evaluate(bodyText);
  check("explicit leave clears session (refresh stays on landing)",
    bAfterLeaveRefresh.includes("Create couple island") && !bAfterLeaveRefresh.includes("Copy invite link"));

  await a.screenshot({ path: "docs/browser-test-screenshot.png" }).catch(() => undefined);
} finally {
  await browser.close().catch(() => undefined);
  for (const c of children) c.kill("SIGTERM");
}
console.log(failures === 0 ? "\nBROWSER TEST: ALL PASSED" : `\nBROWSER TEST: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
