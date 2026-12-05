import { big, type Big } from "@/core/bigNumber";
import {
  canvasGold, chunksPerCanvas, chunkInterval,
  COMBO_DECAY_PER_LINK, comboBonusFactor, comboEffectiveChance,
  AI_FREELANCER_XP_PER_CANVAS,
} from "@/core/balance";
import {
  getCanvasGoldMultiplier, getCanvasSpeedMultiplier,
  getCritChance, getCritChunks, getComboBaseChance, getComboDecayReduction,
  getWorkerGoldFactor, getWorkerBaseStatBonuses,
} from "@/core/multipliers";
import { applyBaseStatBonuses } from "@/core/workerModel";
import { rng } from "@/core/rng";
import { hasCapability } from "@/store/skillTreeSlice";
import { MUSE_BURST_SALE_INTERVAL } from "@/core/skillTreeTickPure";
import {
  addCurrency, trackSaleGoldPure,
  incrementStatPure, patchRunStatsPure, type DraftState,
} from "@/core/pureMutations";

/** What the canvas tick reports to its caller. */
export interface CanvasTickResult {
  /**
   * Offsets (seconds from this call's window start, ascending, ≥ 0) of each
   * sale that completed a multiple of MUSE_BURST_SALE_INTERVAL run sales —
   * only when the player owns `muse_burst_buff`. Fed to museBurstTickPure.
   */
  museBurstArmsSeconds: number[];
}

/** Worker #1 strokes per −1s of research time, for Collaborative Research. */
const COLLAB_STROKES_PER_SECOND = 10;

/**
 * The scheduler runs on an INTEGER MICROSECOND clock. Integer arithmetic is
 * exact, so the ORDER in which painters stroke depends only on the total
 * simulated time, never on how that time was split into ticks. The stroke
 * schedule, sale throughput and Muse Burst arming are therefore step-invariant,
 * and the canvas's own RNG draws are identical across step sizes while nothing
 * else draws from the shared stream inside the step. Once other systems draw
 * from it too (Taylorism auto-craft), a large catch-up step runs every canvas
 * draw before every craft draw while live frames interleave them, so RNG-driven
 * outcomes (crits, combos, crafts) are statistically equivalent, not
 * draw-identical. `painterClocks` stays in seconds (UI-facing); each call
 * converts in and out exactly.
 */
export const US_PER_S = 1_000_000;

/**
 * Pathological-state safety valve: the most work units one call simulates. A
 * unit is one stroke or one crit bonus chunk. Realistic play stays orders of
 * magnitude below it. When the valve is hit, simulated time is CLIPPED at the
 * last processed stroke (clocks stay consistent, the rest of the window is
 * dropped). It bounds work per call, so a pathological state stays responsive
 * per step. It is not an elapsed-time cap: the catch-up stays uncapped by design.
 */
export const MAX_WORK_PER_CALL = 5_000_000;

/**
 * The ONE seconds→µs converter (window budget, stroke intervals, clock round-trip).
 * Floored with a 1e-3 µs tolerance: a stroke landing exactly on a window end still
 * fires, float noise (a last catch-up step of 0.015999999999s) is absorbed, and a
 * click of exactly one interval is exactly one interval — so click-to-paint keeps
 * the player's stroke phase. Never Math.round: k·round(I) can overshoot a window
 * end that the real timeline hits exactly.
 */
const secondsToUs = (s: number): number => Math.floor(s * US_PER_S + 1e-3);
/** Stroke interval in whole µs, never below 1µs. */
const intervalToUs = (s: number): number => Math.max(1, secondsToUs(s));

/** Reserved `painterClocks` key for the player painter (vs. worker uuids). */
export const PLAYER_ID = "player";

/** A painter participating in the shared-canvas tick (player or a worker). */
interface Painter {
  id: string;
  isPlayer: boolean;
  /** Whole microseconds per stroke = chunkInterval(speed), floored. */
  intervalUs: number;
  /** Absolute µs (relative to this call's window start) of this painter's next stroke. */
  nextUs: number;
  /** Per-stroke crit probability. */
  critChance: number;
  /** Bonus chunks filled on a crit (integer). */
  critChunks: number;
  /** Combo base chance used when THIS painter completes a sale. */
  comboBase: number;
}

