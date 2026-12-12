import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "colyseus.js";
(process as unknown as { send?: unknown }).send = undefined;
const { startServer } = await import("./index.js");
const { createVoiceService, setVoiceServiceForTests } = await import("./voice.js");

const PORT = 2589;
const WS = `ws://localhost:${PORT}`;
let httpServer: import("node:http").Server;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Fake LiveKit service recording issuance/removal; real token shape is
// verified separately below with the actual SDK.
const issued: Array<{ voiceRoom: string; seat: number; identity: string }> = [];
const removed: Array<{ voiceRoom: string; identity: string }> = [];
let counter = 0;
let issueDelayMs = 0;
const fakeVoice = {
  enabled: true,
  async issue({ voiceRoom, seat }: { voiceRoom: string; seat: number }) {
    if (issueDelayMs) await wait(issueDelayMs);
    const identity = `seat${seat}-fake-${++counter}`;
    issued.push({ voiceRoom, seat, identity });
    return { url: "wss://fake.livekit.cloud", token: `token-${identity}`, identity, voiceRoom };
  },
  async remove(voiceRoom: string, identity: string) { removed.push({ voiceRoom, identity }); },
};

async function pairUp(a: any, b: any) {
  a.send("pair:request", {});
  await wait(250);
  b.send("pair:accept", {});
  await wait(350);
}
function requestVoice(room: any): Promise<any> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timeout: true }), 4000);
    room.onMessage("voice:token", (t: any) => { clearTimeout(timer); resolve({ token: t }); });
    room.onMessage("voice:error", (e: any) => { clearTimeout(timer); resolve({ error: e.message }); });
    room.send("voice:join", { roomId: "spoofed", guestId: "spoofed", name: "spoofed" });
  });
}

beforeAll(async () => {
  setVoiceServiceForTests(fakeVoice);
  ({ httpServer } = await startServer(PORT));
});
afterAll(async () => { setVoiceServiceForTests(null); httpServer.close(); });

