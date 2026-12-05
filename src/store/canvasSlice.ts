import type { StateCreator } from "zustand";
import {
  sellPriceUpgradeCost, speedUpgradeCost,
  critUpgradeCost, comboUpgradeCost,
  tierUpgradeCost,
} from "@/core/balance";
import type { GameStore } from "@/store";
import { type Big } from "@/core/bigNumber";
import { getCanvasTrackUnlocked } from "@/store/skillTreeSlice";
import { canvasTickPure } from "@/core/canvasTickPure";
import { museBurstTickPure } from "@/core/museBurstPure";

export interface CanvasState {
  /**
   * Chunk-domain progress in the current canvas.
   *   canvasProgress = whole chunks completed (integer-valued since the chunk
   *   rework; sub-stroke timing lives in `painterClocks`)
   * Invariant: 0 ≤ canvasProgress < chunksPerCanvas(canvasTier).
   * Reset to 0 when canvas completes and when tierUp() succeeds.
   */
  canvasProgress: number;
  /** New canvas-depth: sell-price track level (unlocked from start). */
  sellPriceLevel: number;
  /** New canvas-depth: completion-speed track level (unlocked from start). */
  speedLevel: number;
  // sizeLevel REMOVED — Size folded into Tier
  /** New canvas-depth: crit track level. Gated. */
  critLevel: number;
  /** New canvas-depth: combo track level. Gated. */
  comboLevel: number;
  /**
   * Canvas tier — within-run prestige level. Incremented by `tierUp()` when
   * `gold >= tierUpgradeCost(canvasTier)`. Drives `tierFactor(canvasTier)`
   * scaling on base gold and chunks-per-canvas progression. Default 1
   * (no scaling). Preserved across ascends but reset on full wipe.
   */
  canvasTier: number;
  /** New canvas-depth: current combo chain. Run-state. Resets on miss / ascend. */
  comboChain: number;
  /**
   * Set of chunk indices in the CURRENT canvas painted via a crit (trigger
   * chunk that rolled OR bonus chunks added by that crit). CanvasStage reads
   * this to apply the gold-flash modifier per cell. Cleared on each sale,
   * on tier-up, and on ascend.
   */
  critChunks: Record<number, true>;
  /**
   * Per-painter stroke clock: seconds accumulated toward each painter's next
   * stroke, keyed by painter id ("player" + worker ids). Carries each
   * painter's cadence across ticks. RUN-state, TRANSIENT (stripped from
   * `partialize` — rebuilt empty on load, costing at most <1 chunk of the
   * in-flight canvas). Reset on canvas/ascend reset via initialCanvasState.
   */
  painterClocks: Record<string, number>;
  /**
   * Most recent sale event for animation triggering. The `id` increments on
   * each sale; consumers (e.g. `<FloatingGoldText>`) use it as an
   * AnimatePresence/motion key so each sale starts a fresh animation.
   * `amount` carries the gold gained for display.
   *
   * TRANSIENT — stripped from `partialize`. Rehydrate must not replay an
   * animation (set to `null` on reload). Cleared by `clearLastSale()`,
   * typically called from `onAnimationComplete`.
   */
  lastSale: { id: number; amount: Big } | null;
  /**
   * Carry-over count of worker #1 strokes toward the next Collaborative Research
   * 10-stroke → −1s research milestone. TRANSIENT — excluded from persistence.
   */
  collaborativeStrokeAcc: number;
}

export const initialCanvasState: CanvasState = Object.freeze({
  canvasProgress: 0,
  sellPriceLevel: 0,
  speedLevel: 0,
  critLevel: 0,
  comboLevel: 0,
  canvasTier: 1,
  comboChain: 0,
  critChunks: {},
  painterClocks: {},
  lastSale: null,
  collaborativeStrokeAcc: 0,
}) as CanvasState;

