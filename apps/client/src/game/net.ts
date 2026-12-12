import { Client, Room } from "colyseus.js";
import { stepBody, type BodyState, type MoveInput, type RoomMode } from "@pairbound/shared";
import { useStore, type PlayerMeta } from "./store";

// Production builds must be configured with the public wss:// game server
// (set VITE_GAME_SERVER_URL in the Lovable project's .env, then republish).
// The localhost default exists only for local development.
const CONFIGURED_SERVER_URL = import.meta.env.VITE_GAME_SERVER_URL?.trim();
export const SERVER_CONFIG_ERROR =
  !CONFIGURED_SERVER_URL && import.meta.env.PROD
    ? "This build has no game server configured. Set VITE_GAME_SERVER_URL to the public wss:// address of the game server in the project's .env file, then republish."
    : CONFIGURED_SERVER_URL && import.meta.env.PROD && location.protocol === "https:" && !CONFIGURED_SERVER_URL.startsWith("wss://")
      ? "VITE_GAME_SERVER_URL must start with wss:// on the published (HTTPS) site. Fix it in the project's .env file, then republish."
      : "";
const SERVER_URL = CONFIGURED_SERVER_URL || "ws://localhost:2567";
const HTTP_URL = SERVER_URL.replace(/^ws/, "http");

export interface RenderPlayer {
  x: number; y: number; z: number; yaw: number; // rendered (interpolated/predicted)
  tx: number; ty: number; tz: number; tyaw: number; // authoritative target
  emote: string; emoteAt: number; holding: boolean; connected: boolean; color: string; name: string;
}
export const renderPlayers = new Map<string, RenderPlayer>();
export const localBody: BodyState = { x: 0, y: 0, z: 17, vy: 0, yaw: Math.PI, grounded: true };
export const inputState = {
  keys: new Set<string>(), touchX: 0, touchZ: 0, touchRun: false, jumpQueued: false,
  cameraYaw: 0, cameraPitch: 0.42, chatFocused: false,
};

let room: Room | null = null;
let seq = 0;
let pending: MoveInput[] = [];
let inputTimer: number | undefined;
let lastMetaSignature = "";
let lastCoupleSignature = "";
let intentionalLeave = false;
let retryTimer: number | undefined;
let retrying = false;
let needsSeqSync = false;
const SESSION_KEY = "pairbound-session";

interface SavedSession { token: string; code: string; }
function saveSession(token: string, code: string) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token, code } satisfies SavedSession));
}
function loadSession(): SavedSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (raw) { const v = JSON.parse(raw); if (v?.token) return { token: v.token, code: v.code ?? "" }; }
  } catch { /* corrupted storage */ }
  const legacy = sessionStorage.getItem("pairbound-reconnect");
  return legacy ? { token: legacy, code: "" } : null;
}
function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem("pairbound-reconnect");
}
function cancelRetry() {
  retrying = false;
  window.clearTimeout(retryTimer);
}

function guestId(): string {
  let id = localStorage.getItem("pairbound-guest-id");
  if (!id) { id = crypto.randomUUID(); localStorage.setItem("pairbound-guest-id", id); }
  return id;
}

