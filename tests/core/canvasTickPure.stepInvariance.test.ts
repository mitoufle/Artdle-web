import { describe, it, expect, vi } from "vitest";
import { canvasTickPure, MAX_STROKES_PER_CALL } from "@/core/canvasTickPure";
import { setSeed } from "@/core/rng";
import { big } from "@/core/bigNumber";
import { createWorker } from "@/store/officeSlice";
import type { DraftState } from "@/core/pureMutations";

function draft(roster: DraftState["roster"], overrides: Partial<DraftState> = {}): DraftState {
  return {
    canvasProgress: 0, canvasTier: 2,
    sellPriceLevel: 5, speedLevel: 3, critLevel: 30, comboLevel: 8,
    comboChain: 0, critChunks: {}, painterClocks: {}, lastSale: null,
    gold: big(0), lifetimeGold: big(0),
    equipped: {} as DraftState["equipped"],
    purchasedNodes: {} as DraftState["purchasedNodes"],
    roster,
    completedResearches: {} as DraftState["completedResearches"],
    completedAchievements: {} as DraftState["completedAchievements"],
    workshopLevel: 1,
    statsRun: {
      canvasesSold: 0, critsLanded: 0, goldEarned: big(0),
      currentCritStreak: 0, maxCritStreak: 0, maxComboChain: 0,
    } as DraftState["statsRun"],
    statsLifetime: { canvasesSold: 0, critsLanded: 0, maxComboChain: 0 } as DraftState["statsLifetime"],
    ...overrides,
  } as DraftState;
}

function workers(speeds: number[]): DraftState["roster"] {
  return speeds.map((speed, i) => {
    const w = createWorker();
    return {
      ...w,
      id: `w${i}`,
      stats: { ...w.stats, speed, critChance: 0.2, strokesPerCrit: 2, comboChance: 0.5 },
    };
  });
}

/** Run `total` seconds in `step`-sized ticks from a fixed seed; snapshot everything observable. */
function run(speeds: number[], total: number, step: number, overrides: Partial<DraftState> = {}) {
  setSeed(12345);
  const d = draft(workers(speeds), overrides);
  let t = 0;
  while (t < total) {
    const s = Math.min(step, total - t);
    canvasTickPure(d, s);
    t += s;
  }
  return {
    gold: d.gold.toString(),
    sales: d.statsRun.canvasesSold,
    crits: d.statsRun.critsLanded,
    maxCombo: d.statsRun.maxComboChain,
    maxCritStreak: d.statsRun.maxCritStreak,
    canvasProgress: d.canvasProgress,
    comboChain: d.comboChain,
    workerStrokes: d.roster.map((w) => w.strokesThisRun),
    clocks: Object.fromEntries(
      Object.entries(d.painterClocks).map(([k, v]) => [k, Math.round(v * 1e6)]),
    ),
  };
}

describe("canvasTickPure — multi-painter step-size invariance (catch-up == live)", () => {
  const configs: number[][] = [[2], [1, 2, 4], [1.3, 2.7, 3.1], [1.1, 1.7, 2.3, 3.9]];
  for (const speeds of configs) {
    it(`workers ${JSON.stringify(speeds)}: 0.1s, 1s, 10s and 60s steps over 600s agree exactly`, () => {
      const ref = run(speeds, 600, 0.1);
      expect(run(speeds, 600, 1)).toEqual(ref);
      expect(run(speeds, 600, 10)).toEqual(ref);
      expect(run(speeds, 600, 60)).toEqual(ref);
    });
  }
});

describe("canvasTickPure — no throughput loss at large steps", () => {
  it("very fast painters sell the same canvases at 16ms, 1s and 60s steps", () => {
    const fast = [500, 500, 500];
    const ref = run(fast, 120, 0.016);
    expect(ref.sales).toBeGreaterThan(2000); // well past the old 1000-sales-per-tick clip at 60s
    expect(run(fast, 120, 1)).toEqual(ref);
    expect(run(fast, 120, 60)).toEqual(ref);
  });
});

describe("canvasTickPure — pathological-state safety valve", () => {
  it("clips at MAX_STROKES_PER_CALL with consistent clocks instead of hanging", () => {
    // A worker at speed 1e9 has a ~5ns interval → floored to 1µs → 10M strokes in 10s.
    // Tier 12 (20480 chunks/canvas) keeps sales rare so the test stays fast.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const w = createWorker();
      const broken = { ...w, id: "broken", stats: { ...w.stats, speed: 1e9, critChance: 0 } };
      setSeed(1);
      const d = draft([broken], { canvasTier: 12, critLevel: 0, comboLevel: 0 });
      canvasTickPure(d, 10);
      const strokes = d.roster[0]!.strokesThisRun;
      expect(strokes).toBeLessThanOrEqual(MAX_STROKES_PER_CALL);
      expect(strokes).toBeGreaterThan(MAX_STROKES_PER_CALL - 10); // the player strokes a couple of times too
      // Clocks are consistent: nobody carries a backlog of banked strokes.
      expect(d.painterClocks.broken).toBeGreaterThanOrEqual(0);
      expect(d.painterClocks.broken).toBeLessThanOrEqual(1e-6);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  }, 30_000);
});