export interface CanvasSlice extends CanvasState {
  /**
   * Canvas-only advance used by click-to-paint (`{ playerOnly: true }`) and
   * tests. The frame tick does NOT call this — it runs `tickAllPure`.
   * No-op on `delta <= 0`.
   */
  canvasTick: (deltaSeconds: number, opts?: { playerOnly?: boolean }) => void;
  /** Validate → spend → mutate sell-price upgrade. No-op if gold < cost. */
  upgradeSellPrice: () => void;
  /** Validate → spend → mutate speed upgrade. No-op if gold < cost. */
  upgradeSpeed: () => void;
  // upgradeSize REMOVED
  /** Gated upgrade: crit track. No-op if locked or gold < cost. */
  upgradeCrit: () => void;
  /** Gated upgrade: combo track. No-op if locked or gold < cost. */
  upgradeCombo: () => void;
  /** For ascend orchestrator (Phase 3). */
  resetCanvas: () => void;
  /** Clear the lastSale animation trigger. Called from onAnimationComplete. */
  clearLastSale: () => void;
  /**
   * Tier upgrade: spend `tierUpgradeCost(canvasTier)` gold, increment
   * canvasTier, reset in-canvas state (progress, combo chain, crit chunks).
   * Within-tier upgrade levels and gear are PRESERVED.
   * Returns true on success, false if insufficient gold.
   */
  tierUp: () => boolean;
}

export const createCanvasSlice: StateCreator<GameStore, [], [], CanvasSlice> = (set, get) => ({
  ...initialCanvasState,

  canvasTick: (deltaSeconds, opts) => {
    if (deltaSeconds <= 0) return;
    let fired = false;
    set((state) => {
      const draft = { ...state } as GameStore;
      const soldBefore = draft.statsRun.canvasesSold;
      const result = canvasTickPure(draft, deltaSeconds, opts);
      // canvasTick is a canvas-only advance (click-to-paint, tests): it does not
      // move the buff clock — the frame tick owns that. Any arm is "now".
      museBurstTickPure(draft, 0, result.museBurstArmsSeconds.map(() => 0));
      fired = draft.statsRun.canvasesSold !== soldBefore;
      return draft;
    });
    if (fired) get().evaluateAchievements();
  },

  upgradeSellPrice: () => {
    const state = get();
    const cost = sellPriceUpgradeCost(state.sellPriceLevel);
    if (state.gold.lt(cost)) return;
    set({ gold: state.gold.sub(cost), sellPriceLevel: state.sellPriceLevel + 1 });
  },

  upgradeSpeed: () => {
    const state = get();
    const cost = speedUpgradeCost(state.speedLevel);
    if (state.gold.lt(cost)) return;
    set({ gold: state.gold.sub(cost), speedLevel: state.speedLevel + 1 });
  },

  // upgradeSize DELETED

  upgradeCrit: () => {
    const state = get();
    if (!getCanvasTrackUnlocked(state, "crit")) return;
    const cost = critUpgradeCost(state.critLevel);
    if (state.gold.lt(cost)) return;
    set({ gold: state.gold.sub(cost), critLevel: state.critLevel + 1 });
  },

  upgradeCombo: () => {
    const state = get();
    if (!getCanvasTrackUnlocked(state, "combo")) return;
    const cost = comboUpgradeCost(state.comboLevel);
    if (state.gold.lt(cost)) return;
    set({ gold: state.gold.sub(cost), comboLevel: state.comboLevel + 1 });
  },

  resetCanvas: () => set(initialCanvasState),
  clearLastSale: () => set({ lastSale: null }),

  tierUp: () => {
    const state = get();
    const cost = tierUpgradeCost(state.canvasTier);
    if (state.gold.lt(cost)) return false;
    set({
      gold: state.gold.sub(cost),
      canvasTier: state.canvasTier + 1,
      canvasProgress: 0,
      comboChain: 0,
      critChunks: {},
      // sellPriceLevel, speedLevel, critLevel, comboLevel PRESERVED
    });
    get().evaluateAchievements();
    return true;
  },
});
