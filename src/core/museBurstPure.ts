import { inspiPerSec } from "@/core/balance";
import { getInspiMultiplierBase } from "@/core/multipliers";
import {
  addCurrency,
  trackInspirationGainPure,
  type DraftState,
} from "@/core/pureMutations";
import { MUSE_BURST_DURATION_S, MUSE_BURST_INSPI_MULT } from "@/core/skillTreeTickPure";
import { getProducingParts } from "@/store/treeSlice";

/**
 * Muse Burst over one window of `elapsedSeconds`. Sole owner of the buff:
 *  - credits the ×MUSE_BURST_INSPI_MULT boost for EXACTLY the seconds the buff
 *    covered inside the window (the tree tick accrues the unboosted rate);
 *  - re-arms at each milestone sale (`armOffsetsSeconds`, from canvasTickPure,
 *    measured from the window start);
 *  - counts down: `museBurstTimer` = buff seconds remaining at the window END.
 *
 * Coverage = |[0, timerAtStart] ∪ ⋃ [arm, arm + DURATION]| clipped to the
 * window. A union of intervals splits exactly at any window boundary, so every
 * split of the same time (live 16ms frames, catch-up 60s steps) credits the
 * same total boost. Pass `elapsedSeconds = 0` for an instantaneous action
 * (click-to-paint): an arm then just resets the timer, nothing is credited.
 */
export function museBurstTickPure(
  draft: DraftState,
  elapsedSeconds: number,
  armOffsetsSeconds: ReadonlyArray<number>,
): void {
  const timerAtStart = Math.max(0, draft.museBurstTimer ?? 0);
  if (timerAtStart === 0 && armOffsetsSeconds.length === 0) return;
  const windowEnd = Math.max(0, elapsedSeconds);
  const arms = [...armOffsetsSeconds].sort((a, b) => a - b);

  // Sweep the intervals in start order (the timer's starts at 0, arms ascend).
  let covered = 0;
  let coveredUntil = 0;
  const cover = (start: number, end: number): void => {
    const from = Math.max(start, coveredUntil);
    const to = Math.min(end, windowEnd);
    if (to > from) covered += to - from;
    if (to > coveredUntil) coveredUntil = to;
  };
  cover(0, timerAtStart);
  for (const a of arms) cover(a, a + MUSE_BURST_DURATION_S);

  if (covered > 0) {
    const extraRate = inspiPerSec(
      getProducingParts(draft),
      getInspiMultiplierBase(draft) * (MUSE_BURST_INSPI_MULT - 1),
    );
    const gain = extraRate.mul(covered);
    if (gain.gt(0)) {
      addCurrency(draft, "inspiration", gain);
      trackInspirationGainPure(draft, gain);
    }
  }

  const lastArm = arms.length > 0 ? arms[arms.length - 1]! : null;
  const endFromStart =
    lastArm === null ? timerAtStart : Math.max(timerAtStart, lastArm + MUSE_BURST_DURATION_S);
  draft.museBurstTimer = Math.max(0, endFromStart - windowEnd);
}