describe("private couple voice authorization", () => {
  it("both couple seats get tokens for the same opaque voice room; other island gets a different room", async () => {
    const a = await new Client(WS).create("island", { name: "A", guestId: "va", mode: "couple" });
    const b = await new Client(WS).joinById(a.roomId, { name: "B", guestId: "vb" });
    // Unpaired couple-island players cannot get voice tokens (Milestone B).
    const denied = await requestVoice(a);
    expect(denied.error).toMatch(/pair up first/i);
    await pairUp(a, b);
    const ra = await requestVoice(a);
    const rb = await requestVoice(b);
    expect(ra.token?.token).toBeTruthy();
    expect(rb.token?.token).toBeTruthy();
    expect(ra.token.identity).not.toBe(rb.token.identity);
    const rooms = issued.slice(-2).map((i) => i.voiceRoom);
    expect(rooms[0]).toBe(rooms[1]); // same island -> same private voice room
    expect(rooms[0]).not.toContain(a.roomId); // opaque, not derived from ids/codes

    // A player on another couple island cannot obtain access to this call:
    // they only ever receive a token for their own island's voice room.
    const c = await new Client(WS).create("island", { name: "C", guestId: "vc", mode: "couple" });
    const d = await new Client(WS).joinById(c.roomId, { name: "D", guestId: "vd" });
    await pairUp(c, d);
    const rc = await requestVoice(c);
    expect(rc.token?.token).toBeTruthy();
    expect(issued[issued.length - 1].voiceRoom).not.toBe(rooms[0]);
    await d.leave(true);

    // Departed player: leaving the island removes voice participant, and the
    // departed connection can no longer request a token.
    const bIdentity = rb.token.identity;
    await b.leave(true);
    await wait(300);
    expect(removed.some((r) => r.identity === bIdentity)).toBe(true);

    await a.leave(true); await c.leave(true);
  }, 30000);

  it("friend-room player is denied; disconnect ends voice promptly", async () => {
    const f = await new Client(WS).create("island", { name: "F", guestId: "vf", mode: "friends" });
    const rf = await requestVoice(f);
    expect(rf.error).toMatch(/couple islands/i);
    expect(rf.token).toBeUndefined();
    await f.leave(true);

    const a = await new Client(WS).create("island", { name: "A2", guestId: "va2", mode: "couple" });
    const b2 = await new Client(WS).joinById(a.roomId, { name: "B2", guestId: "vb2" });
    await pairUp(a, b2);
    const ra = await requestVoice(a);
    expect(ra.token?.token).toBeTruthy();
    a.connection.close(); // lose game connection without leaving voice first
    await wait(500);
    expect(removed.some((r) => r.identity === ra.token.identity)).toBe(true);
  }, 30000);

  it("unpair/block remove BOTH participants; delayed token cannot restore; re-pair is fresh; leave voice preserves pair; reconnect never auto-issues", async () => {
    const a: any = await new Client(WS).create("island", { name: "LA", guestId: "vla", mode: "couple" });
    const b: any = await new Client(WS).joinById(a.roomId, { name: "LB", guestId: "vlb" });
    await pairUp(a, b);
    const ra = await requestVoice(a); const rb = await requestVoice(b);
    expect(ra.token && rb.token).toBeTruthy();
    // leaving voice preserves pairing
    a.send("voice:leave", {}); await wait(400);
    expect(a.state.paired).toBe(true);
    expect(removed.some((r) => r.identity === ra.token.identity)).toBe(true);
    const ra2 = await requestVoice(a);
    // unpair removes both active participants
    a.send("pair:unpair", {}); await wait(500);
    expect(removed.some((r) => r.identity === ra2.token.identity)).toBe(true);
    expect(removed.some((r) => r.identity === rb.token.identity)).toBe(true);
    expect((await requestVoice(a)).error).toMatch(/pair up first/i);
    // delayed token response after unpair must not restore voice
    await pairUp(a, b);
    issueDelayMs = 900;
    const delayed = requestVoice(a);
    await wait(200);
    b.send("pair:unpair", {});
    const delayedResult = await delayed;
    issueDelayMs = 0;
    expect(delayedResult.token).toBeUndefined();
    expect(delayedResult.error).toBeTruthy();
    // re-pairing starts a fresh voice session (new identity)
    await pairUp(a, b);
    const ra3 = await requestVoice(a); const rb3 = await requestVoice(b);
    expect(ra3.token.identity).not.toBe(ra2.token.identity);
    // block removes both
    b.send("pair:block", {}); await wait(500);
    expect(removed.some((r) => r.identity === ra3.token.identity)).toBe(true);
    expect(removed.some((r) => r.identity === rb3.token.identity)).toBe(true);
    b.send("pair:unblock", {}); await wait(300);
    await pairUp(a, b);
    const issuedBefore = issued.length;
    const token = a.reconnectionToken;
    a.connection.close(); await wait(600);
    const a2: any = await new Client(WS).reconnect(token);
    await wait(600);
    expect(issued.length).toBe(issuedBefore); // reconnect never auto-issues/enables mic
    expect(a2.state.paired).toBe(true);
    await a2.leave(true); await b.leave(true);
  }, 40000);

  it("delayed grant from a previous pairing is rejected after unpair + re-pair", async () => {
    const a: any = await new Client(WS).create("island", { name: "GA", guestId: "vga", mode: "couple" });
    const b: any = await new Client(WS).joinById(a.roomId, { name: "GB", guestId: "vgb" });
    await pairUp(a, b);
    issueDelayMs = 1500;
    const original = requestVoice(a); // captures generation N
    await wait(250);
    a.send("pair:unpair", {}); await wait(300);
    await pairUp(a, b); // generation N+2, fresh voice room
    const originalResult = await original; // completes during new pairing
    issueDelayMs = 0;
    expect(originalResult.token).toBeUndefined();
    expect(originalResult.error).toBeTruthy();
    // Fresh request in the new pairing works and uses a different room.
    const fresh = await requestVoice(a);
    expect(fresh.token).toBeTruthy();
    const staleGrant = issued[issued.length - 2];
    expect(fresh.token.voiceRoom).not.toBe(staleGrant.voiceRoom);
    expect(removed.some((r) => r.identity === staleGrant.identity)).toBe(true);
    await a.leave(true); await b.leave(true);
  }, 40000);

  it("real SDK token grants microphone-only, no admin/data/camera, short TTL", async () => {
    const svc = createVoiceService({
      LIVEKIT_URL: "wss://example.livekit.cloud",
      LIVEKIT_API_KEY: "testkey",
      LIVEKIT_API_SECRET: "testsecret-testsecret-testsecret",
    });
    const grant = await svc.issue({ voiceRoom: "pairbound-test-room", seat: 1 });
    const payload = JSON.parse(Buffer.from(grant.token.split(".")[1], "base64url").toString());
    expect(payload.sub).toBe(grant.identity);
    expect(payload.exp - payload.nbf).toBeLessThanOrEqual(10 * 60 + 5);
    expect(payload.video).toMatchObject({
      roomJoin: true, room: "pairbound-test-room",
      canPublish: true, canSubscribe: true, canPublishData: false,
    });
    expect(payload.video.canPublishSources).toEqual(["microphone"]);
    expect(payload.video.roomAdmin ?? false).toBe(false);
    expect(payload.video.roomRecord ?? false).toBe(false);
    expect(payload.video.roomCreate ?? false).toBe(false);
    expect(payload.video.roomList ?? false).toBe(false);
    expect(payload.video.ingressAdmin ?? false).toBe(false);
  });
});