/**
 * Discrete-event multi-painter canvas tick. The player and every worker paint
 * the SHARED canvas, each at its own interval. Within `deltaSeconds` we
 * repeatedly jump to the soonest-stroking painter and apply its stroke. Time is
 * an exact integer-µs clock (see `US_PER_S`), so the result is independent of how
 * the elapsed time is split into calls; at most `MAX_WORK_PER_CALL` work units
 * (strokes + crit bonus chunks) are simulated per call (a pathological-state
 * valve that clips time, never leaves banked strokes).
 *
 * Gold is paid as a single lump on canvas completion (unchanged). Crit bonus
 * chunks spill across canvas boundaries (unchanged). `canvasProgress` is the
 * shared COUNT of completed chunks in the current canvas (integer-valued);
 * each painter's sub-stroke timing lives in `draft.painterClocks`.
 *
 * Phase-B stat rule (LOCKED): crit/combo STREAK stats (currentCritStreak,
 * maxCritStreak, critsLanded, maxComboChain) track the PLAYER only — worker
 * strokes never perturb them. canvasesSold/goldEarned are canvas-level (counted
 * regardless of which painter lands the final chunk).
 */
export function canvasTickPure(
  draft: DraftState,
  deltaSeconds: number,
  opts?: { playerOnly?: boolean },
): CanvasTickResult {
  if (deltaSeconds <= 0) return { museBurstArmsSeconds: [] };
  const budgetUs = secondsToUs(deltaSeconds);
  if (budgetUs <= 0) return { museBurstArmsSeconds: [] };

  const chunkCount = chunksPerCanvas(draft.canvasTier);

  // --- Build the painter list (multipliers are invariant across the tick) ---
  const playerInterval = chunkInterval(getCanvasSpeedMultiplier(draft));
  if (playerInterval <= 0) return { museBurstArmsSeconds: [] };
  const prevClocks = draft.painterClocks ?? {};
  const painter = (
    id: string, isPlayer: boolean, interval: number,
    critChance: number, critChunks: number, comboBase: number,
  ): Painter => {
    const intervalUs = intervalToUs(interval);
    // clock = seconds since this painter's last stroke ⇒ next stroke is
    // (interval - clock) from now. May be ≤ 0 if the interval shrank (speed
    // upgrade) — the stroke then fires immediately, as before.
    return {
      id, isPlayer, intervalUs, critChance, critChunks, comboBase,
      nextUs: intervalUs - secondsToUs(prevClocks[id] ?? 0),
    };
  };
  const painters: Painter[] = [painter(
    PLAYER_ID, true, playerInterval,
    getCritChance(draft), getCritChunks(draft), getComboBaseChance(draft),
  )];
  // Manual click-to-paint (`playerOnly`) advances ONLY the player by one stroke:
  // workers are excluded from the painter list so their clocks never advance and
  // they never stroke. Without this, `canvasTick(playerInterval)` fast-forwarded
  // the whole sim, making every worker's next-stroke bar leap on each click.
  if (!opts?.playerOnly) {
    // Office base-stat node bonuses buff EVERY worker as a live layer.
    const baseBonuses = getWorkerBaseStatBonuses(draft);
    for (const w of draft.roster) {
      const eff = applyBaseStatBonuses(w.stats, baseBonuses);
      const interval = chunkInterval(eff.speed);
      if (interval <= 0) continue;
      painters.push(painter(
        w.id, false, interval, eff.critChance, eff.strokesPerCrit, eff.comboChance,
      ));
    }
  }

  const goldMult = getCanvasGoldMultiplier(draft);
  const workerGoldFactor = getWorkerGoldFactor(draft);
  const baseSaleGold = canvasGold(goldMult, draft.canvasTier).mul(workerGoldFactor);
  const decay = Math.max(0, COMBO_DECAY_PER_LINK - getComboDecayReduction(draft));

  // --- Local mutable run state ---
  let progress = Math.floor(draft.canvasProgress); // sanitize any legacy fraction
  let chain = draft.comboChain;
  let critChunks: Record<number, true> = { ...draft.critChunks };
  let lastSaleId = draft.lastSale?.id ?? 0;
  let lastSaleAmount: Big | null = null;

  const workerStrokes: Record<string, number> = {};

  const soldBefore = draft.statsRun.canvasesSold;
  const museOwned = hasCapability(draft, "muse_burst_buff");
  const museArms: number[] = [];
  let nowUs = 0;          // µs of the stroke being resolved, relative to the window start

  let salesThisTick = 0;
  let critChunksThisTick = 0;       // PLAYER crit chunks only
  let tickGoldTotal = big(0);
  let localCritStreak = draft.statsRun.currentCritStreak;
  let localMaxCritStreak = draft.statsRun.maxCritStreak;
  let localMaxCombo = draft.statsRun.maxComboChain;

  // Fires the canvas-sale when a chunk fills the canvas. `comboBase`/`byPlayer`
  // belong to the painter that completed the chunk.
  const onChunkComplete = (chunkIndex: number, comboBase: number, byPlayer: boolean): void => {
    if (chunkIndex + 1 < chunkCount) return;
    const gain = baseSaleGold.mul(comboBonusFactor(chain));
    addCurrency(draft, "gold", gain);
    trackSaleGoldPure(draft, gain);
    tickGoldTotal = tickGoldTotal.add(gain);
    lastSaleId += 1;
    lastSaleAmount = gain;
    salesThisTick += 1;
    if (museOwned && (soldBefore + salesThisTick) % MUSE_BURST_SALE_INTERVAL === 0) {
      museArms.push(Math.max(0, nowUs) / US_PER_S);
    }
    progress = 0;
    critChunks = {};
    if (byPlayer && chain > localMaxCombo) localMaxCombo = chain;
    const effChance = comboEffectiveChance(comboBase, chain, decay);
    chain = rng() < effChance ? chain + 1 : 0;
  };

  let work = 0;
  let clipped = false;
  for (;;) {
    // The painter whose next stroke comes soonest. Tie-break: player first,
    // then roster order (strict `<`) — exact integers make ties exact.
    let chosen = painters[0]!;
    for (let i = 1; i < painters.length; i++) {
      const p = painters[i]!;
      if (p.nextUs < chosen.nextUs) chosen = p;
    }
    // Nothing else lands in this window. The test is `>` so strokes at the exact
    // window end (incl. the click-to-paint boundary) and simultaneous strokes all fire.
    if (chosen.nextUs > budgetUs) break;
    if (work >= MAX_WORK_PER_CALL) { clipped = true; break; }
    nowUs = chosen.nextUs;
    chosen.nextUs += chosen.intervalUs;
    work += 1;

    const completedChunkIndex = progress;
    progress += 1;
    const isLastChunkOfCanvas = completedChunkIndex + 1 >= chunkCount;

    // Crit is NOT rolled on the canvas's last chunk (so trigger + first bonus
    // stay together — matches the original single-painter behavior).
    if (!isLastChunkOfCanvas && rng() < chosen.critChance) {
      critChunks[completedChunkIndex] = true;
      onChunkComplete(completedChunkIndex, chosen.comboBase, chosen.isPlayer);
      let bonusLeft = chosen.critChunks;
      let filled = 1;
      while (bonusLeft > 0) {
        if (work >= MAX_WORK_PER_CALL) { clipped = true; break; }
        work += 1;
        const bonusIndex = progress;
        critChunks[bonusIndex] = true;
        progress += 1;
        onChunkComplete(bonusIndex, chosen.comboBase, chosen.isPlayer);
        bonusLeft -= 1;
        filled += 1;
      }
      if (!chosen.isPlayer) {
        workerStrokes[chosen.id] = (workerStrokes[chosen.id] ?? 0) + filled;
      } else {
        const totalCritChunks = 1 + chosen.critChunks;
        critChunksThisTick += totalCritChunks;
        localCritStreak += totalCritChunks;
        if (localCritStreak > localMaxCritStreak) localMaxCritStreak = localCritStreak;
      }
      // The crit stroke itself is processed (nowUs/nextUs already advanced); stop the window here.
      if (clipped) break;
    } else {
      onChunkComplete(completedChunkIndex, chosen.comboBase, chosen.isPlayer);
      if (!chosen.isPlayer) {
        workerStrokes[chosen.id] = (workerStrokes[chosen.id] ?? 0) + 1;
      } else if (!isLastChunkOfCanvas) {
        localCritStreak = 0;
      }
    }
  }

  if (clipped && import.meta.env.DEV) {
    console.warn(`[canvasTickPure] clipped at ${MAX_WORK_PER_CALL} work units — check speed multipliers`);
  }
  // Seconds since each painter's last stroke, at the window end (or at the clip point).
  const endUs = clipped ? nowUs : budgetUs;
  const clocks: Record<string, number> = {};
  for (const p of painters) clocks[p.id] = (endUs - (p.nextUs - p.intervalUs)) / US_PER_S;

  // The streak can also be RESET by a plain player stroke in a call with no sale
  // or crit; persist that too, or the streak would depend on how time is sliced.
  if (salesThisTick > 0 || critChunksThisTick > 0 || localCritStreak !== draft.statsRun.currentCritStreak) {
    if (critChunksThisTick > 0) {
      incrementStatPure(draft, "lifetime", "critsLanded", critChunksThisTick);
      incrementStatPure(draft, "run", "critsLanded", critChunksThisTick);
    }
    if (salesThisTick > 0) {
      incrementStatPure(draft, "lifetime", "canvasesSold", salesThisTick);
      incrementStatPure(draft, "run", "canvasesSold", salesThisTick);
      if (localMaxCombo > draft.statsLifetime.maxComboChain) {
        incrementStatPure(draft, "lifetime", "maxComboChain", localMaxCombo - draft.statsLifetime.maxComboChain);
      }
    }
    patchRunStatsPure(draft, {
      currentCritStreak: localCritStreak,
      maxCritStreak: localMaxCritStreak,
      maxComboChain: localMaxCombo,
      goldEarned: draft.statsRun.goldEarned.add(tickGoldTotal),
    });
  }

  draft.canvasProgress = progress;
  draft.comboChain = chain;
  draft.critChunks = critChunks;
  // playerOnly built `clocks` from the player alone; merge over prevClocks so the
  // workers' accumulated sub-stroke timing is preserved (dropping it would reset
  // their bars to 0 on the next real tick). Normal ticks replace wholesale so a
  // worker removed from the roster mid-tick drops out as intended.
  draft.painterClocks = opts?.playerOnly ? { ...prevClocks, ...clocks } : clocks;
  // ai_freelancer: every worker banks XP per canvas completed this tick (applied
  // to levels at the next ascend, like all worker XP). Independent of who landed
  // the final chunk — it fires on completion, not on a worker's stroke.
  const freelancerXp =
    salesThisTick > 0 && hasCapability(draft, "worker_xp_on_canvas")
      ? AI_FREELANCER_XP_PER_CANVAS * salesThisTick
      : 0;
  if (Object.keys(workerStrokes).length > 0 || freelancerXp > 0) {
    draft.roster = draft.roster.map((w) => {
      const ds = workerStrokes[w.id] ?? 0;
      if (ds === 0 && freelancerXp === 0) return w;
      return {
        ...w,
        strokesThisRun: w.strokesThisRun + ds,
        xp: freelancerXp > 0 ? w.xp.add(big(freelancerXp)) : w.xp,
      };
    });
  }

  // School-research acceleration from skill nodes. DECREMENT ONLY — schoolTick
  // runs later this frame and handles completion (keeps research-count-dependent
  // gold stable within a single canvasTick).
  if (draft.activeResearch) {
    let secondsOff = 0;
    if (hasCapability(draft, "sponsoring_research_speed")) {
      secondsOff += salesThisTick; // Sponsoring: 1s per canvas sold.
    }
    if (hasCapability(draft, "collaborative_research_speed") && draft.roster.length > 0) {
      const w1Strokes = workerStrokes[draft.roster[0]!.id] ?? 0;
      const acc = (draft.collaborativeStrokeAcc ?? 0) + w1Strokes;
      secondsOff += Math.floor(acc / COLLAB_STROKES_PER_SECOND);
      draft.collaborativeStrokeAcc = acc % COLLAB_STROKES_PER_SECOND;
    }
    if (secondsOff > 0) {
      draft.activeResearch = {
        ...draft.activeResearch,
        remainingSeconds: Math.max(0, draft.activeResearch.remainingSeconds - secondsOff),
      };
    }
  }
  if (lastSaleAmount !== null) {
    draft.lastSale = { id: lastSaleId, amount: lastSaleAmount };
  }
  return { museBurstArmsSeconds: museArms };
}
