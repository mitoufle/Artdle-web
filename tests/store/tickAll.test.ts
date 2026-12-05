import { describe, it, expect, beforeEach, vi } from "vitest";
import { useGameStore } from "@/store";
import { big } from "@/core/bigNumber";
import { BASE_CHUNK_INTERVAL, chunksPerCanvas } from "@/core/balance";
import { setSeed } from "@/core/rng";
import { cloneGameState } from "@/systems/catchupClone";
import { tickAllPure } from "@/core/tickAllPure";
import { applyRichState, FIXTURE_WORKER_IDS } from "../_fixtures/richGameState";

// T1 chunk-domain: chunksPerCanvas(1) = 10, chunkInterval = 5s → 50s per canvas sale.
const T1_CANVAS_TIME = BASE_CHUNK_INTERVAL * chunksPerCanvas(1);

describe("tickAll orchestrator", () => {
  beforeEach(() => {
    useGameStore.getState().resetRunCurrencies();
    useGameStore.getState().resetTree();
    useGameStore.getState().resetCanvas();
  });

  it("tickAll(1) credits inspiration AND advances canvas in one call", () => {
    // Set up: u1 (Cotyledon)@5 produces 0.5 inspi/sec; canvas starts at chunk 9 of 10.
    // Chunk-domain T1: chunkInterval = 5s. canvasProgress=9 means 9 chunks done.
    // A 1s tick adds 0.2 chunks → progress 9.2. No sale yet (need to reach 10).
    useGameStore.getState().add("gold", big(10000));
    for (let i = 0; i < 5; i++) {
      useGameStore.getState().buyPartLevel("u1");
    }
    useGameStore.setState({ canvasProgress: 9 });
    const inspBefore = useGameStore.getState().inspiration.toNumber();
    const goldBefore = useGameStore.getState().gold.toNumber();

    useGameStore.getState().tickAll(1);

    // Tree credit: 5 * 0.1 * 1 = 0.5
    expect(useGameStore.getState().inspiration.toNumber() - inspBefore).toBeCloseTo(0.5, 6);
    // Canvas: 1s = 0.2 chunks. No sale yet — partial chunk progress only,
    // and no chunk boundary crossed → no per-chunk gold credit either.
    expect(useGameStore.getState().gold.toNumber() - goldBefore).toBe(0);
    // Progress stays at integer 9 (no chunk completes); the 0.2-chunk partial
    // advance (1s) is carried in the player's stroke clock under the discrete-
    // event multi-painter model.
    expect(useGameStore.getState().canvasProgress).toBe(9);
    expect(useGameStore.getState().painterClocks.player).toBeCloseTo(1, 5);
  });

  it("tickAll(full canvas time) fires a sale and credits canvas gold", () => {
    // From canvasProgress=0, ticking exactly past one full canvas worth of time
    // (50s + ε at T1) fires one sale → 10g credited.
    useGameStore.setState({ canvasProgress: 0 });
    const goldBefore = useGameStore.getState().gold.toNumber();
    useGameStore.getState().tickAll(T1_CANVAS_TIME + 0.01);
    expect(useGameStore.getState().gold.toNumber() - goldBefore).toBeGreaterThanOrEqual(10);
  });

  it("tickAll(0) is a valid idle frame: no inspiration change, no gold change", () => {
    const inspBefore = useGameStore.getState().inspiration.toNumber();
    const goldBefore = useGameStore.getState().gold.toNumber();
    const progBefore = useGameStore.getState().canvasProgress;

    useGameStore.getState().tickAll(0);

    expect(useGameStore.getState().inspiration.toNumber()).toBe(inspBefore);
    expect(useGameStore.getState().gold.toNumber()).toBe(goldBefore);
    expect(useGameStore.getState().canvasProgress).toBe(progBefore);
  });

  it("commits a whole frame in exactly ONE store update", () => {
    applyRichState();
    let notifications = 0;
    const unsub = useGameStore.subscribe(() => { notifications += 1; });
    useGameStore.getState().tickAll(0.1); // short frame: no sale/craft/research → no achievement pass
    unsub();
    expect(notifications).toBe(1);
  });

  it("evaluates achievements once, after the commit, only when something fired", () => {
    const realEvaluate = useGameStore.getState().evaluateAchievements;
    const evaluate = vi.fn();
    useGameStore.setState({ evaluateAchievements: evaluate });
    try {
      applyRichState();
      useGameStore.getState().tickAll(0.1);
      expect(evaluate).not.toHaveBeenCalled();
      useGameStore.getState().tickAll(1); // within 1s of a 9.5/10 auto-craft timer → crafted
      expect(evaluate).toHaveBeenCalledTimes(1);
    } finally {
      useGameStore.setState({ evaluateAchievements: realEvaluate });
    }
  });

  it("live tickAll reproduces tickAllPure exactly (live/offline parity)", () => {
    const realEvaluate = useGameStore.getState().evaluateAchievements;
    useGameStore.setState({ evaluateAchievements: vi.fn() }); // keep achievement side-effects out of the comparison
    try {
      applyRichState();
      setSeed(4242);
      const pure = cloneGameState(useGameStore.getState());
      tickAllPure(pure, 12);

      applyRichState();
      setSeed(4242);
      useGameStore.getState().tickAll(12);
      const live = useGameStore.getState();

      expect(live.gold.toString()).toBe(pure.gold.toString());
      expect(live.inspiration.toString()).toBe(pure.inspiration.toString());
      expect(live.lifetimeGold.toString()).toBe(pure.lifetimeGold.toString());
      expect(live.canvasProgress).toBe(pure.canvasProgress);
      expect(live.comboChain).toBe(pure.comboChain);
      expect(live.painterClocks).toEqual(pure.painterClocks);
      expect(live.statsRun.canvasesSold).toBe(pure.statsRun.canvasesSold);
      expect(live.statsRun.workshopItemsCrafted).toBe(pure.statsRun.workshopItemsCrafted);
      expect(live.autoCraftTimer).toBe(pure.autoCraftTimer);
      expect(live.pokeTreeTimer).toBe(pure.pokeTreeTimer);
      expect(live.museBurstTimer).toBe(pure.museBurstTimer);
      expect(live.activeResearch).toEqual(pure.activeResearch);
      expect(live.completedResearches).toEqual(pure.completedResearches);
      expect(live.inventory.map((i) => [i.slot, i.tier])).toEqual(pure.inventory.map((i) => [i.slot, i.tier]));
      expect(live.roster.map((w) => w.strokesThisRun)).toEqual(pure.roster.map((w) => w.strokesThisRun));
      expect(Object.keys(live.painterClocks).sort()).toEqual(["player", ...FIXTURE_WORKER_IDS].sort());
    } finally {
      useGameStore.setState({ evaluateAchievements: realEvaluate });
    }
  });
});
