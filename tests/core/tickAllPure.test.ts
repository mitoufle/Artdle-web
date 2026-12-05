import { describe, it, expect, afterEach, vi } from "vitest";
import { useGameStore } from "@/store";
import { isBig } from "@/core/bigNumber";
import { tickAllPure } from "@/core/tickAllPure";
import { cloneGameState } from "@/systems/catchupClone";
import { applyRichState } from "../_fixtures/richGameState";
import * as treeMod from "@/core/treeTickPure";
import * as canvasMod from "@/core/canvasTickPure";
import * as museMod from "@/core/museBurstPure";
import * as skillMod from "@/core/skillTreeTickPure";
import * as workshopMod from "@/core/workshopTickPure";
import * as schoolMod from "@/core/schoolTickPure";
import type { DraftState } from "@/core/pureMutations";

/** Recursively freeze plain objects/arrays. Big (Decimal) instances are skipped. */
function deepFreeze(value: unknown, seen = new WeakSet<object>()): void {
  if (value === null || typeof value !== "object" || isBig(value)) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const v of Object.values(value)) deepFreeze(v, seen);
  Object.freeze(value);
}

describe("tickAllPure", () => {
  afterEach(() => vi.restoreAllMocks());

  it("runs the subsystems in the pinned order: tree, canvas, museBurst, skillTree, workshop, school", () => {
    applyRichState();
    const spies = {
      tree: vi.spyOn(treeMod, "treeTickPure"),
      canvas: vi.spyOn(canvasMod, "canvasTickPure"),
      museBurst: vi.spyOn(museMod, "museBurstTickPure"),
      skillTree: vi.spyOn(skillMod, "skillTreeTickPure"),
      workshop: vi.spyOn(workshopMod, "workshopTickPure"),
      school: vi.spyOn(schoolMod, "schoolTickPure"),
    };
    tickAllPure(cloneGameState(useGameStore.getState()), 0.1);
    for (const spy of Object.values(spies)) expect(spy).toHaveBeenCalledTimes(1);
    const order = Object.entries(spies)
      .map(([name, spy]) => [name, spy.mock.invocationCallOrder[0] ?? Infinity] as const)
      .sort((a, b) => a[1] - b[1])
      .map(([name]) => name);
    expect(order).toEqual(["tree", "canvas", "museBurst", "skillTree", "workshop", "school"]);
  });

  it("is a no-op on an idle frame (delta <= 0) and reports no signals", () => {
    applyRichState();
    const draft = cloneGameState(useGameStore.getState());
    const before = { ...draft };
    const signals = tickAllPure(draft, 0);
    expect(signals).toEqual({ sold: false, crafted: false, researchCompleted: false });
    for (const k of Object.keys(before) as (keyof DraftState)[]) {
      expect(draft[k]).toBe(before[k]);
    }
  });

  it("reports sold / crafted / researchCompleted when each happened", () => {
    applyRichState();
    const draft = cloneGameState(useGameStore.getState());
    const signals = tickAllPure(draft, 15);
    expect(signals).toEqual({ sold: true, crafted: true, researchCompleted: true });
  });

  it("never mutates nested state in place (copy-on-write) — a shallow live draft is safe", () => {
    applyRichState();
    const snapshot = cloneGameState(useGameStore.getState());
    const craftedBefore = snapshot.statsRun.workshopItemsCrafted;
    // Freeze everything nested; keep the top level mutable, exactly like the
    // live `{ ...state }` draft. Any in-place write now throws (ESM = strict mode).
    for (const v of Object.values(snapshot)) deepFreeze(v);
    const draft = { ...snapshot } as DraftState;
    expect(() => {
      for (let i = 0; i < 30; i++) tickAllPure(draft, 0.5);
    }).not.toThrow();
    // Non-vacuous: every subsystem actually wrote during those 15s.
    expect(draft.statsRun.canvasesSold).toBeGreaterThan(99);
    expect(draft.statsRun.workshopItemsCrafted).toBeGreaterThan(craftedBefore);
    expect(draft.activeResearch).toBeNull();
    expect(draft.inspiration.gt(0)).toBe(true);
  });
});