function bindRoom(r: Room) {
  room = r;
  intentionalLeave = false;
  needsSeqSync = true; // resume from the server's acknowledged sequence
  pending = []; // discard stale pending inputs from any previous connection
  const prior = loadSession();
  saveSession(r.reconnectionToken, prior?.code ?? "");
  // Test/diagnostic hook: lets automated browser tests simulate a dropped
  // connection and read the local position. No gameplay effect.
  const w = window as unknown as { __pairbound?: Record<string, unknown> };
  w.__pairbound = {
    ...(w.__pairbound ?? {}),
    simulateDrop: () => room?.connection.close(),
    position: () => ({ x: localBody.x, y: localBody.y, z: localBody.z }),
    code: () => useStore.getState().code,
    couple: () => { const st = useStore.getState(); return { paired: st.paired, sync: st.sync, pairFrom: st.pairFrom, followFrom: st.followFrom, followLeader: st.followLeader, followFollower: st.followFollower, blocked: st.blocked, myId: st.myId }; },
    debug: () => ({ players: useStore.getState().players.length, retrying, phase: useStore.getState().phase, notice: useStore.getState().notice, saved: loadSession() ? { code: loadSession()!.code, hasToken: true } : null }),
  };
  r.onMessage("welcome", (w: { code: string; mode: RoomMode; capacity: number }) => {
    saveSession(r.reconnectionToken, w.code);
    useStore.getState().set({ code: w.code, mode: w.mode, capacity: w.capacity, phase: "playing", error: "", notice: "" });
    history.replaceState(null, "", `?room=${w.code}`);
  });
  r.onMessage("chat", (m) => useStore.getState().pushChat(m));
  r.onMessage("notice", (m: { text: string }) => useStore.getState().set({ notice: m.text }));
  r.onMessage("couple", (m: { text: string }) => useStore.getState().set({ notice: m.text }));
  r.onMessage("voice:ended", () => notifyGameLeave()); // pairing ended: close voice locally too
  r.onStateChange((state: any) => {
    const metas: PlayerMeta[] = [];
    state.players.forEach((p: any, id: string) => {
      const isLocal = id === r.sessionId;
      metas.push({ id, name: p.name, color: p.color, seat: p.seat, connected: p.connected, isLocal });
      let rp = renderPlayers.get(id);
      if (!rp) {
        rp = { x: p.x, y: p.y, z: p.z, yaw: p.yaw, tx: p.x, ty: p.y, tz: p.z, tyaw: p.yaw, emote: "", emoteAt: 0, holding: false, connected: p.connected, color: p.color, name: p.name };
        renderPlayers.set(id, rp);
        if (isLocal) Object.assign(localBody, { x: p.x, y: p.y, z: p.z, vy: p.vy, yaw: p.yaw, grounded: p.grounded });
      }
      rp.tx = p.x; rp.ty = p.y; rp.tz = p.z; rp.tyaw = p.yaw;
      rp.emote = p.emote; rp.emoteAt = p.emoteAt; rp.holding = !!p.holding; rp.connected = p.connected; rp.color = p.color; rp.name = p.name;
      if (isLocal) {
        if (needsSeqSync) {
          // After join/refresh/reconnect, continue numbering from the server's
          // acknowledged input so new inputs are never dropped as stale.
          seq = Math.max(seq, p.lastSeq);
          pending = [];
          needsSeqSync = false;
          Object.assign(localBody, { x: p.x, y: p.y, z: p.z, vy: p.vy, yaw: p.yaw, grounded: p.grounded });
        }
        // Reconcile: reset to authoritative state, replay unacknowledged inputs.
        pending = pending.filter((i) => i.seq > p.lastSeq);
        let body: BodyState = { x: p.x, y: p.y, z: p.z, vy: p.vy, yaw: p.yaw, grounded: p.grounded };
        for (const i of pending) body = stepBody(body, i);
        Object.assign(localBody, body);
      }
    });
    for (const id of [...renderPlayers.keys()]) if (!state.players.has(id)) renderPlayers.delete(id);
    metas.sort((a, b) => a.seat - b.seat);
    const coupleSig = JSON.stringify([state.paired, Math.round((state.sync ?? 0) * 10), state.pairFrom, state.followFrom, state.followLeader, state.followFollower, state.blocked, r.sessionId]);
    if (coupleSig !== lastCoupleSignature) {
      lastCoupleSignature = coupleSig;
      useStore.getState().set({
        myId: r.sessionId, paired: !!state.paired, sync: state.sync ?? 0, blocked: !!state.blocked,
        pairFrom: state.pairFrom ?? "", followFrom: state.followFrom ?? "",
        followLeader: state.followLeader ?? "", followFollower: state.followFollower ?? "",
      });
    }
    const signature = JSON.stringify([metas, state.code, state.mode, state.capacity]);
    if (signature !== lastMetaSignature) {
      lastMetaSignature = signature;
      useStore.getState().set({ players: metas, code: state.code, mode: state.mode, capacity: state.capacity, phase: "playing", notice: "" });
      if (state.code) saveSession(r.reconnectionToken, state.code);
    }
  });
  r.onLeave(() => {
    notifyGameLeave(); // losing the game connection ends voice
    window.clearInterval(inputTimer); // stop sending inputs immediately
    if (intentionalLeave) return;
    if (room === r) room = null;
    useStore.getState().set({ notice: "Connection lost — your seat is held for 60 seconds. Rejoining…" });
    void reconnectWithRetry(55_000);
  });
  r.onError((_code, message) => useStore.getState().set({ error: message ?? "Connection error" }));
  startInputLoop();
}

