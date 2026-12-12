import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "colyseus.js";
(process as unknown as { send?: unknown }).send = undefined;
process.env.PAIRBOUND_PAIR_TTL_MS = "700";
process.env.PAIRBOUND_SYNC_RATE_PER_SEC = "60"; // fast for tests; prod default 0.35
const { startServer } = await import("./index.js");

const PORT = 2591;
const WS = `ws://localhost:${PORT}`;
let httpServer: import("node:http").Server;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const move = (room: any, moveX: number, moveZ: number, run = false) =>
  room.send("input", { seq: ++seq, moveX, moveZ, run, jump: false, yaw: 0 });
async function moveFor(room: any, moveX: number, moveZ: number, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) { move(room, moveX, moveZ, true); await wait(50); }
  move(room, 0, 0);
}
const pos = (room: any, id: string) => room.state.players.get(id);
async function pairUp(a: any, b: any) {
  a.send("pair:request", {});
  for (let i = 0; i < 40 && b.state.pairFrom !== a.sessionId; i++) await wait(100);
  b.send("pair:accept", {});
  for (let i = 0; i < 40 && !a.state.paired; i++) await wait(100);
}
async function couple(ga: string, gb: string) {
  const a: any = await new Client(WS).create("island", { name: "A", guestId: ga, mode: "couple" });
  const b: any = await new Client(WS).joinById(a.roomId, { name: "B", guestId: gb });
  await wait(300);
  return [a, b] as const;
}

beforeAll(async () => { ({ httpServer } = await startServer(PORT)); });
afterAll(async () => { httpServer.close(); });

