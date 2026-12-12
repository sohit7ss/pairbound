import { Room, Client, ServerError } from "colyseus";
import { Schema, MapSchema, defineTypes } from "@colyseus/schema";
import { randomInt, randomUUID } from "node:crypto";
import { voiceService } from "./voice.js";
import {
  AVATAR_COLORS, CODE_ALPHABET, RECONNECT_GRACE_SECONDS, SPAWNS, TICK_DT, TICK_RATE,
  IDLE_INPUT, COLLIDERS, PLAYER_RADIUS, sanitizeChat, sanitizeName, simulateQueuedTick, stepBody, type BodyState, type MoveInput, type RoomMode,
} from "@pairbound/shared";

export class Player extends Schema {
  guestId = ""; name = ""; color = "#ff6b9d"; seat = 0;
  x = 0; y = 0; z = 0; vy = 0; yaw = 0; grounded = true;
  connected = true; lastSeq = 0; emote = ""; emoteAt = 0; holding = false;
}
defineTypes(Player, {
  guestId: "string", name: "string", color: "string", seat: "number",
  x: "number", y: "number", z: "number", vy: "number", yaw: "number",
  grounded: "boolean", connected: "boolean", lastSeq: "number",
  emote: "string", emoteAt: "number", holding: "boolean",
});

export class IslandState extends Schema {
  code = ""; mode: RoomMode = "couple"; capacity = 2;
  players = new MapSchema<Player>();
  // Milestone B couple state (server-authoritative, room-scoped, temporary).
  paired = false; sync = 0;
  pairFrom = ""; followFrom = ""; followLeader = ""; followFollower = ""; blocked = false;
}
defineTypes(IslandState, {
  code: "string", mode: "string", capacity: "number", players: { map: Player },
  paired: "boolean", sync: "number",
  pairFrom: "string", followFrom: "string", followLeader: "string", followFollower: "string", blocked: "boolean",
});

interface JoinOptions { name?: string; guestId?: string; mode?: RoomMode; }
const EMOTES = new Set(["wave", "dance", "hug", "sit"]);

export class IslandRoom extends Room<IslandState> {
  private inputs = new Map<string, MoveInput[]>();
  private lastInputs = new Map<string, MoveInput>();
  // Opaque LiveKit room unique to this island instance; never derived from
  // the invite code and never sent to clients except inside their own token.
  private voiceRoom = `pairbound-${randomUUID()}`; // fresh per pairing (see beginPairing)
  private voiceParticipants = new Map<string, { identity: string; room: string }>();
  private pairingGeneration = 0; // incremented on every pairing begin/end
  private voiceRequestSeq = new Map<string, number>(); // latest voice request per session
  private voiceRequestTimes = new Map<string, number[]>();
  private chatTimes = new Map<string, number[]>();
  // Production default is 60s; operators/tests may shorten via server env only.
  private graceSeconds = Math.max(0.2, Number(process.env.PAIRBOUND_RECONNECT_GRACE_SECONDS) || RECONNECT_GRACE_SECONDS);
  // Milestone B config (server env only; clients cannot influence these).
  private pairTtlMs = Math.max(200, Number(process.env.PAIRBOUND_PAIR_TTL_MS) || 30_000);
  private syncRate = Math.max(0, Number(process.env.PAIRBOUND_SYNC_RATE_PER_SEC) || 0.35); // %/s
  private syncDistance = Math.max(1, Number(process.env.PAIRBOUND_SYNC_DISTANCE) || 6);
  private pairRequestAt = 0; private followRequestAt = 0;
  private syncValue = 0; // full precision; state.sync is the rounded published value
  private blockedBy = new Set<string>(); // sessionIds who blocked their partner
  private lastActiveAt = new Map<string, number>();

