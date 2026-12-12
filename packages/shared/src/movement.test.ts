import { describe, expect, it } from "vitest";
import { stepBody, ISLAND_RADIUS, type BodyState } from "./index.js";
const base: BodyState = { x: 0, y: 0, z: 17, vy: 0, yaw: 0, grounded: true };
const input = (p: Partial<Parameters<typeof stepBody>[1]>) => ({ seq: 1, moveX: 0, moveZ: 0, run: false, jump: false, yaw: 0, ...p });
describe("stepBody", () => {
  it("walks and runs at configured speeds", () => {
    expect(stepBody(base, input({ moveZ: -1 })).z).toBeCloseTo(17 - 4.2 / 20);
    expect(stepBody(base, input({ moveZ: -1, run: true })).z).toBeCloseTo(17 - 7 / 20);
  });
  it("normalizes diagonal input so it is not faster", () => {
    const b = stepBody(base, input({ moveX: 1, moveZ: -1 }));
    expect(Math.hypot(b.x - base.x, b.z - base.z)).toBeCloseTo(4.2 / 20);
  });
  it("jumps and lands back on the ground", () => {
    let b = stepBody(base, input({ jump: true }));
    expect(b.y).toBeGreaterThan(0);
    for (let i = 0; i < 60 && !b.grounded; i++) b = stepBody(b, input({}));
    expect(b.grounded).toBe(true); expect(b.y).toBe(0);
  });
  it("clamps to island bounds and pushes out of colliders", () => {
    let b = { ...base, z: ISLAND_RADIUS };
    b = stepBody(b, input({ moveZ: 1 }));
    expect(Math.hypot(b.x, b.z)).toBeLessThanOrEqual(ISLAND_RADIUS + 1e-9);
    const c = stepBody({ ...base, x: 0, z: 0.5 }, input({ moveZ: -1 }));
    expect(Math.hypot(c.x - 0, c.z - -2)).toBeGreaterThanOrEqual(1.1 + 0.42 - 1e-9);
  });
});

import { simulateQueuedTick, IDLE_INPUT, TICK_DT } from "./index.js";
describe("simulateQueuedTick (server elapsed time governs distance)", () => {
  const walk = (seq: number) => ({ seq, moveX: 0, moveZ: -1, run: false, jump: false, yaw: 0 });
  it("regular vs batched delivery over the same server time move the same distance", () => {
    // Regular: one input per tick for 20 ticks (1 second of server time).
    let regular = { ...base }; let last = IDLE_INPUT;
    for (let tick = 1; tick <= 20; tick++) {
      const r = simulateQueuedTick(regular, [walk(tick)], last, TICK_DT);
      regular = r.body; last = r.lastInput;
    }
    // Batched: all 20 inputs arrive before tick 1; remaining ticks have none.
    let batched = { ...base }; last = IDLE_INPUT;
    const all = Array.from({ length: 20 }, (_, i) => walk(i + 1));
    for (let tick = 1; tick <= 20; tick++) {
      const r = simulateQueuedTick(batched, tick === 1 ? all : [], last, TICK_DT);
      batched = r.body; last = r.lastInput;
    }
    expect(batched.z).toBeCloseTo(regular.z, 10);
    expect(regular.z).toBeCloseTo(base.z - 4.2, 6); // 1s at walk speed
  });
  it("a batch inside one tick advances only one interval, and preserves a jump press", () => {
    const batch = [walk(1), { ...walk(2), jump: true }, walk(3), walk(4), walk(5)];
    const r = simulateQueuedTick({ ...base }, batch, IDLE_INPUT, TICK_DT);
    expect(base.z - r.body.z).toBeCloseTo(4.2 * TICK_DT, 10);
    expect(r.body.y).toBeGreaterThan(0); // jump press survived batching
    expect(r.lastSeq).toBe(5);
    expect(r.lastInput.jump).toBe(false); // consumed, no re-jump next tick
  });
  it("elapsed dt scales distance and is capped against lag spikes", () => {
    const half = simulateQueuedTick({ ...base }, [walk(1)], IDLE_INPUT, TICK_DT / 2);
    expect(base.z - half.body.z).toBeCloseTo(4.2 * TICK_DT / 2, 10);
    const spike = simulateQueuedTick({ ...base }, [walk(1)], IDLE_INPUT, 5);
    expect(base.z - spike.body.z).toBeCloseTo(4.2 * 0.1, 10); // capped at 100ms
  });
});
