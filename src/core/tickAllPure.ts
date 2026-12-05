import { treeTickPure } from "@/core/treeTickPure";
import { canvasTickPure } from "@/core/canvasTickPure";
import { skillTreeTickPure } from "@/core/skillTreeTickPure";
import { workshopTickPure } from "@/core/workshopTickPure";
import { schoolTickPure } from "@/core/schoolTickPure";
import { museBurstTickPure } from "@/core/museBurstPure";
import type { DraftState } from "@/core/pureMutations";

/** What happened this tick that warrants an achievement evaluation. */
export interface TickSignals {
  /** At least one canvas sold. */
  sold: boolean;
  /** At least one workshop item crafted. */
  crafted: boolean;
  /** The active school research completed. */
  researchCompleted: boolean;
}

const NO_SIGNALS: TickSignals = Object.freeze({
  sold: false,
  crafted: false,
  researchCompleted: false,
}) as TickSignals;

/**
 * THE per-frame simulation step, shared by the live tick (`tickAll`, one
 * `set()` per frame) and the offline catch-up (`runCatchupSimulation`). Both
 * paths run exactly this function, so the per-frame logic is the same code.
 * What still differs is the step granularity of cross-subsystem effects and the
 * ordering of the shared RNG stream: a large catch-up step runs every canvas
 * draw before every workshop auto-craft draw, while live frames interleave them.
 *
 * Order is part of the contract (pinned by tests): tree → canvas → museBurst →
 * skillTree → workshop → school.
 *
 * Mutates `draft` copy-on-write: every nested write assigns a NEW object or
 * array, so callers may pass a shallow `{ ...state }` copy.
 */
export function tickAllPure(draft: DraftState, deltaSeconds: number): TickSignals {
  if (deltaSeconds <= 0) return NO_SIGNALS;
  const soldBefore = draft.statsRun.canvasesSold;
  const craftedBefore = draft.statsRun.workshopItemsCrafted;
  const researchBefore = draft.activeResearch?.id ?? null;

  treeTickPure(draft, deltaSeconds);
  const canvas = canvasTickPure(draft, deltaSeconds);
  museBurstTickPure(draft, deltaSeconds, canvas.museBurstArmsSeconds);
  skillTreeTickPure(draft, deltaSeconds);
  workshopTickPure(draft, deltaSeconds);
  schoolTickPure(draft, deltaSeconds);

  return {
    sold: draft.statsRun.canvasesSold !== soldBefore,
    crafted: draft.statsRun.workshopItemsCrafted !== craftedBefore,
    researchCompleted: researchBefore !== null && draft.activeResearch === null,
  };
}
