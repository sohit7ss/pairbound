import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "colyseus.js";
// Colyseus pulls in @pm2/io, which hijacks process.send when present (vitest IPC). Disable before importing the server.
(process as unknown as { send?: unknown }).send = undefined;
const { startServer } = await import("./index.js");

const PORT = 2577;
const WS = `ws://localhost:${PORT}`;
let httpServer: import("node:http").Server;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => { ({ httpServer } = await startServer(PORT)); });
afterAll(async () => { httpServer.close(); });

describe("Milestone A multiplayer", () => {
  it("two players meet via room code, move authoritatively, wave; full + invalid handled", async () => {
    const a = await new Client(WS).create("island", { name: "Asha", guestId: "guest-a", mode: "couple" });
    await wait(200); // first state patch
    const code = (a.state as any).code as string;
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const bad = await fetch(`http://localhost:${PORT}/api/rooms/ZZZZ-ZZZZ`);
    expect(bad.status).toBe(404);

    const lookup = await (await fetch(`http://localhost:${PORT}/api/rooms/${code}`)).json();
    const b = await new Client(WS).joinById(lookup.roomId, { name: "Ravi", guestId: "guest-b" });
    await wait(150);
    expect((a.state as any).players.size).toBe(2);
    expect((b.state as any).players.size).toBe(2);


    // authoritative movement: B walks north, A observes the new position
    const before = (a.state as any).players.get(b.sessionId).z;
    for (let seq = 1; seq <= 20; seq++) { b.send("input", { seq, moveX: 0, moveZ: -1, run: false, jump: seq === 1, yaw: 0 }); await wait(52); }
    await wait(200);
    const after = (a.state as any).players.get(b.sessionId);
    expect(after.z).toBeLessThan(before - 2);
    expect(after.lastSeq).toBe(20);

    // wave emote is visible to the other player
    b.send("emote", { emote: "wave" });
    await wait(200);
    expect((a.state as any).players.get(b.sessionId).emote).toBe("wave");

    // chat reaches the other player
    const chatPromise = new Promise<any>((resolve) => a.onMessage("chat", resolve));
    b.send("chat", { text: "hello island" });
    expect((await chatPromise).text).toBe("hello island");

    // capacity rejection is its own outcome: third join to a full couple room
    await expect(new Client(WS).joinById(lookup.roomId, { name: "Third", guestId: "guest-c" }))
      .rejects.toMatchObject({ message: expect.stringMatching(/full|locked/i) });

    await a.leave(true); await b.leave(true);
  }, 30000);

  it("friend room holds four and reconnect restores the same seat", async () => {
    const host = await new Client(WS).create("island", { name: "P1", guestId: "f1", mode: "friends" });
    const roomId = host.roomId;
    const others = [];
    for (let i = 2; i <= 4; i++) others.push(await new Client(WS).joinById(roomId, { name: `P${i}`, guestId: `f${i}` }));
    await wait(150);
    expect((host.state as any).players.size).toBe(4);
    await expect(new Client(WS).joinById(roomId, { name: "P5", guestId: "f5" }))
      .rejects.toMatchObject({ message: expect.stringMatching(/full|locked/i) });

    const seatBefore = (host.state as any).players.get(others[0].sessionId).seat;
    const token = others[0].reconnectionToken;
    others[0].connection.close(); // unexpected disconnect, seat reserved
    await wait(300);
    expect((host.state as any).players.size).toBe(4); // seat still held
    expect((host.state as any).players.get(others[0].sessionId).connected).toBe(false);
    const back = await new Client(WS).reconnect(token);
    await wait(200);
    expect((host.state as any).players.size).toBe(4);
    expect((host.state as any).players.get(back.sessionId).seat).toBe(seatBefore);
    expect((host.state as any).players.get(back.sessionId).connected).toBe(true);

    await host.leave(true); await back.leave(true);
    for (const o of others.slice(1)) await o.leave(true);
  }, 30000);

  it("duplicate identity in a friend room with spare seats gets the duplicate outcome, not capacity", async () => {
    const host = await new Client(WS).create("island", { name: "D1", guestId: "dup-1", mode: "friends" });
    await wait(150);
    expect((host.state as any).players.size).toBe(1); // 3 spare seats
    await expect(new Client(WS).joinById(host.roomId, { name: "D1 again", guestId: "dup-1" }))
      .rejects.toMatchObject({ message: expect.stringMatching(/already in this room/i) });
    await wait(150);
    expect((host.state as any).players.size).toBe(1); // no second avatar created
    await host.leave(true);
  }, 30000);

  it("seat is released after grace expiry and a new player can take it", async () => {
    process.env.PAIRBOUND_RECONNECT_GRACE_SECONDS = "1"; // test-only shortening; production default stays 60
    try {
      const host = await new Client(WS).create("island", { name: "G1", guestId: "grace-1", mode: "couple" });
      const guest = await new Client(WS).joinById(host.roomId, { name: "G2", guestId: "grace-2" });
      await wait(150);
      expect((host.state as any).players.size).toBe(2);
      guest.connection.close();
      await wait(300);
      expect((host.state as any).players.size).toBe(2); // still reserved inside grace
      await wait(1600); // past the 1s test grace
      expect((host.state as any).players.size).toBe(1); // seat released
      const newcomer = await new Client(WS).joinById(host.roomId, { name: "G3", guestId: "grace-3" });
      await wait(150);
      expect((host.state as any).players.size).toBe(2);
      await host.leave(true); await newcomer.leave(true);
    } finally {
      delete process.env.PAIRBOUND_RECONNECT_GRACE_SECONDS;
    }
  }, 30000);
});
