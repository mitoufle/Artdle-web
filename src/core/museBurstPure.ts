import { hasCapability } from "@/store/skillTreeSlice";
import {
  crossedSaleMilestone,
  MUSE_BURST_DURATION_S,
  MUSE_BURST_SALE_INTERVAL,
} from "@/core/skillTreeTickPure";
import type { DraftState } from "@/core/pureMutations";

/**
 * Arm (or re-arm) the Muse Burst buff when this tick's sales crossed a
 * 100-sale milestone and the player owns `muse_burst_buff`. Moved verbatim out
 * of the `canvasTick` slice action so the live tick and the offline catch-up
 * share it — catch-up previously never armed the buff.
 */
export function armMuseBurstOnMilestonePure(draft: DraftState, soldBefore: number): void {
  if (!hasCapability(draft, "muse_burst_buff")) return;
  if (crossedSaleMilestone(soldBefore, draft.statsRun.canvasesSold, MUSE_BURST_SALE_INTERVAL)) {
    draft.museBurstTimer = MUSE_BURST_DURATION_S;
  }
}
