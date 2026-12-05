import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as rngModule from "@/core/rng";
import { useGameStore } from "@/store";
import { createBaseStats } from "@/core/workerModel";
import { big } from "@/core/bigNumber";
import type { Item } from "@/store/workshopSlice";
import type { Worker } from "@/store/officeSlice";
import {
  expectedComboFactor,
  expectedGoldPerSecond,
  getUpgradeVerdict,
  type GoldRateInputs,
} from "@/core/upgradeEstimate";

let rngSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  rngSpy = vi.spyOn(rngModule, "rng");
});
afterEach(() => {
  expect(rngSpy).not.toHaveBeenCalled();
  rngSpy.mockRestore();
});

const base = (overrides: Partial<GoldRateInputs> = {}): GoldRateInputs => {
  const s = useGameStore.getInitialState();
  return {
    equipped: s.equipped,
    purchasedNodes: s.purchasedNodes,
    sellPriceLevel: s.sellPriceLevel,
    speedLevel: s.speedLevel,
    critLevel: s.critLevel,
    comboLevel: s.comboLevel,
    canvasTier: s.canvasTier,
    completedResearches: s.completedResearches,
    completedAchievements: s.completedAchievements,
    roster: s.roster,
    ...overrides,
  };
};

const item = (id: string, slot: Item["slot"], affixes: Item["affixes"]): Item => ({
  id,
  slot,
  tier: "magic",
  affixes,
  fuseCount: 0,
});
const brush = (id: string, kind: Item["affixes"][number]["kind"], magnitude: number): Item =>
  item(id, "brush", [{ kind, magnitude }]);

const worker = (id: string): Worker => ({
  id,
  classId: "base",
  level: 1,
  xp: big(0),
  stats: createBaseStats(),
  mastery: 0,
  strokesThisRun: 0,
  name: id,
  avatar: 1,
});
const roster3 = [worker("a"), worker("b"), worker("c")];

const withBrush = (it: Item, extra: Partial<GoldRateInputs> = {}): GoldRateInputs =>
  base({ equipped: { brush: it }, ...extra });
const ratio = (a: GoldRateInputs, b: GoldRateInputs): number =>
  expectedGoldPerSecond(a).div(expectedGoldPerSecond(b)).toNumber();

describe("expectedComboFactor", () => {
  it("is 1 when the chain never advances", () => {
    expect(expectedComboFactor(() => 0)).toBe(1);
  });
  it("matches the geometric stationary mean for a constant 0.5", () => {
    expect(expectedComboFactor(() => 0.5)).toBeCloseTo(1.1, 6);
  });
  it("handles a chain that can only reach link 1", () => {
    expect(expectedComboFactor((k) => (k === 0 ? 0.5 : 0))).toBeCloseTo(1 + 0.1 / 3, 9);
  });
  it("terminates for a certain advance", () => {
    const v = expectedComboFactor(() => 1);
    expect(Number.isFinite(v)).toBe(true);
    expect(v).toBeGreaterThan(1);
  });
  it("clamps inputs to [0, 1]", () => {
    expect(expectedComboFactor(() => 2)).toBe(expectedComboFactor(() => 1));
    expect(expectedComboFactor(() => -1)).toBe(expectedComboFactor(() => 0));
  });
});

describe("expectedGoldPerSecond", () => {
  const baseline = base();
  it("matches the hand-computed initial rate", () => {
    expect(expectedGoldPerSecond(baseline).toNumber()).toBeCloseTo(0.202, 9);
  });
  it("scales with +sell_price%", () => {
    expect(ratio(withBrush(brush("s", "+sell_price%", 20)), baseline)).toBeCloseTo(1.2, 9);
  });
  it("scales with +speed% for a lone player", () => {
    expect(ratio(withBrush(brush("v", "+speed%", 20)), baseline)).toBeCloseTo(1.2, 9);
  });
  it("dilutes +speed% but not +sell_price% when workers paint too", () => {
    const b = base({ roster: roster3 });
    const sell = ratio(withBrush(brush("s", "+sell_price%", 20), { roster: roster3 }), b);
    const speed = ratio(withBrush(brush("v", "+speed%", 20), { roster: roster3 }), b);
    expect(sell).toBeCloseTo(1.2, 9);
    expect(speed).toBeCloseTo(1.05, 9);
    expect(sell).toBeGreaterThan(speed);
  });
  it("floors +crit_chunks to whole chunks", () => {
    const b = expectedGoldPerSecond(baseline);
    expect(expectedGoldPerSecond(withBrush(brush("c1", "+crit_chunks", 48))).eq(b)).toBe(true);
    expect(expectedGoldPerSecond(withBrush(brush("c2", "+crit_chunks", 100))).gt(b)).toBe(true);
  });
});