function startInputLoop() {
  window.clearInterval(inputTimer);
  inputTimer = window.setInterval(() => {
    if (!room || retrying) return;
    const k = inputState.keys;
    const fwd = (k.has("w") ? 1 : 0) - (k.has("s") ? 1 : 0) + -inputState.touchZ;
    const strafe = (k.has("d") ? 1 : 0) - (k.has("a") ? 1 : 0) + inputState.touchX;
    if (k.has("arrowleft")) inputState.cameraYaw += 0.045;
    if (k.has("arrowright")) inputState.cameraYaw -= 0.045;
    if (k.has("arrowup")) inputState.cameraPitch = Math.min(1.1, inputState.cameraPitch + 0.03);
    if (k.has("arrowdown")) inputState.cameraPitch = Math.max(0.12, inputState.cameraPitch - 0.03);
    const yaw = inputState.cameraYaw;
    // Camera-relative movement rotated into world space.
    const moveX = strafe * Math.cos(yaw) - fwd * Math.sin(yaw);
    const moveZ = -strafe * Math.sin(yaw) - fwd * Math.cos(yaw);
    const input: MoveInput = {
      seq: ++seq, moveX, moveZ,
      run: k.has("shift") || inputState.touchRun,
      jump: inputState.jumpQueued, yaw,
    };
    inputState.jumpQueued = false;
    pending.push(input);
    if (pending.length > 60) pending.splice(0, pending.length - 60);
    Object.assign(localBody, stepBody(localBody, input)); // local prediction
    room.send("input", input);
  }, 50); // 20 Hz, matches server tick
}