  onCreate(options: JoinOptions) {
    this.state = new IslandState();
    this.state.mode = options.mode === "friends" ? "friends" : "couple";
    this.state.capacity = this.state.mode === "friends" ? 4 : 2;
    this.maxClients = this.state.capacity;
    this.state.code = this.makeCode();
    this.setMetadata({ code: this.state.code, mode: this.state.mode });
    this.setPatchRate(1000 / TICK_RATE);
    this.setSimulationInterval((deltaMs) => this.tick(deltaMs / 1000), 1000 / TICK_RATE);

    this.onMessage("input", (client, raw: MoveInput) => {
      const p = this.state.players.get(client.sessionId);
      // Sequence validation BEFORE any gameplay side effect: stale/duplicate/
      // malformed inputs never cancel following, refresh activity, or move.
      if (!p || !p.connected || !Number.isSafeInteger(raw?.seq)) return;
      if (raw.seq <= p.lastSeq) return;
      const q = this.inputs.get(client.sessionId) ?? [];
      if (q.length > 0 && raw.seq <= q[q.length - 1].seq) return;
      if (Math.hypot(clampNum(raw.moveX), clampNum(raw.moveZ)) > 0.2 || raw.jump) {
        this.lastActiveAt.set(client.sessionId, Date.now());
        if (this.state.followFollower === client.sessionId) this.stopFollow("manual movement");
      }
      if (q.length > 40) q.splice(0, q.length - 40);
      q.push({
        seq: raw.seq,
        moveX: clampNum(raw.moveX), moveZ: clampNum(raw.moveZ),
        run: !!raw.run, jump: !!raw.jump, yaw: Number(raw.yaw) || 0,
      });
      this.inputs.set(client.sessionId, q);
    });
    this.onMessage("emote", (client, raw: { emote?: string }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !EMOTES.has(String(raw?.emote))) return;
      p.emote = String(raw.emote); p.emoteAt = Date.now();
      this.lastActiveAt.set(client.sessionId, Date.now());
    });
    this.onMessage("chat", (client, raw: { text?: string }) => {
      const p = this.state.players.get(client.sessionId);
      const text = sanitizeChat(raw?.text);
      if (!p || !text) return;
      const now = Date.now();
      const times = (this.chatTimes.get(client.sessionId) ?? []).filter((t) => now - t < 5000);
      if (times.length >= 5) { client.send("notice", { text: "Slow down a little — chat is rate-limited." }); return; }
      times.push(now); this.chatTimes.set(client.sessionId, times);
      this.lastActiveAt.set(client.sessionId, now);
      this.broadcast("chat", { from: p.name, color: p.color, text, at: now });
    });