describe("per-painter combo chance cap", () => {
  const comboWorker = (comboChance: number): Worker => ({
    ...worker("w"),
    stats: { ...createBaseStats(), comboChance },
  });

  it("treats a painter with comboChance >= 1 as advancing with probability 1", () => {
    const a = expectedGoldPerSecond(base({ roster: [comboWorker(20)] }));
    const b = expectedGoldPerSecond(base({ roster: [comboWorker(100)] }));
    expect(b.div(a).toNumber()).toBeCloseTo(1, 12);
  });

  it("verdict: a speed brush is a gain when an over-1 combo painter is clamped", () => {
    const roster = [1, 2, 3].map((i) => ({
      ...worker(`w${i}`),
      stats: { ...createBaseStats(), speed: 3, comboChance: 1.5 },
    }));
    const equipped = brush("e", "+sell_price%", 1);
    const cand = item("c", "brush", [
      { kind: "+speed%", magnitude: 60 },
      { kind: "+sell_price%", magnitude: 1 },
    ]);
    const s = base({
      roster,
      purchasedNodes: { afterburner: 4 },
      comboLevel: 15,
      speedLevel: 27,
      equipped: { brush: equipped },
    });
    expect(getUpgradeVerdict(cand, s).kind).toBe("gain");
  });
});

describe("getUpgradeVerdict", () => {
  it("is none for a locked slot", () => {
    expect(
      getUpgradeVerdict(item("h", "hat", [{ kind: "+sell_price%", magnitude: 10 }]), base()),
    ).toEqual({ kind: "none" });
  });
  it("is emptySlot when nothing is equipped in the slot", () => {
    expect(getUpgradeVerdict(brush("n", "+sell_price%", 10), base())).toEqual({
      kind: "emptySlot",
    });
  });
  it("reports the percentage gain over the equipped item", () => {
    const s = withBrush(brush("e", "+sell_price%", 20));
    const v = getUpgradeVerdict(brush("n", "+sell_price%", 30), s);
    expect(v.kind).toBe("gain");
    if (v.kind === "gain") expect(v.gainPct).toBeCloseTo((1.3 / 1.2 - 1) * 100, 9);
  });
  it("is none for identical affixes under a different id", () => {
    const s = withBrush(brush("e", "+sell_price%", 20));
    expect(getUpgradeVerdict(brush("n", "+sell_price%", 20), s)).toEqual({ kind: "none" });
  });
  it("is none for a worse candidate", () => {
    const s = withBrush(brush("e", "+sell_price%", 20));
    expect(getUpgradeVerdict(brush("n", "+sell_price%", 10), s)).toEqual({ kind: "none" });
  });
  it("applies the Socks boots multiplier when judging boots", () => {
    const equipped = item("be", "boots", [{ kind: "+sell_price%", magnitude: 1 }]);
    const cand = item("bn", "boots", [
      { kind: "+crit_chunks", magnitude: 70 },
      { kind: "+sell_price%", magnitude: 1 },
    ]);
    const noSocks = base({ purchasedNodes: { painters_boots: 1 }, equipped: { boots: equipped } });
    const socks = base({
      purchasedNodes: { painters_boots: 1, socks: 1 },
      equipped: { boots: equipped },
    });
    expect(getUpgradeVerdict(cand, noSocks)).toEqual({ kind: "none" });
    expect(getUpgradeVerdict(cand, socks).kind).toBe("gain");
  });
});