export async function createRoom(name: string, mode: RoomMode) {
  if (SERVER_CONFIG_ERROR) { useStore.getState().set({ phase: "landing", error: SERVER_CONFIG_ERROR }); return; }
  useStore.getState().set({ phase: "connecting", error: "" });
  try {
    const client = new Client(SERVER_URL);
    bindRoom(await client.create("island", { name, guestId: guestId(), mode }));
  } catch (e) { fail(e); }
}
export async function joinRoom(name: string, code: string) {
  if (SERVER_CONFIG_ERROR) { useStore.getState().set({ phase: "landing", error: SERVER_CONFIG_ERROR }); return; }
  useStore.getState().set({ phase: "connecting", error: "" });
  try {
    const res = await fetch(`${HTTP_URL}/api/rooms/${encodeURIComponent(code.trim().toUpperCase())}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? "Room not found. Check the code.");
    if (data.clients >= data.maxClients) throw new Error("This island is full. Ask your friend for a friend room (up to 4).");
    const client = new Client(SERVER_URL);
    bindRoom(await client.joinById(data.roomId, { name, guestId: guestId() }));
  } catch (e) { fail(e); }
}
/**
 * Single bounded retry loop. Only one loop runs at a time; explicit Leave
 * cancels it. On expiry the player returns to an actionable join screen.
 */
async function reconnectWithRetry(budgetMs: number): Promise<boolean> {
  if (retrying) return false;
  const saved = loadSession();
  if (!saved) return false;
  retrying = true;
  const deadline = Date.now() + budgetMs;
  while (retrying && Date.now() < deadline) {
    try {
      const r = await new Client(SERVER_URL).reconnect(saved.token);
      if (!retrying) { await r.leave(true).catch(() => undefined); return false; } // left while retrying
      retrying = false;
      bindRoom(r);
      useStore.getState().set({ phase: "playing", notice: "", error: "" });
      return true;
    } catch (e) {
      console.warn("[pairbound] reconnect attempt failed:", e instanceof Error ? e.message : e);
      if (!retrying) return false;
      await new Promise<void>((resolve) => { retryTimer = window.setTimeout(resolve, 1500); });
    }
  }
  retrying = false;
  if (!intentionalLeave) {
    clearSession();
    renderPlayers.clear(); pending = []; lastMetaSignature = "";
    useStore.getState().set({
      phase: "landing", players: [], notice: "",
      error: "Your seat reservation expired. Join again with the room code or invite link.",
    });
  }
  return false;
}

/**
 * On load/refresh: restore the stored session only when it matches the room
 * in the URL (or no room is specified). An invite to a different room must
 * open that island instead of silently restoring the old one.
 */
export async function tryReconnect(urlCode = ""): Promise<boolean> {
  const saved = loadSession();
  if (!saved) return false;
  if (urlCode && saved.code && saved.code !== urlCode.toUpperCase()) return false;
  useStore.getState().set({ phase: "connecting" });
  const ok = await reconnectWithRetry(10_000);
  if (!ok && useStore.getState().phase === "connecting") {
    useStore.getState().set({ phase: "landing" });
  }
  return ok;
}
function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : "Could not connect. Is the game server running?";
  useStore.getState().set({ phase: "landing", error: msg });
}
export function sendEmote(emote: string) { room?.send("emote", { emote }); }

// Voice module registers here so losing/leaving the game session ends voice.
let gameLeaveHandler: (() => void) | null = null;
export function onGameLeave(handler: (() => void) | null) { gameLeaveHandler = handler; }
function notifyGameLeave() { try { gameLeaveHandler?.(); } catch { /* voice cleanup is best-effort */ } }

export interface VoiceToken { url: string; token: string; identity: string; }
/** Ask the game server (over the authenticated Colyseus session) for voice access. */
export function requestVoiceToken(): Promise<VoiceToken> {
  return new Promise((resolve, reject) => {
    if (!room) return reject(new Error("Join the island first, then tap Join private voice."));
    const r = room;
    const timer = window.setTimeout(() => { cleanup(); reject(new Error("Voice request timed out. Try again.")); }, 10000);
    const onToken = (t: VoiceToken) => { cleanup(); resolve(t); };
    const onError = (e: { message: string }) => { cleanup(); reject(new Error(e.message)); };
    const cleanup = () => { window.clearTimeout(timer); r.onMessage("voice:token", () => undefined); r.onMessage("voice:error", () => undefined); };
    r.onMessage("voice:token", onToken);
    r.onMessage("voice:error", onError);
    r.send("voice:join", {});
  });
}
export function sendVoiceLeave() { room?.send("voice:leave", {}); }
export function sendChat(text: string) { room?.send("chat", { text }); }
export async function leaveRoom() {
  notifyGameLeave(); // leaving the island ends voice
  intentionalLeave = true;
  cancelRetry();
  clearSession();
  window.clearInterval(inputTimer);
  const r = room; room = null;
  await r?.leave(true).catch(() => undefined);
  renderPlayers.clear(); pending = []; lastMetaSignature = "";
  useStore.getState().set({ phase: "landing", players: [], chat: [], code: "", notice: "", error: "" });
  history.replaceState(null, "", location.pathname);
}

/** Milestone B couple actions. Server validates consent/state; payload-free. */
export function sendCouple(action: string) { room?.send(action, {}); }
