/**
 * Expected gold/s estimator and upgrade verdict for Workshop inventory items.
 *
 * Models `canvasTickPure` in expectation: every painter (the player plus each
 * roster worker) fills chunks at `1 / interval` strokes/s, each stroke yielding
 * `1 + critChance × critChunks` chunks on average. Sales complete every
 * `chunksPerCanvas` chunks and pay `canvasGold × workerGoldFactor × comboFactor`,
 * where the combo factor is the mean of the stationary distribution of the
 * "advance or reset" combo chain.
 *
 * Each painter's effective combo chance is capped at 1 before mixing (the engine
 * rolls `rng() < chance` per completing painter, so >= 1 always advances).
 *
 * Two known approximations: the engine never rolls a crit on a canvas's last
 * chunk (ignored here), and the painter completing each sale (whose combo base
 * chance applies) is approximated by that painter's share of chunk throughput.
 *
 * This only drives a comparison (does equipping X raise expected gold/s?),
 * never a payout. Pure: no React, no store writes, never calls `rng()`.
 */

import { big, type Big } from "@/core/bigNumber";
import {
  canvasGold,
  chunksPerCanvas,
  chunkInterval,
  COMBO_DECAY_PER_LINK,
  COMBO_PER_LINK,
  comboEffectiveChance,
} from "@/core/balance";
import {
  getCanvasGoldMultiplier,
  getCanvasSpeedMultiplier,
  getCritChance,
  getCritChunks,
  getComboBaseChance,
  getComboDecayReduction,
  getWorkerGoldFactor,
  getWorkerBaseStatBonuses,
  type CanvasMultiplierInputs,
} from "@/core/multipliers";
import { applyBaseStatBonuses } from "@/core/workerModel";
import { getUnlockedSlotKinds, type Item } from "@/store/workshopSlice";
import type { Worker } from "@/store/officeSlice";

export type GoldRateInputs = CanvasMultiplierInputs & {
  readonly roster: ReadonlyArray<Pick<Worker, "stats">>;
};

/** Relative gain below which an item is not considered an upgrade (float noise). */
export const UPGRADE_EPSILON = 1e-9;

const MAX_COMBO_LINKS = 10_000;
const WEIGHT_FLOOR = 1e-12;

/**
 * Mean of `1 + COMBO_PER_LINK × chain` under the stationary distribution of the
 * chain that advances with probability `advanceChance(k)` from link k and
 * otherwise resets to 0 (π_{k+1} = π_k × q_k). Probabilities are clamped to [0, 1].
 */
export const expectedComboFactor = (advanceChance: (chain: number) => number): number => {
  let w = 1;
  let sumW = 0;
  let sumWK = 0;
  for (let k = 0; k < MAX_COMBO_LINKS && w > WEIGHT_FLOOR; k++) {
    sumW += w;
    sumWK += w * k;
    w *= Math.min(1, Math.max(0, advanceChance(k)));
  }
  return 1 + COMBO_PER_LINK * (sumWK / sumW);
};

interface PainterRate {
  readonly chunksPerSecond: number;
  readonly comboBase: number;
}

/** Expected gold earned per second of play for the given state. */
export const expectedGoldPerSecond = (state: GoldRateInputs): Big => {
  const rate = (interval: number, critChance: number, critChunks: number): number =>
    (1 / interval) * (1 + critChance * critChunks);

  const painters: PainterRate[] = [];
  const playerInterval = chunkInterval(getCanvasSpeedMultiplier(state));
  if (playerInterval <= 0) return big(0);
  painters.push({
    chunksPerSecond: rate(playerInterval, getCritChance(state), getCritChunks(state)),
    comboBase: getComboBaseChance(state),
  });
  const baseBonuses = getWorkerBaseStatBonuses(state);
  for (const w of state.roster) {
    const eff = applyBaseStatBonuses(w.stats, baseBonuses);
    const interval = chunkInterval(eff.speed);
    if (interval <= 0) continue;
    painters.push({
      chunksPerSecond: rate(interval, eff.critChance, eff.strokesPerCrit),
      comboBase: eff.comboChance,
    });
  }

  const total = painters.reduce((sum, p) => sum + p.chunksPerSecond, 0);
  const decay = Math.max(0, COMBO_DECAY_PER_LINK - getComboDecayReduction(state));
  const comboFactor = expectedComboFactor((k) =>
    painters.reduce(
      (sum, p) =>
        sum +
        (p.chunksPerSecond / total) * Math.min(1, comboEffectiveChance(p.comboBase, k, decay)),
      0,
    ),
  );

  return canvasGold(getCanvasGoldMultiplier(state), state.canvasTier)
    .mul(getWorkerGoldFactor(state))
    .mul((total / chunksPerCanvas(state.canvasTier)) * comboFactor);
};

export type UpgradeVerdict =
  | { readonly kind: "none" }
  | { readonly kind: "emptySlot" }
  | { readonly kind: "gain"; readonly gainPct: number };

/** Would equipping `item` raise expected gold/s versus what is equipped in its slot? */
export const getUpgradeVerdict = (item: Item, state: GoldRateInputs): UpgradeVerdict => {
  if (!getUnlockedSlotKinds(state).includes(item.slot)) return { kind: "none" };
  if (!state.equipped[item.slot]) return { kind: "emptySlot" };
  const without = expectedGoldPerSecond(state);
  if (!without.gt(0)) return { kind: "none" };
  const withItem = expectedGoldPerSecond({
    ...state,
    equipped: { ...state.equipped, [item.slot]: item },
  });
  const ratio = withItem.div(without).toNumber();
  if (!(ratio > 1 + UPGRADE_EPSILON)) return { kind: "none" };
  return { kind: "gain", gainPct: (ratio - 1) * 100 };
};
