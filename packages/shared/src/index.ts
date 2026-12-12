export const TICK_RATE = 20;
export const TICK_DT = 1 / TICK_RATE;
export const RECONNECT_GRACE_SECONDS = 60;
export const ISLAND_RADIUS = 27;
export const WALK_SPEED = 4.2;
export const RUN_SPEED = 7;
export const JUMP_VELOCITY = 6.2;
export const GRAVITY = -16;
export const PLAYER_RADIUS = 0.42;
export const SPAWNS = [
  { x: -2.2, z: 17 }, { x: 2.2, z: 17 }, { x: -4.4, z: 15 }, { x: 4.4, z: 15 },
] as const;
export const AVATAR_COLORS = ["#ff6b9d", "#4f8cff", "#ffb84d", "#39c98e"] as const;
/** Circle colliders shared by authoritative server simulation and client prediction. */
export const COLLIDERS: ReadonlyArray<{ x: number; z: number; r: number; label: string }> = [
  { x: 0, z: -2, r: 1.1, label: "heart-tree" },
  { x: -11, z: -7, r: 3.4, label: "cafe" },
  { x: 11, z: -8, r: 3.0, label: "fashion-studio" },
  { x: -14, z: 5, r: 0.8, label: "cherry-1" }, { x: -10, z: 9, r: 0.8, label: "cherry-2" },
  { x: 13, z: 6, r: 0.8, label: "cherry-3" }, { x: 16, z: -1, r: 0.8, label: "tree-4" },
  { x: -17, z: -2, r: 0.8, label: "tree-5" }, { x: 7, z: -15, r: 0.8, label: "tree-6" },
  { x: -7, z: -15, r: 0.8, label: "tree-7" },
];
export type RoomMode = "couple" | "friends";
export interface MoveInput { seq: number; moveX: number; moveZ: number; run: boolean; jump: boolean; yaw: number; }
export interface BodyState { x: number; y: number; z: number; vy: number; yaw: number; grounded: boolean; }
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Pure deterministic movement step used identically by server and client prediction. */
export function stepBody(body: BodyState, input: MoveInput, dt = TICK_DT): BodyState {
  const len = Math.hypot(input.moveX, input.moveZ);
  const nx = len > 1 ? input.moveX / len : input.moveX;
  const nz = len > 1 ? input.moveZ / len : input.moveZ;
  const speed = input.run ? RUN_SPEED : WALK_SPEED;
  // moveX/moveZ are already world-space (client rotates by camera before sending)
  let x = body.x + nx * speed * dt;
  let z = body.z + nz * speed * dt;
  let vy = body.vy;
  let y = body.y;
  let grounded = body.grounded;
  if (input.jump && grounded) { vy = JUMP_VELOCITY; grounded = false; }
  if (!grounded || y > 0) {
    vy += GRAVITY * dt; y += vy * dt;
    if (y <= 0) { y = 0; vy = 0; grounded = true; }
  }
  // circle colliders: push out horizontally
  for (const c of COLLIDERS) {
    const dx = x - c.x, dz = z - c.z, min = c.r + PLAYER_RADIUS;
    const d2 = dx * dx + dz * dz;
    if (d2 < min * min && d2 > 1e-9) { const d = Math.sqrt(d2); x = c.x + (dx / d) * min; z = c.z + (dz / d) * min; }
  }
  // island bounds (fall recovery is a hard clamp; y never goes below ground)
  const dist = Math.hypot(x, z);
  if (dist > ISLAND_RADIUS) { x = (x / dist) * ISLAND_RADIUS; z = (z / dist) * ISLAND_RADIUS; }
  const yaw = len > 0.05 ? Math.atan2(nx, nz) : body.yaw;
  return { x, y, z, vy, yaw, grounded };
}
export function sanitizeName(raw: unknown): string {
  const s = String(raw ?? "").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, 20);
  return s || "Guest";
}
export function sanitizeChat(raw: unknown): string {
  return String(raw ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 240);
}
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function isValidCode(code: string): boolean { return /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code); }

export interface QueuedStepResult { body: BodyState; lastInput: MoveInput; lastSeq: number; }
/**
 * One authoritative tick. Server elapsed time (dt) — not the number of queued
 * inputs — determines distance moved. Batched/delayed inputs collapse to the
 * latest input state for this single interval; a jump press anywhere in the
 * batch is preserved. When no new input arrives, the last known input state
 * (keys held) continues for this interval.
 */
export function simulateQueuedTick(
  body: BodyState,
  queued: MoveInput[],
  lastInput: MoveInput,
  dt: number,
): QueuedStepResult {
  const cappedDt = clamp(dt, 0, 0.1);
  let effective = lastInput;
  if (queued.length > 0) {
    const latest = queued[queued.length - 1];
    effective = { ...latest, jump: queued.some((i) => i.jump) };
  }
  const next = stepBody(body, effective, cappedDt);
  // Jump is an edge press: consume it so a held state does not re-jump.
  return { body: next, lastInput: { ...effective, jump: false }, lastSeq: effective.seq };
}
export const IDLE_INPUT: MoveInput = { seq: 0, moveX: 0, moveZ: 0, run: false, jump: false, yaw: 0 };
