import { useGameStore } from "@/store";
import { big } from "@/core/bigNumber";
import { createWorker } from "@/store/officeSlice";
import { SCHOOL_TIERS } from "@/config/schoolResearches";

// Created ONCE at module load so worker ids (the `painterClocks` keys) are
// identical every time applyRichState() runs — parity tests compare two runs.
const W1 = { ...createWorker(), id: "fixture-w1" };
const base2 = createWorker();
const W2 = { ...base2, id: "fixture-w2", stats: { ...base2.stats, speed: 2 } };

export const FIXTURE_WORKER_IDS = [W1.id, W2.id] as const;

/**
 * A state where EVERY subsystem does work within ~15s of simulated time:
 * the tree accrues (u1 @ level 5), the canvas sells (2 workers + player, 8/10
 * chunks done), Poke-the-Tree grants (timer 9.5/10), Taylorism auto-crafts
 * (timer 9.5/10), the active research completes (3s left), and Muse Burst is
 * owned with the run 1 sale short of its 100-sale milestone.
 */
export function applyRichState(): void {
  const s = useGameStore.getState();
  s.resetRunCurrencies();
  s.resetTree();
  s.resetCanvas();
  const research = SCHOOL_TIERS[0]!.researches[0]!;
  useGameStore.setState({
    gold: big(1_000_000),
    inspiration: big(0),
    partLevels: { ...useGameStore.getState().partLevels, u1: 5 },
    currentStage: 0,
    purchasedNodes: { taylorsim: 1, poke_tree: 1, muse_burst: 1, shredder: 1 },
    autoCraftEnabled: true,
    autoCraftTimer: 9.5,
    pokeTreeTimer: 9.5,
    museBurstTimer: 0,
    roster: [W1, W2],
    painterClocks: {},
    activeResearch: { id: research.id, remainingSeconds: 3 },
    completedResearches: {},
    canvasTier: 1,
    canvasProgress: 8,
    comboChain: 0,
    critChunks: {},
    inventory: [],
    equipped: {},
  });
  useGameStore.getState().patchRunStats({ canvasesSold: 99 });
}
