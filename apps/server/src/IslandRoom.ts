import { Room, Client, ServerError } from "colyseus";
import { Schema, MapSchema, defineTypes } from "@colyseus/schema";
import { randomInt, randomUUID } from "node:crypto";
import { voiceService } from "./voice.js";
import {
  AVATAR_COLORS, CODE_ALPHABET, RECONNECT_GRACE_SECONDS, SPAWNS, TICK_DT, TICK_RATE,
  IDLE_INPUT, sanitizeChat, sanitizeName, simulateQueuedTick, type BodyState, type MoveInput, type RoomMode,
} from "@pairbound/shared";

export class Player extends Schema {
  guestId = ""; name = ""; color = "#ff6b9d"; seat = 0;
  x = 0; y = 0; z = 0; vy = 0; yaw = 0; grounded = true;
  connected = true; lastSeq = 0; emote = ""; emoteAt = 0;
}
defineTypes(Player, {
  guestId: "string", name: "string", color: "string", seat: "number",
  x: "number", y: "number", z: "number", vy: "number", yaw: "number",
  grounded: "boolean", connected: "boolean", lastSeq: "number",
  emote: "string", emoteAt: "number",
});

export class IslandState extends Schema {
  code = ""; mode: RoomMode = "couple"; capacity = 2;
  players = new MapSchema<Player>();
}
defineTypes(IslandState, { code: "string", mode: "string", capacity: "number", players: { map: Player } });

interface JoinOptions { name?: string; guestId?: string; mode?: RoomMode; }
const EMOTES = new Set(["wave", "dance", "hug", "sit"]);

export class IslandRoom extends Room<IslandState> {
  private inputs = new Map<string, MoveInput[]>();
  private lastInputs = new Map<string, MoveInput>();
  // Opaque LiveKit room unique to this island instance; never derived from
  // the invite code and never sent to clients except inside their own token.
  private voiceRoom = `pairbound-${randomUUID()}`;
  private voiceParticipants = new Map<string, string>(); // sessionId -> LiveKit identity
  private voiceRequestTimes = new Map<string, number[]>();
  private chatTimes = new Map<string, number[]>();
  // Production default is 60s; operators/tests may shorten via server env only.
  private graceSeconds = Math.max(0.2, Number(process.env.PAIRBOUND_RECONNECT_GRACE_SECONDS) || RECONNECT_GRACE_SECONDS);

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
      if (!p || !p.connected || typeof raw?.seq !== "number") return;
      if (raw.seq <= p.lastSeq) return; // drop stale/duplicate sequenced inputs
      const q = this.inputs.get(client.sessionId) ?? [];
      if (q.length > 0 && raw.seq <= q[q.length - 1].seq) return;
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
    });
    this.onMessage("chat", (client, raw: { text?: string }) => {
      const p = this.state.players.get(client.sessionId);
      const text = sanitizeChat(raw?.text);
      if (!p || !text) return;
      const now = Date.now();
      const times = (this.chatTimes.get(client.sessionId) ?? []).filter((t) => now - t < 5000);
      if (times.length >= 5) { client.send("notice", { text: "Slow down a little — chat is rate-limited." }); return; }
      times.push(now); this.chatTimes.set(client.sessionId, times);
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
      const now = Date.now();
      const times = (this.voiceRequestTimes.get(client.sessionId) ?? []).filter((t) => now - t < 10000);
      if (times.length >= 5) return deny("Too many voice attempts — wait a few seconds.");
      times.push(now); this.voiceRequestTimes.set(client.sessionId, times);
      const svc = voiceService();
      if (!svc.enabled) return deny("Private voice is not configured on this server yet. Chat still works.");
      try {
        const grant = await svc.issue({ voiceRoom: this.voiceRoom, seat: p.seat });
        // Re-validate after the async step: seat may have been lost meanwhile.
        const still = this.state.players.get(client.sessionId);
        if (!still || !still.connected) { void svc.remove(grant.voiceRoom, grant.identity); return deny("Your island session ended. Rejoin the island first."); }
        const previous = this.voiceParticipants.get(client.sessionId);
        if (previous && previous !== grant.identity) void svc.remove(this.voiceRoom, previous);
        this.voiceParticipants.set(client.sessionId, grant.identity);
        client.send("voice:token", { url: grant.url, token: grant.token, identity: grant.identity });
      } catch {
        deny("Could not start private voice. Chat still works — try again in a moment.");
      }
    });
    this.onMessage("voice:leave", (client) => {
      void this.endVoice(client.sessionId);
      client.send("voice:left", {});
    });
  }

  /** Promptly end voice access for a session (leave, disconnect, seat loss). */
  private async endVoice(sessionId: string): Promise<void> {
    const identity = this.voiceParticipants.get(sessionId);
    if (!identity) return;
    this.voiceParticipants.delete(sessionId);
    await voiceService().remove(this.voiceRoom, identity);
  }

  onDispose() {
    for (const identity of this.voiceParticipants.values()) {
      void voiceService().remove(this.voiceRoom, identity);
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
    client.send("welcome", { code: this.state.code, mode: this.state.mode, capacity: this.state.capacity, seat });
  }

  async onLeave(client: Client, consented: boolean) {
    // Leaving the island or losing the game connection ends voice promptly;
    // after game reconnection the player taps Join private voice again.
    void this.endVoice(client.sessionId);
    const p = this.state.players.get(client.sessionId);
    if (!p) return;
    if (consented) { this.state.players.delete(client.sessionId); this.inputs.delete(client.sessionId); this.lastInputs.delete(client.sessionId); return; }
    // Reserve the seat for the reconnect grace period; do not keep moving while away.
    p.connected = false;
    this.inputs.delete(client.sessionId);
    this.lastInputs.set(client.sessionId, { ...IDLE_INPUT, seq: p.lastSeq });
    try {
      await this.allowReconnection(client, this.graceSeconds);
      p.connected = true;
      client.send("welcome", { code: this.state.code, mode: this.state.mode, capacity: this.state.capacity, seat: p.seat, reconnected: true });
    } catch {
      this.state.players.delete(client.sessionId);
      this.inputs.delete(client.sessionId);
      this.lastInputs.delete(client.sessionId);
    }
  }

  private tick(dtSeconds: number) {
    // Server elapsed time governs distance: exactly one simulation interval
    // per tick, however many inputs were batched into it.
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : TICK_DT;
    for (const [sessionId, p] of this.state.players.entries()) {
      if (!p.connected) continue;
      const queued = this.inputs.get(sessionId) ?? [];
      this.inputs.set(sessionId, []);
      const body: BodyState = { x: p.x, y: p.y, z: p.z, vy: p.vy, yaw: p.yaw, grounded: p.grounded };
      const last = this.lastInputs.get(sessionId) ?? { ...IDLE_INPUT, seq: p.lastSeq };
      const result = simulateQueuedTick(body, queued, last, dt);
      this.lastInputs.set(sessionId, result.lastInput);
      p.lastSeq = Math.max(p.lastSeq, result.lastSeq);
      Object.assign(p, result.body);
    }
  }
}
function clampNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : 0;
}
