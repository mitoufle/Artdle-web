import { describe, it, expect, beforeEach } from "vitest";
import { useGameStore } from "@/store";
import { big } from "@/core/bigNumber";
import { inspiPerSec } from "@/core/balance";
import { getInspiMultiplierBase } from "@/core/multipliers";
import { getProducingParts } from "@/store/treeSlice";
import { museBurstTickPure } from "@/core/museBurstPure";
import { MUSE_BURST_DURATION_S, MUSE_BURST_INSPI_MULT } from "@/core/skillTreeTickPure";
import { setSeed } from "@/core/rng";
import { tickAllPure } from "@/core/tickAllPure";
import { cloneGameState } from "@/systems/catchupClone";
import { createWorker } from "@/store/officeSlice";
import type { DraftState } from "@/core/pureMutations";

/** A draft whose tree produces 0.5 inspi/s (u1 @ 5), Muse Burst owned. */
function museDraft(timer: number): DraftState {
  const s = useGameStore.getState();
  s.resetRunCurrencies();
  s.resetTree();
  useGameStore.setState({
    partLevels: { ...useGameStore.getState().partLevels, u1: 5 },
    currentStage: 0,
    purchasedNodes: { muse_burst: 1 },
    museBurstTimer: timer,
    inspiration: big(0),
  });
  return cloneGameState(useGameStore.getState());
}

/** Inspiration credited per covered second (the boost on top of the base rate). */
function extraPerSecond(d: DraftState): number {
  return inspiPerSec(getProducingParts(d), getInspiMultiplierBase(d) * (MUSE_BURST_INSPI_MULT - 1)).toNumber();
}

describe("museBurstTickPure", () => {
  beforeEach(() => useGameStore.setState({ museBurstTimer: 0 }));

  it("counts down and credits the boost while the buff runs (no new arm)", () => {
    const d = museDraft(42);
    museBurstTickPure(d, 1, []);
    expect(d.museBurstTimer).toBe(41);
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 1, 9);
  });

  it("floors the timer at 0 and credits only the seconds actually covered", () => {
    const d = museDraft(0.5);
    museBurstTickPure(d, 1, []);
    expect(d.museBurstTimer).toBe(0);
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 0.5, 9);
  });

  it("an arm mid-window covers [arm, end] and leaves the true remainder", () => {
    const d = museDraft(0);
    museBurstTickPure(d, 60, [30]);
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 30, 9);
    expect(d.museBurstTimer).toBeCloseTo(MUSE_BURST_DURATION_S - 30, 9); // 12s left
  });

  it("overlapping windows count once (union), re-arm extends from the last arm", () => {
    const d = museDraft(10);
    museBurstTickPure(d, 60, [5, 40]); // [0,10] ∪ [5,47] ∪ [40,82]→[40,60] = [0,60]
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 60, 9);
    expect(d.museBurstTimer).toBeCloseTo(40 + MUSE_BURST_DURATION_S - 60, 9); // 22s
  });

  it("disjoint windows add up", () => {
    const d = museDraft(0);
    museBurstTickPure(d, 200, [0, 100]); // [0,42] + [100,142]
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 84, 9);
    expect(d.museBurstTimer).toBe(0);
  });

  it("an instantaneous arm (click-to-paint: elapsed 0) sets the full duration and credits nothing", () => {
    const d = museDraft(3);
    museBurstTickPure(d, 0, [0]);
    expect(d.museBurstTimer).toBe(MUSE_BURST_DURATION_S);
    expect(d.inspiration.toNumber()).toBe(0);
  });

  it("does not touch an inactive buff (no write, legacy undefined preserved)", () => {
    const d = museDraft(0);
    (d as unknown as Record<string, unknown>).museBurstTimer = undefined;
    museBurstTickPure(d, 5, []);
    expect((d as { museBurstTimer?: number }).museBurstTimer).toBeUndefined();
    expect(d.inspiration.toNumber()).toBe(0);
  });
});

describe("Muse Burst through tickAllPure — step-size invariant", () => {
  function run(step: number) {
    museDraft(0); // tree u1@5 (0.5/s; ×7 = 3.5/s < 5/s tier-2 unlock → no growth)
    const roster = [3, 4, 5].map((speed, i) => {
      const w = createWorker();
      return { ...w, id: `m${i}`, stats: { ...w.stats, speed, critChance: 0, comboChance: 0 } };
    });
    useGameStore.setState({ roster, painterClocks: {}, canvasTier: 1, canvasProgress: 0 });
    useGameStore.getState().patchRunStats({ canvasesSold: 0 });
    setSeed(777);
    const d = cloneGameState(useGameStore.getState());
    let t = 0;
    while (t < 1200) {
      const s = Math.min(step, 1200 - t);
      tickAllPure(d, s);
      t += s;
    }
    return d;
  }

  it("0.1s, 1s, 10s and 60s steps give the same sales, inspiration and timer", () => {
    const ref = run(0.1);
    expect(ref.statsRun.canvasesSold).toBeGreaterThanOrEqual(200); // ≥2 Muse arms happened
    // Base-only accrual is 0.5/s × 1200 s = 600, so anything above proves the Muse credit landed.
    expect(ref.inspiration.toNumber()).toBeGreaterThan(600);
    for (const step of [1, 10, 60]) {
      const d = run(step);
      expect(d.statsRun.canvasesSold).toBe(ref.statsRun.canvasesSold);
      expect(d.inspiration.toNumber() / ref.inspiration.toNumber()).toBeCloseTo(1, 9);
      expect(d.museBurstTimer).toBeCloseTo(ref.museBurstTimer, 9);
    }
  });
});