describe("Milestone B pairing / sync / follow", () => {
  it("request+accept pairs both; spoofed messages cannot pair or award sync", async () => {
    const [a, b] = await couple("ca1", "cb1");
    // Fabricated payloads on real message types are ignored by the server.
    a.send("pair:accept", { paired: true, sync: 100, from: b.sessionId });
    a.send("follow:accept", { paired: true });
    move(a, 0, 0);
    await wait(400);
    expect(a.state.paired).toBe(false);
    expect(a.state.sync).toBe(0);
    await pairUp(a, b);
    expect(a.state.paired).toBe(true);
    expect(b.state.paired).toBe(true);
    // duplicate request while paired is a no-op
    a.send("pair:request", {}); await wait(250);
    expect(a.state.paired).toBe(true); expect(a.state.pairFrom).toBe("");
    await a.leave(true); await b.leave(true);
  }, 30000);

  it("decline, cancel, expiry, simultaneous requests", async () => {
    const [a, b] = await couple("ca2", "cb2");
    a.send("pair:request", {}); await wait(250);
    expect(b.state.pairFrom).toBe(a.sessionId);
    b.send("pair:decline", {}); await wait(300);
    expect(a.state.pairFrom).toBe(""); expect(a.state.paired).toBe(false);
    a.send("pair:request", {}); await wait(250);
    a.send("pair:cancel", {}); await wait(300);
    expect(b.state.pairFrom).toBe("");
    a.send("pair:request", {}); await wait(1100); // TTL 700ms in tests
    expect(a.state.pairFrom).toBe(""); expect(a.state.paired).toBe(false);
    b.send("pair:accept", {}); await wait(300); // expired: accept does nothing
    expect(a.state.paired).toBe(false);
    // simultaneous requests -> mutual consent, paired exactly once
    a.send("pair:request", {}); b.send("pair:request", {}); await wait(500);
    expect(a.state.paired).toBe(true); expect(b.state.paired).toBe(true);
    expect(a.state.pairFrom).toBe("");
    await a.leave(true); await b.leave(true);
  }, 30000);

  it("sync rises only paired+close+active, pauses when far, clamps at 100, resets on unpair", async () => {
    const [a, b] = await couple("ca3", "cb3");
    await wait(600);
    expect(a.state.sync).toBe(0); // unpaired: no sync
    await pairUp(a, b);
    move(a, 0.1, 0); move(b, -0.1, 0); // activity
    await wait(800);
    const risen = a.state.sync;
    expect(risen).toBeGreaterThan(5);
    // separate far apart -> progression pauses
    await moveFor(a, -1, 0, 2500);
    const farSync = a.state.sync;
    await wait(800);
    expect(a.state.sync).toBeLessThanOrEqual(farSync + 0.01);
    // back together -> rises to clamp
    await moveFor(a, 1, 0, 2500);
    await wait(2500);
    expect(a.state.sync).toBe(100);
    await wait(600);
    expect(a.state.sync).toBe(100); // never exceeds
    a.send("pair:unpair", {}); await wait(400);
    expect(a.state.paired).toBe(false); expect(b.state.paired).toBe(false);
    expect(a.state.sync).toBe(0);
    await a.leave(true); await b.leave(true);
  }, 40000);

  it("follow: consent, follower tracks leader without teleport, manual movement cancels", async () => {
    const [a, b] = await couple("ca4", "cb4");
    a.send("follow:request", {}); await wait(300);
    expect(a.state.followFrom).toBe(""); // unpaired cannot follow
    await pairUp(a, b);
    a.send("follow:request", {}); await wait(300);
    expect(b.state.followFrom).toBe(a.sessionId);
    a.send("follow:accept", {}); await wait(300); // requester cannot self-accept
    expect(a.state.followFollower).toBe("");
    b.send("follow:accept", {}); await wait(400);
    expect(a.state.followFollower).toBe(a.sessionId);
    expect(a.state.followLeader).toBe(b.sessionId);
    expect(pos(a, a.sessionId).holding).toBe(true);
    // leader walks north; follower should move with it, step-by-step
    const startZ = pos(a, a.sessionId).z;
    let maxJump = 0; let prev = { x: pos(a, a.sessionId).x, z: pos(a, a.sessionId).z };
    const sampler = setInterval(() => {
      const p = pos(a, a.sessionId); if (!p) return;
      maxJump = Math.max(maxJump, Math.hypot(p.x - prev.x, p.z - prev.z));
      prev = { x: p.x, z: p.z };
    }, 60);
    await moveFor(b, 0, -1, 2200);
    clearInterval(sampler);
    const follower = pos(a, a.sessionId); const leader = pos(a, b.sessionId);
    expect(follower.z).toBeLessThan(startZ - 3); // followed north
    expect(Math.hypot(follower.x - leader.x, follower.z - leader.z)).toBeLessThan(2.2); // stayed close
    expect(maxJump).toBeLessThan(1.2); // no teleport steps
    // manual movement cancels immediately
    move(a, 1, 0); await wait(900);
    expect(a.state.followFollower).toBe("");
    expect(pos(a, a.sessionId).holding).toBe(false);
    await a.leave(true); await b.leave(true);
  }, 40000);

  it("disconnect clears pending + follow, pairing survives grace reconnect; block ends all", async () => {
    const [a, b] = await couple("ca5", "cb5");
    a.send("pair:request", {}); await wait(250);
    const token = a.reconnectionToken;
    a.connection.close(); await wait(700);
    expect(b.state.pairFrom).toBe(""); // pending cleared on disconnect
    const a2: any = await new Client(WS).reconnect(token);
    await wait(400);
    await pairUp(a2, b);
    expect(b.state.paired).toBe(true);
    // follow then disconnect follower -> follow stops, pairing preserved
    a2.send("follow:request", {}); await wait(250);
    b.send("follow:accept", {}); await wait(350);
    expect(b.state.followFollower).toBe(a2.sessionId);
    const token2 = a2.reconnectionToken;
    a2.connection.close(); await wait(700);
    expect(b.state.followFollower).toBe("");
    expect(b.state.paired).toBe(true); // grace period preserves pairing
    const a3: any = await new Client(WS).reconnect(token2);
    await wait(400);
    expect(a3.state.paired).toBe(true);
    // block ends pairing/follow and prevents re-pairing until unblock
    b.send("pair:block", {}); await wait(400);
    expect(a3.state.paired).toBe(false); expect(a3.state.blocked).toBe(true);
    a3.send("pair:request", {}); await wait(300);
    expect(b.state.pairFrom).toBe("");
    b.send("pair:unblock", {}); await wait(300);
    await pairUp(a3, b);
    expect(a3.state.paired).toBe(true);
    // permanent leave ends pairing for the remaining player
    await a3.leave(true); await wait(500);
    expect(b.state.paired).toBe(false); expect(b.state.sync).toBe(0);
    await b.leave(true);
  }, 40000);

  it("stale/duplicate/malformed inputs never cancel follow or move the follower", async () => {
    const [a, b] = await couple("ca7", "cb7");
    await pairUp(a, b);
    a.send("follow:request", {}); await wait(350);
    b.send("follow:accept", {}); await wait(400);
    expect(a.state.followFollower).toBe(a.sessionId);
    move(a, 0, 0); await wait(300); // advance acknowledged seq (idle, no cancel)
    const before = pos(a, a.sessionId);
    // Stale seq (1), duplicate seq, non-integer, NaN-ish payloads with movement:
    a.send("input", { seq: 1, moveX: 1, moveZ: 1, run: true, jump: true, yaw: 0 });
    a.send("input", { seq: seq, moveX: 1, moveZ: 0, run: true, jump: false, yaw: 0 });
    a.send("input", { seq: seq + 0.5, moveX: 1, moveZ: 0, run: true, jump: false, yaw: 0 });
    a.send("input", { seq: Number.MAX_SAFE_INTEGER + 1, moveX: 1, moveZ: 0, run: true, jump: false, yaw: 0 });
    await wait(600);
    expect(a.state.followFollower).toBe(a.sessionId); // follow NOT cancelled
    const after = pos(a, a.sessionId);
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeLessThan(0.6); // no stale movement
    // A fresh valid input still cancels immediately.
    move(a, 1, 0); await wait(900);
    expect(a.state.followFollower).toBe("");
    await a.leave(true); await b.leave(true);
  }, 30000);

  it("block state: both block, unblock permission, leave recompute, replacement", async () => {
    const [a, b] = await couple("ca6", "cb6");
    a.send("pair:block", {}); await wait(350);
    expect(b.state.blocked).toBe(true);
    b.send("pair:unblock", {}); await wait(350); // non-blocker cannot unblock
    expect(a.state.blocked).toBe(true);
    b.send("pair:block", {}); await wait(350); // both independently block
    a.send("pair:unblock", {}); await wait(350);
    expect(b.state.blocked).toBe(true); // b's block remains
    // blocker leaves permanently -> blocked recomputed from remaining players
    await b.leave(true); await wait(500);
    expect(a.state.blocked).toBe(false);
    // replacement player joins a still-blocked island
    a.send("pair:block", {}); await wait(300);
    const c: any = await new Client(WS).joinById(a.roomId, { name: "C", guestId: "cc6" });
    await wait(400);
    expect(c.state.blocked).toBe(true);
    c.send("pair:request", {}); await wait(300);
    expect(a.state.pairFrom).toBe("");
    a.send("pair:unblock", {}); await wait(350);
    expect(c.state.blocked).toBe(false);
    await a.leave(true); await c.leave(true);
  }, 30000);

  it("friend room: pairing/follow unavailable", async () => {
    const a: any = await new Client(WS).create("island", { name: "F1", guestId: "cf1", mode: "friends" });
    const b: any = await new Client(WS).joinById(a.roomId, { name: "F2", guestId: "cf2" });
    await wait(300);
    a.send("pair:request", {}); a.send("follow:request", {}); await wait(400);
    expect(a.state.paired).toBe(false); expect(a.state.pairFrom).toBe("");
    await a.leave(true); await b.leave(true);
  }, 30000);
});