    // Private voice for this island: authorization derives only from the
    // connected Colyseus session and server state (mode, seat, membership).
    // Caller-supplied names/ids/codes are ignored entirely.
    this.onMessage("voice:join", async (client) => {
      const deny = (message: string) => client.send("voice:error", { message });
      const p = this.state.players.get(client.sessionId);
      if (!p || !p.connected) return deny("Join the island first, then tap Join private voice.");
      if (this.state.mode !== "couple") return deny("Private voice is for couple islands. Friend islands are text-only in this release.");
      if (!this.state.paired) return deny("Pair up first — private voice is only for the paired couple on this island.");
      const now = Date.now();
      const times = (this.voiceRequestTimes.get(client.sessionId) ?? []).filter((t) => now - t < 10000);
      if (times.length >= 5) return deny("Too many voice attempts — wait a few seconds.");
      times.push(now); this.voiceRequestTimes.set(client.sessionId, times);
      const svc = voiceService();
      if (!svc.enabled) return deny("Private voice is not configured on this server yet. Chat still works.");
      // Capture pairing identity + request id before the async step. A grant
      // is only honoured for the SAME pairing and the LATEST request.
      const generation = this.pairingGeneration;
      const roomAtRequest = this.voiceRoom;
      const requestId = (this.voiceRequestSeq.get(client.sessionId) ?? 0) + 1;
      this.voiceRequestSeq.set(client.sessionId, requestId);
      try {
        const grant = await svc.issue({ voiceRoom: roomAtRequest, seat: p.seat });
        const still = this.state.players.get(client.sessionId);
        const current = still && still.connected && this.state.paired
          && this.pairingGeneration === generation && this.voiceRoom === roomAtRequest
          && this.voiceRequestSeq.get(client.sessionId) === requestId;
        if (!current) { void svc.remove(grant.voiceRoom, grant.identity); return deny("Pairing or your island session ended. Pair up, then tap Join private voice."); }
        const previous = this.voiceParticipants.get(client.sessionId);
        if (previous && previous.identity !== grant.identity) void svc.remove(previous.room, previous.identity);
        this.voiceParticipants.set(client.sessionId, { identity: grant.identity, room: grant.voiceRoom });
        client.send("voice:token", { url: grant.url, token: grant.token, identity: grant.identity });
      } catch {
        deny("Could not start private voice. Chat still works — try again in a moment.");
      }
    });
    this.onMessage("voice:leave", (client) => {
      void this.endVoice(client.sessionId);
      client.send("voice:left", {});
    });
    this.registerCoupleHandlers();
  }

  // ---- Milestone B: pairing, sync, hold-hands/follow, block ----
  // All state derives from server session/membership. Client payloads are
  // ignored: a fabricated message cannot pair anyone or award sync.
  private partnerOf(sessionId: string): [string, Player] | null {
    for (const [id, p] of this.state.players.entries()) if (id !== sessionId) return [id, p];
    return null;
  }
  private coupleEvent(text: string) { this.broadcast("couple", { text }); }
  /** state.blocked always reflects whether anyone present has blocked. */
  private syncBlocked() {
    for (const id of [...this.blockedBy]) if (!this.state.players.has(id)) this.blockedBy.delete(id);
    this.state.blocked = this.blockedBy.size > 0;
  }
  private clearRequests() {
    this.state.pairFrom = ""; this.state.followFrom = "";
    this.pairRequestAt = 0; this.followRequestAt = 0;
  }
  private stopFollow(reason: string) {
    if (!this.state.followLeader && !this.state.followFollower) return;
    this.state.followLeader = ""; this.state.followFollower = "";
    for (const p of this.state.players.values()) p.holding = false;
    this.coupleEvent(`Hand-holding stopped (${reason}).`);
  }
  private beginPairing() {
    this.pairingGeneration++;
    this.voiceRoom = `pairbound-${randomUUID()}`; // fresh private room per pairing
    this.state.pairFrom = ""; this.state.paired = true;
  }
  private endPairing(reason: string) {
    const was = this.state.paired;
    this.pairingGeneration++; // invalidate grants captured for the old pairing
    this.state.paired = false; this.state.sync = 0; this.syncValue = 0;
    this.clearRequests(); this.stopFollow(reason);
    // Ending pairing revokes private voice for BOTH participants promptly.
    for (const id of [...this.voiceParticipants.keys()]) void this.endVoice(id);
    if (was) { this.broadcast("voice:ended", {}); this.coupleEvent(`Pairing ended (${reason}). Sync reset; private voice closed for both.`); }
  }
  private registerCoupleHandlers() {
    const guard = (client: Client): [Player, string, Player] | null => {
      const p = this.state.players.get(client.sessionId);
      const partner = this.partnerOf(client.sessionId);
      if (this.state.mode !== "couple" || !p || !p.connected || !partner) return null;
      return [p, partner[0], partner[1]];
    };
    this.onMessage("pair:request", (client) => {
      const g = guard(client); if (!g) return;
      const [p, partnerId, partner] = g;
      if (this.state.paired || !partner.connected) return;
      if (this.blockedBy.size > 0) { client.send("notice", { text: "Pairing is blocked on this island." }); return; }
      if (this.state.pairFrom === client.sessionId) return; // duplicate: ignore
      if (this.state.pairFrom === partnerId) {
        // Simultaneous requests = mutual consent, deterministically paired once.
        this.beginPairing();
        this.coupleEvent(`💗 ${p.name} and ${partner.name} are paired! Stay close together to raise your Sync Meter.`);
        return;
      }
      this.state.pairFrom = client.sessionId; this.pairRequestAt = Date.now();
      this.coupleEvent(`${p.name} sent a pairing request.`);
    });
    this.onMessage("pair:accept", (client) => {
      const g = guard(client); if (!g) return;
      const [p, partnerId, partner] = g;
      if (this.state.paired || this.state.pairFrom !== partnerId) return; // only recipient can accept
      if (Date.now() - this.pairRequestAt > this.pairTtlMs) { this.clearRequests(); this.coupleEvent("Pairing request expired."); return; }
      this.beginPairing();
      this.coupleEvent(`💗 ${partner.name} and ${p.name} are paired! Stay close together to raise your Sync Meter.`);
    });
    this.onMessage("pair:decline", (client) => {
      const g = guard(client); if (!g) return;
      if (this.state.pairFrom !== g[1]) return;
      this.clearRequests(); this.coupleEvent(`${g[0].name} declined the pairing request.`);
    });
    this.onMessage("pair:cancel", (client) => {
      if (this.state.pairFrom !== client.sessionId) return;
      this.clearRequests(); this.coupleEvent("Pairing request cancelled.");
    });
    this.onMessage("pair:unpair", (client) => {
      if (!this.state.players.has(client.sessionId) || !this.state.paired) return;
      this.endPairing("unpaired");
    });
    this.onMessage("pair:block", (client) => {
      const p = this.state.players.get(client.sessionId);
      if (this.state.mode !== "couple" || !p || !p.connected) return;
      this.blockedBy.add(client.sessionId); this.syncBlocked();
      this.endPairing("blocked");
      this.coupleEvent(`${p.name} blocked pairing on this island.`);
    });
    this.onMessage("pair:unblock", (client) => {
      if (this.blockedBy.delete(client.sessionId)) {
        this.syncBlocked();
        this.coupleEvent(this.state.blocked ? "One block removed — pairing is still blocked by your partner." : "Pairing unblocked on this island.");
      } else if (this.state.blocked) {
        client.send("notice", { text: "Only the person who blocked can unblock pairing." });
      }
    });
    this.onMessage("follow:request", (client) => {
      const g = guard(client); if (!g) return;
      const [p, partnerId, partner] = g;
      if (!this.state.paired || !partner.connected || this.state.followFollower) return;
      if (this.state.followFrom === client.sessionId) return;
      if (this.state.followFrom === partnerId) { // simultaneous: first requester follows
        this.state.followFrom = ""; this.state.followFollower = partnerId; this.state.followLeader = client.sessionId;
        for (const pl of this.state.players.values()) pl.holding = true;
        this.coupleEvent(`🤝 ${partner.name} is holding hands with ${p.name}. Move to let go.`);
        return;
      }
      this.state.followFrom = client.sessionId; this.followRequestAt = Date.now();
      this.coupleEvent(`${p.name} wants to hold hands and follow.`);
    });
    this.onMessage("follow:accept", (client) => {
      const g = guard(client); if (!g) return;
      const [p, partnerId, partner] = g;
      if (!this.state.paired || this.state.followFrom !== partnerId) return;
      if (Date.now() - this.followRequestAt > this.pairTtlMs) { this.state.followFrom = ""; this.coupleEvent("Hold-hands request expired."); return; }
      this.state.followFrom = ""; this.state.followFollower = partnerId; this.state.followLeader = client.sessionId;
      for (const pl of this.state.players.values()) pl.holding = true;
      this.coupleEvent(`🤝 ${partner.name} is holding hands with ${p.name}. Move to let go.`);
    });
    this.onMessage("follow:decline", (client) => {
      const g = guard(client); if (!g || this.state.followFrom !== g[1]) return;
      this.state.followFrom = ""; this.coupleEvent(`${g[0].name} declined hold-hands.`);
    });
    this.onMessage("follow:cancel", (client) => {
      if (this.state.followFrom === client.sessionId) { this.state.followFrom = ""; this.coupleEvent("Hold-hands request cancelled."); return; }
      if (this.state.followFollower === client.sessionId || this.state.followLeader === client.sessionId) this.stopFollow("released");
    });
  }

  /** Promptly end voice access for a session (leave, disconnect, seat loss). */
  private async endVoice(sessionId: string): Promise<void> {
    // Invalidate any in-flight token request for this session first.
    this.voiceRequestSeq.set(sessionId, (this.voiceRequestSeq.get(sessionId) ?? 0) + 1);
    const participant = this.voiceParticipants.get(sessionId);
    if (!participant) return;
    this.voiceParticipants.delete(sessionId);
    await voiceService().remove(participant.room, participant.identity);
  }

  onDispose() {
    for (const participant of this.voiceParticipants.values()) {
      void voiceService().remove(participant.room, participant.identity);
    }
    this.voiceParticipants.clear();
  }

  private makeCode(): string {
    const part = () => Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    return `${part()}-${part()}`;
  }

  onJoin(client: Client, options: JoinOptions) {
    const guestId = String(options.guestId ?? "").slice(0, 64);
    if (!guestId) throw new ServerError(400, "Missing guest identity.");
    for (const p of this.state.players.values()) {
      if (p.guestId === guestId) throw new ServerError(409, "You are already in this room in another tab.");
    }
    if (this.state.players.size >= this.state.capacity) throw new ServerError(403, "This island is full.");
    const used = new Set([...this.state.players.values()].map((p) => p.seat));
    const seat = [0, 1, 2, 3].find((s) => !used.has(s)) ?? 0;
    const p = new Player();
    p.guestId = guestId; p.name = sanitizeName(options.name); p.seat = seat;
    p.color = AVATAR_COLORS[seat]; p.x = SPAWNS[seat].x; p.z = SPAWNS[seat].z; p.yaw = Math.PI;
    this.state.players.set(client.sessionId, p);
    this.lastActiveAt.set(client.sessionId, Date.now());
    this.syncBlocked();
    client.send("welcome", { code: this.state.code, mode: this.state.mode, capacity: this.state.capacity, seat });
  }

  async onLeave(client: Client, consented: boolean) {
    // Leaving the island or losing the game connection ends voice promptly;
    // after game reconnection the player taps Join private voice again.
    void this.endVoice(client.sessionId);
    const p = this.state.players.get(client.sessionId);
    if (!p) return;
    // Pending requests never survive a disconnect; follow stops at once.
    // Accepted pairing + sync survive the reconnect grace period only.
    this.clearRequests(); this.stopFollow("disconnect");
    if (consented) {
      this.endPairing("partner left");
      this.state.players.delete(client.sessionId); this.inputs.delete(client.sessionId); this.lastInputs.delete(client.sessionId);
      this.lastActiveAt.delete(client.sessionId); this.blockedBy.delete(client.sessionId); this.voiceRequestSeq.delete(client.sessionId); this.syncBlocked();
      return;
    }
    // Reserve the seat for the reconnect grace period; do not keep moving while away.
    p.connected = false;
    this.inputs.delete(client.sessionId);
    this.lastInputs.set(client.sessionId, { ...IDLE_INPUT, seq: p.lastSeq });
    try {
      await this.allowReconnection(client, this.graceSeconds);
      p.connected = true;
      client.send("welcome", { code: this.state.code, mode: this.state.mode, capacity: this.state.capacity, seat: p.seat, reconnected: true });
    } catch {
      this.endPairing("reconnect grace expired");
      this.state.players.delete(client.sessionId);
      this.inputs.delete(client.sessionId);
      this.lastInputs.delete(client.sessionId);
      this.lastActiveAt.delete(client.sessionId); this.blockedBy.delete(client.sessionId); this.voiceRequestSeq.delete(client.sessionId); this.syncBlocked();
    }
  }

  private tick(dtSeconds: number) {
    const now = Date.now();
    if (this.state.pairFrom && now - this.pairRequestAt > this.pairTtlMs) {
      this.state.pairFrom = ""; this.coupleEvent("Pairing request expired.");
    }
    if (this.state.followFrom && now - this.followRequestAt > this.pairTtlMs) {
      this.state.followFrom = ""; this.coupleEvent("Hold-hands request expired.");
    }
    // Server elapsed time governs distance: exactly one simulation interval
    // per tick, however many inputs were batched into it.
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : TICK_DT;
    for (const [sessionId, p] of this.state.players.entries()) {
      if (!p.connected) continue;
      const queued = this.inputs.get(sessionId) ?? [];
      this.inputs.set(sessionId, []);
      const body: BodyState = { x: p.x, y: p.y, z: p.z, vy: p.vy, yaw: p.yaw, grounded: p.grounded };
      // Follower: exactly one physics step, driven by validated follow state.
      if (this.state.followFollower === sessionId) {
        const follow = this.followInput(p);
        const queuedSeq = queued.length ? queued[queued.length - 1].seq : p.lastSeq;
        // Idle input when settled: gravity/landing still apply every tick.
        Object.assign(p, stepBody(body, { ...(follow ?? IDLE_INPUT), seq: queuedSeq }, Math.min(dt, 0.1)));
        p.lastSeq = Math.max(p.lastSeq, queuedSeq);
        this.lastInputs.set(sessionId, { ...IDLE_INPUT, seq: p.lastSeq });
        continue;
      }
      const last = this.lastInputs.get(sessionId) ?? { ...IDLE_INPUT, seq: p.lastSeq };
      const result = simulateQueuedTick(body, queued, last, dt);
      this.lastInputs.set(sessionId, result.lastInput);
      p.lastSeq = Math.max(p.lastSeq, result.lastSeq);
      Object.assign(p, result.body);
    }
    this.tickSync(dt, now);
  }

  /** Server-authoritative Sync Meter: rises only while paired, both
   *  connected, recently active, and within syncDistance. Clamped 0-100. */
  private tickSync(dt: number, now: number) {
    if (!this.state.paired || this.syncValue >= 100) return;
    const entries = [...this.state.players.entries()];
    if (entries.length !== 2) return;
    const [[idA, a], [idB, b]] = entries;
    if (!a.connected || !b.connected) return;
    if (Math.hypot(a.x - b.x, a.z - b.z) > this.syncDistance) return;
    const activeWindow = 60_000;
    if (now - (this.lastActiveAt.get(idA) ?? 0) > activeWindow) return;
    if (now - (this.lastActiveAt.get(idB) ?? 0) > activeWindow) return;
    this.syncValue = Math.min(100, this.syncValue + this.syncRate * dt);
    this.state.sync = Math.round(this.syncValue * 100) / 100; // round only for publishing
  }

  /** Hold-hands follow intent: side-by-side spot, behind-fallback when
   *  blocked. Returns a movement input consumed by the single per-tick
   *  physics step (collision/gravity via stepBody). No teleporting. */
  private followInput(follower: Player): MoveInput | null {
    const leader = this.state.players.get(this.state.followLeader);
    if (!leader || !leader.connected || !follower.connected || !this.state.paired) {
      this.stopFollow("disconnect"); return null;
    }
    const fwdX = Math.sin(leader.yaw), fwdZ = Math.cos(leader.yaw);
    const rightX = fwdZ, rightZ = -fwdX;
    const side = Math.sign((follower.x - leader.x) * rightX + (follower.z - leader.z) * rightZ) || 1;
    let tx = leader.x + rightX * side * 0.95, tz = leader.z + rightZ * side * 0.95;
    const blocked = COLLIDERS.some((c) => Math.hypot(tx - c.x, tz - c.z) < c.r + PLAYER_RADIUS + 0.1)
      || Math.hypot(tx, tz) > 26.5;
    if (blocked) { tx = leader.x - fwdX * 1.25; tz = leader.z - fwdZ * 1.25; }
    const dx = tx - follower.x, dz = tz - follower.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.12) return null;
    return {
      seq: follower.lastSeq, moveX: dx / dist, moveZ: dz / dist,
      run: dist > 1.6, jump: false, yaw: follower.yaw,
    };
  }
}
function clampNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : 0;
}
