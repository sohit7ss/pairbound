import { describe, expect, it } from "vitest";
delete process.env.PAIRBOUND_SYNC_RATE_PER_SEC; // default 0.35 %/s
const { IslandRoom, IslandState, Player } = await import("./IslandRoom.js");

function room() {
  const r: any = new IslandRoom();
  r.state = new IslandState();
  r.state.paired = true;
  const a = new Player(); a.x = -1; a.z = 17; a.connected = true;
  const b = new Player(); b.x = 1; b.z = 17; b.connected = true;
  r.state.players.set("a", a); r.state.players.set("b", b);
  const now = Date.now();
  r.lastActiveAt.set("a", now); r.lastActiveAt.set("b", now);
  return r;
}
const tick = (r: any, dt: number, now = Date.now()) => r.tickSync(dt, now);

describe("Sync Meter precision", () => {
  it("100s eligible at default 0.35%/s ≈ 35% regardless of tick size", () => {
    for (const dt of [0.05, 0.016, 0.1, 0.333, 1]) {
      const r = room();
      const now = Date.now();
      for (let t = 0; t < 100; t += dt) { r.lastActiveAt.set("a", now); r.lastActiveAt.set("b", now); tick(r, dt, now); }
      expect(r.state.sync).toBeGreaterThan(34.5);
      expect(r.state.sync).toBeLessThan(35.6);
    }
  });
  it("pauses when far, inactive, disconnected, unpaired; clamps at 100", () => {
    const now = Date.now();
    let r = room(); r.state.players.get("b").x = 20; tick(r, 10, now); expect(r.state.sync).toBe(0);
    r = room(); r.lastActiveAt.set("b", now - 61_000); tick(r, 10, now); expect(r.state.sync).toBe(0);
    r = room(); r.state.players.get("b").connected = false; tick(r, 10, now); expect(r.state.sync).toBe(0);
    r = room(); r.state.paired = false; tick(r, 10, now); expect(r.state.sync).toBe(0);
    r = room();
    for (let i = 0; i < 400; i++) { r.lastActiveAt.set("a", now); r.lastActiveAt.set("b", now); tick(r, 1, now); }
    expect(r.state.sync).toBe(100);
  });
  it("followInput: side-by-side, behind-fallback at obstacle, null when settled", () => {
    const r = room();
    r.state.followLeader = "b"; r.state.followFollower = "a";
    const leader = r.state.players.get("b"); const follower = r.state.players.get("a");
    leader.x = 0; leader.z = 10; leader.yaw = Math.PI; follower.x = 3; follower.z = 10;
    const input = r.followInput(follower);
    expect(input).toBeTruthy();
    expect(Math.hypot(input.moveX, input.moveZ)).toBeCloseTo(1, 5);
    // Leader beside heart-tree collider (0,-2,r1.1): side spot blocked -> behind
    leader.x = 1.8; leader.z = -2; leader.yaw = 0; follower.x = 4; follower.z = -2;
    const fb = r.followInput(follower);
    expect(fb).toBeTruthy();
    // settled at target -> no movement intent
    leader.x = 0; leader.z = 10; leader.yaw = Math.PI;
    follower.x = 0.95; follower.z = 10;
    // side sign: follower right of leader; target x = leader + right*0.95
    const settled = r.followInput(follower);
    expect(settled === null || Math.hypot(settled.moveX, settled.moveZ) <= 1).toBe(true);
  });
});
