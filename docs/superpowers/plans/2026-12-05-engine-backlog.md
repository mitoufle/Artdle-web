# Engine Backlog (F2 · F1 · Muse Burst offline · §1 graph · S1 test) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the open engine findings of the 2026-06-02 audits: one shared single-draft tick for live play and offline catch-up (F2), a step-invariant and lossless canvas scheduler (F1), Muse Burst working offline, the constellation graph read from the runtime table (§1), and a direct test for `api/report-bug.ts` (S1).

**Architecture:** A new pure orchestrator `tickAllPure(draft, delta)` runs every subsystem tick against one draft. The live `tickAll` commits that draft in a single `set()`, and the catch-up replays the same function, so live and offline cannot drift. The canvas scheduler moves to an integer-microsecond clock, which makes the stroke order (and every RNG draw) depend only on total simulated time, never on how it was split into steps. The per-tick sales cap goes away. Muse Burst gets one owner function (`museBurstTickPure`), which credits the boost for exactly the seconds the buff covered.

**Tech Stack:** TypeScript strict, Zustand 5, Vitest (jsdom default; `// @vitest-environment node` for the API test), break_eternity.js via `@/core/bigNumber`.

**Spec:** `docs/CODE_AUDIT-2026-06-02-companion.md` (F1, F2, S1) and `docs/CODE_AUDIT-2026-06-02.md` (§1, §3, §4), plus the user decisions recorded below.

## User decisions (2026-12-05), binding

1. **§1:** the constellation draws nodes, clusters and parent edges from `src/config/skillTreeNodes.ts`. `src/config/skillTreeDesign.json` contributes **star positions only**. The user's workflow does not change: they draw, they save, the agent wires.
2. **S1:** add a direct test for `api/report-bug.ts` only. **Do NOT** provision a durable store: no Upstash, no KV, no new dependency.
3. **Muse Burst:** it must trigger during offline catch-up exactly as it does live ("comme en ligne").
4. **Standing decision (CLAUDE.md):** catch-up stays **uncapped** in elapsed time. Do not add an elapsed-time cap.

## Global Constraints

- The real typecheck is `npx tsc -b`. `tsc -p tsconfig.json` checks nothing. The deploy runs `tsc -b`, so test files must typecheck too.
- Every task ends green on `npm run lint`, `npx tsc -b`, `npx vitest run <touched tests>`, and finally the **full** `npx vitest run`.
- English only in code, comments, docs and UI strings.
- Import from `src/` through the `@/` alias.
- Monetary and inspiration values are `Big` (from `@/core/bigNumber`), never raw numbers.
- `SAVE_VERSION` stays **30**. No persisted field is added, removed or reinterpreted: `painterClocks` stays transient seconds-since-last-stroke, and `museBurstTimer` stays "buff seconds remaining".
- Never `git add -A` or `git add .`. Stage exact paths. Never stage `.claude/settings.local.json` or the untracked `docs/superpowers/plans/2026-05-*.md` files.
- Tests must never hit the network and must never write repo files.
- Commit messages are conventional (`feat:`, `fix:`, `refactor:`, `test:`, `docs:` …) and end with:

```
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Lp44gA7X433Qvdj8JgRxCV
```

---

## Background the implementer needs

**Today's live tick** is `tickAll` in `src/store/index.ts`. It calls five slice actions: `treeTick`, `canvasTick`, `skillTreeTick`, `workshopTick`, `schoolTick`. Each one does its own `set()`: it shallow-copies the state, runs a pure function from `src/core/*TickPure.ts`, then returns a **hand-listed subset** of the draft. If a pure tick starts writing a field that its list doesn't name, the write is silently dropped. This is finding F2.

**Today's catch-up** (`src/systems/catchup.ts`) clones the state once, calls the five pure functions directly at each step, and commits once. It does **not** run the Muse Burst trigger. That trigger lives only in the `canvasTick` *slice action* (`src/store/canvasSlice.ts:128-149`), not in the pure function, so Muse Burst never fires offline.

**Today's canvas scheduler** (`src/core/canvasTickPure.ts`) keeps a float clock per painter and advances it with `clocks += wait` / `clocks += budget`. Different step sizes round differently, so near-simultaneous strokes from two painters resolve in a different order and the RNG draws shift. On HEAD, a probe with one worker at speed 2 over the same 600 s gives `crits 110` at 0.1 s steps but `crits 98` at 1 s steps.

On top of that, `MAX_SALES_PER_TICK = 1000` exits the loop and **throws away the rest of the step**. With three workers at speed 500, 120 s of play sells 2473 canvases at 1 s steps but only 2000 at 60 s steps. These two problems are finding F1.

**Copy-on-write contract.** The live path passes the pure functions a *shallow* copy, `{ ...state }`. That is only safe if no pure function mutates a nested object in place; every nested write must assign a new object or array. Task 1 adds a test that enforces this.

---

## File Structure

| File | Responsibility | Task |
|---|---|---|
| `src/core/tickAllPure.ts` (new) | The one per-frame orchestrator, shared by live play and catch-up; returns achievement signals | 1, 3 |
| `src/core/museBurstPure.ts` (new) | Everything Muse Burst does inside a tick. Task 1: arming only. Task 3: full ownership (boost and countdown) | 1, 3 |
| `src/store/index.ts` | `tickAll` → one `set()` committing the whole draft | 1 |
| `src/store/{tree,canvas,skillTree,workshop,school}Slice.ts` | Slice tick actions commit the whole draft (no allowlists) | 1, 3 |
| `src/systems/catchup.ts` | Replays `tickAllPure` | 1 |
| `src/core/canvasTickPure.ts` | Integer-µs scheduler, no sales cap, a valve for pathological states; returns the Muse arm offsets | 2, 3 |
| `src/core/multipliers.ts` | `getInspiMultiplierBase` (the multiplier without Muse Burst) | 3 |
| `src/core/treeTickPure.ts` | Accrues inspiration at the unboosted rate | 3 |
| `src/core/skillTreeTickPure.ts` | Loses the Muse countdown, which moves to `museBurstPure` | 3 |
| `src/components/constellation/nodeLayout.ts` | Graph from `SKILL_NODES`; positions from the JSON | 4 |
| `tests/api/report-bug.test.ts` (new) + `tsconfig.app.json` / `tsconfig.api.json` | Direct API test, typechecked under the API project | 5 |

---

### Task 1: One shared single-draft tick (F2)

**Files:**
- Create: `src/core/tickAllPure.ts`, `src/core/museBurstPure.ts`, `tests/core/tickAllPure.test.ts`, `tests/_fixtures/richGameState.ts`
- Modify:
  - `src/store/index.ts`: the `tickAll` action, around lines 379-395
  - `src/store/canvasSlice.ts:120-154`
  - `src/store/treeSlice.ts:126-137`
  - `src/store/skillTreeSlice.ts:90-101`
  - `src/store/workshopSlice.ts`: `performCraft` (around 220-235) and `workshopTick` (around 376-395)
  - `src/store/schoolSlice.ts:72-88`
  - `src/systems/catchup.ts:64-73`
  - `src/core/tickLoop.ts`: header comment only
- Test:
  - `tests/store/tickAll.test.ts`: rewrite the order test; add commit, achievement and parity tests
  - `tests/systems/catchup.test.ts`: add the Muse regression

**Interfaces:**
- Produces: `tickAllPure(draft: DraftState, deltaSeconds: number): TickSignals` and `interface TickSignals { sold: boolean; crafted: boolean; researchCompleted: boolean }` from `@/core/tickAllPure`.
- Produces: `armMuseBurstOnMilestonePure(draft: DraftState, soldBefore: number): void` from `@/core/museBurstPure`. **Task 3 deletes it.**
- Produces: `applyRichState(): void` and `FIXTURE_WORKER_IDS: readonly [string, string]` from `tests/_fixtures/richGameState.ts`.

- [ ] **Step 1: Create the shared fixture** `tests/_fixtures/richGameState.ts`. It builds a state in which every subsystem does work within about 15 s. Check each field against its real type. If a shape differs (`activeResearch`, `Worker` fields), adapt the literal and keep the intent.

```ts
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
```

- [ ] **Step 2: Write the failing tests** in `tests/core/tickAllPure.test.ts`.

```ts
import { describe, it, expect, afterEach, vi } from "vitest";
import { useGameStore } from "@/store";
import { isBig } from "@/core/bigNumber";
import { tickAllPure } from "@/core/tickAllPure";
import { cloneGameState } from "@/systems/catchupClone";
import { applyRichState } from "../_fixtures/richGameState";
import * as treeMod from "@/core/treeTickPure";
import * as canvasMod from "@/core/canvasTickPure";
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

  it("runs the subsystems in the pinned order: tree, canvas, skillTree, workshop, school", () => {
    applyRichState();
    const spies = {
      tree: vi.spyOn(treeMod, "treeTickPure"),
      canvas: vi.spyOn(canvasMod, "canvasTickPure"),
      skillTree: vi.spyOn(skillMod, "skillTreeTickPure"),
      workshop: vi.spyOn(workshopMod, "workshopTickPure"),
      school: vi.spyOn(schoolMod, "schoolTickPure"),
    };
    tickAllPure(cloneGameState(useGameStore.getState()), 0.1);
    const order = Object.entries(spies)
      .map(([name, spy]) => [name, spy.mock.invocationCallOrder[0] ?? Infinity] as const)
      .sort((a, b) => a[1] - b[1])
      .map(([name]) => name);
    expect(order).toEqual(["tree", "canvas", "skillTree", "workshop", "school"]);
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
```

- [ ] **Step 3: Run the tests and verify they fail.** Run `npx vitest run tests/core/tickAllPure.test.ts`. Expected: FAIL with `Failed to resolve import "@/core/tickAllPure"`.

- [ ] **Step 4: Create `src/core/museBurstPure.ts`.** For now it holds the *existing* arming rule, moved out of the slice action so that live play and catch-up share it:

```ts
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
```

- [ ] **Step 5: Create `src/core/tickAllPure.ts`:**

```ts
import { treeTickPure } from "@/core/treeTickPure";
import { canvasTickPure } from "@/core/canvasTickPure";
import { skillTreeTickPure } from "@/core/skillTreeTickPure";
import { workshopTickPure } from "@/core/workshopTickPure";
import { schoolTickPure } from "@/core/schoolTickPure";
import { armMuseBurstOnMilestonePure } from "@/core/museBurstPure";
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
 * paths run exactly this function, so live and offline cannot drift apart.
 *
 * Order is part of the contract (pinned by tests): tree → canvas (+ Muse
 * Burst) → skillTree → workshop → school.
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
  canvasTickPure(draft, deltaSeconds);
  armMuseBurstOnMilestonePure(draft, soldBefore);
  skillTreeTickPure(draft, deltaSeconds);
  workshopTickPure(draft, deltaSeconds);
  schoolTickPure(draft, deltaSeconds);

  return {
    sold: draft.statsRun.canvasesSold !== soldBefore,
    crafted: draft.statsRun.workshopItemsCrafted !== craftedBefore,
    researchCompleted: researchBefore !== null && draft.activeResearch === null,
  };
}
```

- [ ] **Step 6: Run** `npx vitest run tests/core/tickAllPure.test.ts`. Expected: PASS (4 tests). If the copy-on-write test throws, a pure function is mutating in place: fix that function so it assigns a new object. Do **not** weaken the test.

- [ ] **Step 7: Rewrite the store's `tickAll`** in `src/store/index.ts` as a single `set()` that commits the whole draft. Add these imports:

```ts
import { tickAllPure, type TickSignals } from "@/core/tickAllPure";
import type { DraftState } from "@/core/pureMutations";
```

Replace the `tickAll` body:

```ts
      tickAll: (deltaSeconds: number) => {
        // Idle frame: nothing to simulate, no store write.
        if (deltaSeconds <= 0) return;
        // Heartbeat: bound lastSeen staleness to 10s of simulated play. Folded
        // into the frame's single commit below.
        _heartbeatAccum += deltaSeconds;
        const heartbeat = _heartbeatAccum >= HEARTBEAT_INTERVAL_S;
        if (heartbeat) _heartbeatAccum = 0;

        let signals: TickSignals = { sold: false, crafted: false, researchCompleted: false };
        // ONE commit per frame: run every subsystem against one draft (the same
        // function the offline catch-up replays), then hand the WHOLE draft to
        // set(). No hand-maintained field allowlist can drop a write.
        set((state) => {
          const draft = { ...state } as DraftState;
          signals = tickAllPure(draft, deltaSeconds);
          if (heartbeat) draft.lastSeen = Date.now();
          return draft;
        });
        if (signals.sold || signals.crafted || signals.researchCompleted) {
          get().evaluateAchievements();
        }
      },
```

Update the `GameTick.tickAll` JSDoc above it to: "Per-frame orchestrator: runs `tickAllPure` (tree → canvas → skillTree → workshop → school) against one draft and commits it in a single `set()`. Idle frames (delta ≤ 0) are no-ops."

- [ ] **Step 8: Make every slice tick action commit the whole draft**, so no allowlist remains anywhere. These actions stay public: tests use them, and click-to-paint uses `canvasTick`.

`src/store/treeSlice.ts`, the `treeTick` body:

```ts
  treeTick: (deltaSeconds) => {
    if (deltaSeconds <= 0) return;
    set((state) => {
      const draft = { ...state } as GameStore;
      treeTickPure(draft, deltaSeconds);
      return draft;
    });
  },
```

`src/store/skillTreeSlice.ts`, the `skillTreeTick` body:

```ts
  skillTreeTick: (deltaSeconds) => {
    if (deltaSeconds <= 0) return;
    set((state) => {
      const draft = { ...state } as GameStore;
      skillTreeTickPure(draft, deltaSeconds);
      return draft;
    });
  },
```

`src/store/schoolSlice.ts`, the `schoolTick` body:

```ts
  schoolTick: (delta) => {
    let completed = false;
    set((state) => {
      const draft = { ...state } as GameStore;
      const before = draft.activeResearch?.id ?? null;
      schoolTickPure(draft, delta);
      completed = before !== null && draft.activeResearch === null;
      return draft;
    });
    // Fire achievement evaluation only if a research just completed.
    if (completed) get().evaluateAchievements();
  },
```

`src/store/workshopSlice.ts`: in `performCraft`, replace the allowlist return with `return ok ? draft : {};`, which keeps the `if (!ok) return {};` semantics. In `workshopTick`:

```ts
  workshopTick: (deltaSeconds) => {
    if (deltaSeconds <= 0) return;
    let crafted = false;
    set((state) => {
      const before = state.statsRun.workshopItemsCrafted;
      const draft = { ...state } as GameStore;
      workshopTickPure(draft, deltaSeconds);
      crafted = draft.statsRun.workshopItemsCrafted !== before;
      return draft;
    });
    if (crafted) get().evaluateAchievements();
  },
```

`src/store/canvasSlice.ts`: import `armMuseBurstOnMilestonePure` from `@/core/museBurstPure`. Drop the `crossedSaleMilestone` / `MUSE_BURST_*` / `hasCapability` imports if nothing else in the file uses them. Then:

```ts
  canvasTick: (deltaSeconds, opts) => {
    if (deltaSeconds <= 0) return;
    let fired = false;
    set((state) => {
      const draft = { ...state } as GameStore;
      const soldBefore = draft.statsRun.canvasesSold;
      canvasTickPure(draft, deltaSeconds, opts);
      armMuseBurstOnMilestonePure(draft, soldBefore);
      fired = draft.statsRun.canvasesSold !== soldBefore;
      return draft;
    });
    if (fired) get().evaluateAchievements();
  },
```

Also replace the stale `canvasTick` JSDoc in `CanvasSlice`; the "One-sale-per-tick rule…" text is false. New text: "Canvas-only advance used by click-to-paint (`{ playerOnly: true }`) and tests. The frame tick does NOT call this — it runs `tickAllPure`. No-op on `delta <= 0`."

- [ ] **Step 9: Point the catch-up at the shared step.** In `src/systems/catchup.ts`, replace the five tick imports with `import { tickAllPure } from "@/core/tickAllPure";`, and replace the five calls inside the loop with:

```ts
      tickAllPure(draft, step);
```

Achievements are still evaluated once after the commit, as today; the catch-up ignores the signals.

- [ ] **Step 10: Fix the stale header in `src/core/tickLoop.ts`.** Two claims there are false: "v1 explicitly has NO offline catch-up" and "The 24h F-style hybrid catch-up arrives in v2.0". Replace them with: "When paused, no ticking. On resume `_last` resets to `now` (first frame delta ≈ 0); the elapsed hidden time is replayed separately by the uncapped catch-up in `src/systems/catchup.ts`."

- [ ] **Step 11: Rewrite and extend `tests/store/tickAll.test.ts`.**
  - **Delete** the test "tickAll calls treeTick BEFORE canvasTick", the `originalTicks` capture, and the `afterEach` that restores it. Step 2 now pins the order at the pure level.
  - **Keep** the other three existing tests unchanged.
  - **Add** the tests below. Import `vi`, `setSeed` from `@/core/rng`, `cloneGameState`, `tickAllPure`, and `applyRichState, FIXTURE_WORKER_IDS`.

```ts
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
```

- [ ] **Step 12: Add the catch-up Muse regression** to `tests/systems/catchup.test.ts`, following that file's existing setup and teardown patterns:

```ts
  it("arms Muse Burst during offline catch-up when a 100-sale milestone is crossed", async () => {
    applyRichState(); // muse_burst owned, run at 99 sales, fast painters
    await runCatchupSimulation(20, () => {});
    const s = useGameStore.getState();
    expect(s.statsRun.canvasesSold).toBeGreaterThanOrEqual(100);
    expect(s.museBurstTimer).toBeGreaterThan(0); // was never armed offline before
  });
```

- [ ] **Step 13: Run the touched suites, then the full gate.**
  - Touched suites: `npx vitest run tests/core/tickAllPure.test.ts tests/store/tickAll.test.ts tests/systems/catchup.test.ts tests/store/museBurst.integration.test.ts tests/store/canvasSlice.test.ts tests/store/canvasSlice.multipainter.test.ts tests/store/treeSlice.test.ts tests/store/skillTreeSlice.test.ts tests/store/workshopSlice.test.ts tests/store/schoolSlice.test.ts`.
  - Full gate: `npm run lint`, `npx tsc -b`, then the full `npx vitest run`.
  - Expected: all green.
  - If something else breaks, check whether it relied on the old per-slice commit or on achievements being evaluated mid-frame. Fix the cause. Update a test only when its assertion encoded the removed allowlist mechanics, and justify each such change in the commit body.

- [ ] **Step 14: Commit.**

```bash
git add src/core/tickAllPure.ts src/core/museBurstPure.ts src/store/index.ts src/store/canvasSlice.ts src/store/treeSlice.ts src/store/skillTreeSlice.ts src/store/workshopSlice.ts src/store/schoolSlice.ts src/systems/catchup.ts src/core/tickLoop.ts tests/core/tickAllPure.test.ts tests/_fixtures/richGameState.ts tests/store/tickAll.test.ts tests/systems/catchup.test.ts
git commit -m "refactor(engine): one shared single-draft tick for live play and catch-up (F2)" -m "tickAllPure runs every subsystem against one draft; the live tickAll commits it in a single set() and the catch-up replays the same function. Slice tick actions commit the whole draft — no hand-maintained field allowlists remain. The Muse Burst milestone arming moved out of the canvasTick action into museBurstPure, so catch-up now arms the buff too." -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Lp44gA7X433Qvdj8JgRxCV"
```

---

### Task 2: Step-invariant, lossless canvas scheduler (F1)

**Files:**
- Modify: `src/core/canvasTickPure.ts`, the scheduler core (roughly lines 20-210)
- Create: `tests/core/canvasTickPure.stepInvariance.test.ts`
- Must stay green, unchanged:
  - `tests/core/canvasTickPure.equivalence.test.ts`. Its frozen golden master `FROZEN_SOLO_600_AT_0_1` is the RNG-call-order gate. Do **not** edit it.
  - All other `tests/core/canvasTickPure.*.test.ts` and `tests/store/canvasSlice*.test.ts`.

**Interfaces:**
- Produces: `export const US_PER_S = 1_000_000` and `export const MAX_STROKES_PER_CALL = 5_000_000` from `@/core/canvasTickPure`. The signature `canvasTickPure(draft, deltaSeconds, opts?): void` is unchanged in this task.
- Removes: `MAX_SALES_PER_TICK`, `MAX_STROKES_PER_TICK`, `TIME_EPSILON`.

- [ ] **Step 1: Write the failing tests** in `tests/core/canvasTickPure.stepInvariance.test.ts`.

```ts
import { describe, it, expect } from "vitest";
import { canvasTickPure, MAX_STROKES_PER_CALL } from "@/core/canvasTickPure";
import { setSeed } from "@/core/rng";
import { big } from "@/core/bigNumber";
import { createWorker } from "@/store/officeSlice";
import type { DraftState } from "@/core/pureMutations";

function draft(roster: DraftState["roster"], overrides: Partial<DraftState> = {}): DraftState {
  return {
    canvasProgress: 0, canvasTier: 2,
    sellPriceLevel: 5, speedLevel: 3, critLevel: 30, comboLevel: 8,
    comboChain: 0, critChunks: {}, painterClocks: {}, lastSale: null,
    gold: big(0), lifetimeGold: big(0),
    equipped: {} as DraftState["equipped"],
    purchasedNodes: {} as DraftState["purchasedNodes"],
    roster,
    completedResearches: {} as DraftState["completedResearches"],
    completedAchievements: {} as DraftState["completedAchievements"],
    workshopLevel: 1,
    statsRun: {
      canvasesSold: 0, critsLanded: 0, goldEarned: big(0),
      currentCritStreak: 0, maxCritStreak: 0, maxComboChain: 0,
    } as DraftState["statsRun"],
    statsLifetime: { canvasesSold: 0, critsLanded: 0, maxComboChain: 0 } as DraftState["statsLifetime"],
    ...overrides,
  } as DraftState;
}

function workers(speeds: number[]): DraftState["roster"] {
  return speeds.map((speed, i) => {
    const w = createWorker();
    return {
      ...w,
      id: `w${i}`,
      stats: { ...w.stats, speed, critChance: 0.2, strokesPerCrit: 2, comboChance: 0.5 },
    };
  });
}

/** Run `total` seconds in `step`-sized ticks from a fixed seed; snapshot everything observable. */
function run(speeds: number[], total: number, step: number, overrides: Partial<DraftState> = {}) {
  setSeed(12345);
  const d = draft(workers(speeds), overrides);
  let t = 0;
  while (t < total) {
    const s = Math.min(step, total - t);
    canvasTickPure(d, s);
    t += s;
  }
  return {
    gold: d.gold.toString(),
    sales: d.statsRun.canvasesSold,
    crits: d.statsRun.critsLanded,
    maxCombo: d.statsRun.maxComboChain,
    maxCritStreak: d.statsRun.maxCritStreak,
    canvasProgress: d.canvasProgress,
    comboChain: d.comboChain,
    workerStrokes: d.roster.map((w) => w.strokesThisRun),
    clocks: Object.fromEntries(
      Object.entries(d.painterClocks).map(([k, v]) => [k, Math.round(v * 1e6)]),
    ),
  };
}

describe("canvasTickPure — multi-painter step-size invariance (catch-up == live)", () => {
  const configs: number[][] = [[2], [1, 2, 4], [1.3, 2.7, 3.1], [1.1, 1.7, 2.3, 3.9]];
  for (const speeds of configs) {
    it(`workers ${JSON.stringify(speeds)}: 0.1s, 1s, 10s and 60s steps over 600s agree exactly`, () => {
      const ref = run(speeds, 600, 0.1);
      expect(run(speeds, 600, 1)).toEqual(ref);
      expect(run(speeds, 600, 10)).toEqual(ref);
      expect(run(speeds, 600, 60)).toEqual(ref);
    });
  }
});

describe("canvasTickPure — no throughput loss at large steps", () => {
  it("very fast painters sell the same canvases at 16ms, 1s and 60s steps", () => {
    const fast = [500, 500, 500];
    const ref = run(fast, 120, 0.016);
    expect(ref.sales).toBeGreaterThan(2000); // well past the old 1000-sales-per-tick clip at 60s
    expect(run(fast, 120, 1)).toEqual(ref);
    expect(run(fast, 120, 60)).toEqual(ref);
  });
});

describe("canvasTickPure — pathological-state safety valve", () => {
  it("clips at MAX_STROKES_PER_CALL with consistent clocks instead of hanging", () => {
    // A worker at speed 1e9 has a ~5ns interval → floored to 1µs → 10M strokes in 10s.
    // Tier 12 (20480 chunks/canvas) keeps sales rare so the test stays fast.
    const w = createWorker();
    const broken = { ...w, id: "broken", stats: { ...w.stats, speed: 1e9, critChance: 0 } };
    setSeed(1);
    const d = draft([broken], { canvasTier: 12, critLevel: 0, comboLevel: 0 });
    canvasTickPure(d, 10);
    const strokes = d.roster[0]!.strokesThisRun;
    expect(strokes).toBeLessThanOrEqual(MAX_STROKES_PER_CALL);
    expect(strokes).toBeGreaterThan(MAX_STROKES_PER_CALL - 10); // the player strokes a couple of times too
    // Clocks are consistent: nobody carries a backlog of banked strokes.
    expect(d.painterClocks.broken).toBeGreaterThanOrEqual(0);
    expect(d.painterClocks.broken).toBeLessThanOrEqual(1e-6);
  }, 30_000);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/core/canvasTickPure.stepInvariance.test.ts`. Expected FAIL on HEAD:
  - The multi-painter configs disagree across step sizes: `[2]` gives `crits 110` at 0.1 s and `98` at 1 s.
  - The fast case sells 2000 canvases at 60 s steps against 2473 at 1 s steps.
  - `MAX_STROKES_PER_CALL` is not exported.

- [ ] **Step 3: Rewrite the scheduler** in `src/core/canvasTickPure.ts`. Keep **all** of the stroke, crit, combo, sale, stats, freelancer, research-acceleration and `lastSale` logic exactly as it is. Only the time bookkeeping and the caps change.

Replace the constants block (`MAX_SALES_PER_TICK`, `MAX_STROKES_PER_TICK`) with:

```ts
/**
 * The scheduler runs on an INTEGER MICROSECOND clock. Integer arithmetic is
 * exact, so the order in which painters stroke — and therefore every RNG draw —
 * depends only on the total simulated time, never on how that time was split
 * into ticks. That is what lets the catch-up (10s/60s steps) reproduce live
 * play (~16ms frames) stroke for stroke. `painterClocks` stays in seconds
 * (UI-facing); each call converts in and out exactly.
 */
export const US_PER_S = 1_000_000;

/**
 * Pathological-state safety valve: the most strokes one call simulates.
 * Realistic play is orders of magnitude below it (reaching it at a 60s catch-up
 * step takes ~83k strokes/s). If it is ever hit, simulated time is CLIPPED at
 * the last processed stroke — clocks stay consistent, the rest of the window is
 * dropped — so a broken speed multiplier cannot hang the boot catch-up.
 */
export const MAX_STROKES_PER_CALL = 5_000_000;

const secondsToUs = (s: number): number => Math.round(s * US_PER_S);
/**
 * Stroke interval in whole µs: floored (with float-noise tolerance) so a stroke
 * that lands exactly on a window's end still fires, never below 1µs.
 */
const intervalToUs = (s: number): number => Math.max(1, Math.floor(s * US_PER_S + 1e-6));
```

In `interface Painter`, replace `interval: number` with `intervalUs: number`, and add `nextUs: number`, documented as "Absolute µs (relative to this call's window start) of this painter's next stroke".

Build the painters from `prevClocks`, which must be defined **before** the painter list:

```ts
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
```

Build the player with `painter(PLAYER_ID, true, playerInterval, getCritChance(draft), getCritChunks(draft), getComboBaseChance(draft))`, and each worker with `painter(w.id, false, interval, eff.critChance, eff.strokesPerCrit, eff.comboChance)`. Keep the existing `interval <= 0` skips. Right after the `deltaSeconds <= 0` guard, add:

```ts
  const budgetUs = secondsToUs(deltaSeconds);
  if (budgetUs <= 0) return;
```

Then:
- Delete `const clocks…` and `for (const p of painters) clocks[p.id] = …`.
- Delete `let budget`, `let sales` and `TIME_EPSILON`.
- In `onChunkComplete`, delete `sales += 1;` and keep `salesThisTick += 1;`.

Replace the `while` header and the scheduling prologue with:

```ts
  let nowUs = 0;          // µs of the stroke being resolved, relative to the window start
  let strokes = 0;
  let clipped = false;
  for (;;) {
    // The painter whose next stroke comes soonest. Tie-break: player first,
    // then roster order (strict `<`) — exact integers make ties exact.
    let chosen = painters[0]!;
    for (let i = 1; i < painters.length; i++) {
      const p = painters[i]!;
      if (p.nextUs < chosen.nextUs) chosen = p;
    }
    if (chosen.nextUs > budgetUs) break;          // nothing else lands in this window
    if (strokes >= MAX_STROKES_PER_CALL) { clipped = true; break; }
    nowUs = chosen.nextUs;
    chosen.nextUs += chosen.intervalUs;
    strokes += 1;
```

…followed by the **unchanged** stroke body, from `const completedChunkIndex = progress;` through the end of the crit/non-crit branches. The single edit inside it: the crit-bonus loop header becomes `while (bonusLeft > 0) {`, because a crit's bonus chunks are no longer truncated.

After the loop, before the existing post-loop code, rebuild the clocks:

```ts
  if (clipped && import.meta.env.DEV) {
    console.warn(`[canvasTickPure] clipped at ${MAX_STROKES_PER_CALL} strokes — check speed multipliers`);
  }
  // Seconds since each painter's last stroke, at the window end (or at the clip point).
  const endUs = clipped ? nowUs : budgetUs;
  const clocks: Record<string, number> = {};
  for (const p of painters) clocks[p.id] = (endUs - (p.nextUs - p.intervalUs)) / US_PER_S;
```

The existing `draft.painterClocks = opts?.playerOnly ? { ...prevClocks, ...clocks } : clocks;` line stays.

Update the function's JSDoc paragraph about the event loop to describe the integer-µs clock and the valve. Delete the old comment block about `TIME_EPSILON` and "Terminate on the EVENT, not on `budget > 0`". Carry its still-true point into the new loop comment: simultaneous strokes at the window end all fire, because the test is `> budgetUs`.

- [ ] **Step 4: Run** `npx vitest run tests/core/canvasTickPure.stepInvariance.test.ts tests/core/canvasTickPure.equivalence.test.ts`. Expected: PASS.

  **If `FROZEN_SOLO_600_AT_0_1` fails, STOP.** The solo stroke order must not change. Find the cause (most likely a stroke landing within a few µs of the 600 s end, or an RNG call accidentally reordered) and report it. Do not edit the golden numbers.

- [ ] **Step 5: Run every canvas and store suite, then the gate.**
  - Suites: `npx vitest run tests/core/canvasTickPure tests/store/canvasSlice tests/store/tickAll.test.ts tests/store/museBurst.integration.test.ts tests/components/painting tests/systems`
  - Gate: `npm run lint`, `npx tsc -b`, then the full `npx vitest run`.
  - Expected: all green.
  - A test that asserts an exact float clock may need `toBeCloseTo`, since clocks are now multiples of 1 µs. That is the only acceptable kind of adjustment.

- [ ] **Step 6: Commit.**

```bash
git add src/core/canvasTickPure.ts tests/core/canvasTickPure.stepInvariance.test.ts
git commit -m "fix(canvas): step-invariant integer-µs scheduler, no per-tick sales clip (F1)" -m "The multi-painter scheduler now runs on an exact integer-microsecond clock, so stroke order and RNG draws depend only on total simulated time: catch-up at 10s/60s steps reproduces live play stroke for stroke (gold, crits, combo, per-worker strokes). MAX_SALES_PER_TICK is gone — it silently discarded the rest of a step (2000 vs 2473 sales in a 120s probe). A 5M-strokes-per-call valve remains for pathological states only, and clips time consistently instead of dropping budget." -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Lp44gA7X433Qvdj8JgRxCV"
```

---

### Task 3: Muse Burst offline, exactly as online

**Files:**
- Modify:
  - `src/core/multipliers.ts:80-97`
  - `src/core/treeTickPure.ts`
  - `src/core/canvasTickPure.ts`: return value and arm offsets
  - `src/core/museBurstPure.ts`: replace the Task 1 helper
  - `src/core/tickAllPure.ts`
  - `src/store/canvasSlice.ts`: `canvasTick`
  - `src/core/skillTreeTickPure.ts`: drop the countdown
  - `src/store/skillTreeSlice.ts`: the `museBurstTimer` JSDoc only
- Create: `tests/core/museBurstPure.test.ts`
- Modify tests:
  - `tests/core/skillTreeTickPure.test.ts`: move the two countdown tests out
  - `tests/core/tickAllPure.test.ts`: the order now includes `museBurst`

**Interfaces:**
- Consumes: `US_PER_S` (Task 2), `tickAllPure` (Task 1).
- Produces: `getInspiMultiplierBase(state): number` from `@/core/multipliers`. It is the inspiration multiplier **without** Muse Burst; `getInspiMultiplier = base × (7 while the buff is active)`.
- Produces: `interface CanvasTickResult { museBurstArmsSeconds: number[] }`. `canvasTickPure(...)` now **returns** it.
- Produces: `museBurstTickPure(draft: DraftState, elapsedSeconds: number, armOffsetsSeconds: ReadonlyArray<number>): void` from `@/core/museBurstPure`.
- Removes: `armMuseBurstOnMilestonePure`.

**Design (read before coding).** `museBurstTimer` means "buff seconds remaining *now*". For one window of `E` seconds:
1. The tree tick accrues inspiration at the **unboosted** rate.
2. If the player owns `muse_burst_buff`, the canvas tick reports, for each sale that lands on a multiple of 100 run sales, its offset `s` in seconds from the window start.
3. `museBurstTickPure` credits `inspiPerSec(producingParts, base × (7 − 1)) × covered`. Here `covered` is the measure of the union of `[0, timerAtStart]` and every `[s, s + 42]`, each clipped to `[0, E]`.
4. It then sets `timer = max(0, max(timerAtStart, lastArm + 42) − E)`.

A union of intervals splits exactly at any window boundary, so every split of the same time credits the same total boost. An instantaneous action (click-to-paint) calls it with `E = 0` and its arms at `0`: the timer re-arms to 42 and nothing is credited. Tree auto-growth keeps reading the **boosted** rate through `canGrowSapling` → `getTreeInspiPerSec`, which this task leaves unchanged, so a buff can still unlock the next tree tier as it does today.

- [ ] **Step 1: Write the failing tests** in `tests/core/museBurstPure.test.ts`.

```ts
import { describe, it, expect, beforeEach } from "vitest";
import { useGameStore } from "@/store";
import { big } from "@/core/bigNumber";
import { inspiPerSec } from "@/core/balance";
import { getInspiMultiplierBase } from "@/core/multipliers";
import { getProducingParts } from "@/store/treeSlice";
import { museBurstTickPure } from "@/core/museBurstPure";
import { MUSE_BURST_DURATION_S, MUSE_BURST_INSPI_MULT } from "@/core/skillTreeTickPure";
import { setSeed } from "@/core/rng";
import { tickAllPure } from "@/core/tickAllPure";
import { cloneGameState } from "@/systems/catchupClone";
import { createWorker } from "@/store/officeSlice";
import type { DraftState } from "@/core/pureMutations";

/** A draft whose tree produces 0.5 inspi/s (u1 @ 5), Muse Burst owned. */
function museDraft(timer: number): DraftState {
  const s = useGameStore.getState();
  s.resetRunCurrencies();
  s.resetTree();
  useGameStore.setState({
    partLevels: { ...useGameStore.getState().partLevels, u1: 5 },
    currentStage: 0,
    purchasedNodes: { muse_burst: 1 },
    museBurstTimer: timer,
    inspiration: big(0),
  });
  return cloneGameState(useGameStore.getState());
}

/** Inspiration credited per covered second (the boost on top of the base rate). */
function extraPerSecond(d: DraftState): number {
  return inspiPerSec(getProducingParts(d), getInspiMultiplierBase(d) * (MUSE_BURST_INSPI_MULT - 1)).toNumber();
}

describe("museBurstTickPure", () => {
  beforeEach(() => useGameStore.setState({ museBurstTimer: 0 }));

  it("counts down and credits the boost while the buff runs (no new arm)", () => {
    const d = museDraft(42);
    museBurstTickPure(d, 1, []);
    expect(d.museBurstTimer).toBe(41);
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 1, 9);
  });

  it("floors the timer at 0 and credits only the seconds actually covered", () => {
    const d = museDraft(0.5);
    museBurstTickPure(d, 1, []);
    expect(d.museBurstTimer).toBe(0);
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 0.5, 9);
  });

  it("an arm mid-window covers [arm, end] and leaves the true remainder", () => {
    const d = museDraft(0);
    museBurstTickPure(d, 60, [30]);
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 30, 9);
    expect(d.museBurstTimer).toBeCloseTo(MUSE_BURST_DURATION_S - 30, 9); // 12s left
  });

  it("overlapping windows count once (union), re-arm extends from the last arm", () => {
    const d = museDraft(10);
    museBurstTickPure(d, 60, [5, 40]); // [0,10] ∪ [5,47] ∪ [40,82]→[40,60] = [0,60]
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 60, 9);
    expect(d.museBurstTimer).toBeCloseTo(40 + MUSE_BURST_DURATION_S - 60, 9); // 22s
  });

  it("disjoint windows add up", () => {
    const d = museDraft(0);
    museBurstTickPure(d, 200, [0, 100]); // [0,42] + [100,142]
    expect(d.inspiration.toNumber()).toBeCloseTo(extraPerSecond(d) * 84, 9);
    expect(d.museBurstTimer).toBe(0);
  });

  it("an instantaneous arm (click-to-paint: elapsed 0) sets the full duration and credits nothing", () => {
    const d = museDraft(3);
    museBurstTickPure(d, 0, [0]);
    expect(d.museBurstTimer).toBe(MUSE_BURST_DURATION_S);
    expect(d.inspiration.toNumber()).toBe(0);
  });

  it("does not touch an inactive buff (no write, legacy undefined preserved)", () => {
    const d = museDraft(0);
    (d as { museBurstTimer?: number }).museBurstTimer = undefined;
    museBurstTickPure(d, 5, []);
    expect((d as { museBurstTimer?: number }).museBurstTimer).toBeUndefined();
    expect(d.inspiration.toNumber()).toBe(0);
  });
});

describe("Muse Burst through tickAllPure — step-size invariant", () => {
  function run(step: number) {
    museDraft(0); // tree u1@5 (0.5/s; ×7 = 3.5/s < 5/s tier-2 unlock → no growth)
    const roster = [3, 4, 5].map((speed, i) => {
      const w = createWorker();
      return { ...w, id: `m${i}`, stats: { ...w.stats, speed, critChance: 0, comboChance: 0 } };
    });
    useGameStore.setState({ roster, painterClocks: {}, canvasTier: 1, canvasProgress: 0 });
    useGameStore.getState().patchRunStats({ canvasesSold: 0 });
    setSeed(777);
    const d = cloneGameState(useGameStore.getState());
    let t = 0;
    while (t < 1200) {
      const s = Math.min(step, 1200 - t);
      tickAllPure(d, s);
      t += s;
    }
    return d;
  }

  it("0.1s, 1s, 10s and 60s steps give the same sales, inspiration and timer", () => {
    const ref = run(0.1);
    expect(ref.statsRun.canvasesSold).toBeGreaterThanOrEqual(200); // ≥2 Muse arms happened
    for (const step of [1, 10, 60]) {
      const d = run(step);
      expect(d.statsRun.canvasesSold).toBe(ref.statsRun.canvasesSold);
      expect(d.inspiration.toNumber() / ref.inspiration.toNumber()).toBeCloseTo(1, 9);
      expect(d.museBurstTimer).toBeCloseTo(ref.museBurstTimer, 9);
    }
  });
});
```

- [ ] **Step 2: Run** `npx vitest run tests/core/museBurstPure.test.ts`. Expected: FAIL, because `museBurstTickPure` and `getInspiMultiplierBase` are not exported.

- [ ] **Step 3: Split the multiplier** in `src/core/multipliers.ts`. Move everything from the existing `getInspiMultiplier` body except the Muse factor into:

```ts
/**
 * Inspiration multiplier WITHOUT the Muse Burst buff. The tree tick accrues at
 * this rate; museBurstTickPure credits the ×7 boost for exactly the seconds the
 * buff covered.
 */
export const getInspiMultiplierBase = (state: Pick<GameStore, "purchasedNodes" | "completedResearches" | "completedAchievements" | "partLevels" | "equipped">): number => {
  // …the existing zion / enlightenment / bonus computation, unchanged…
  return 1 + bonus;
};

export const getInspiMultiplier = (state: Pick<GameStore, "purchasedNodes" | "completedResearches" | "completedAchievements" | "partLevels" | "museBurstTimer" | "equipped">): number =>
  getInspiMultiplierBase(state) * ((state.museBurstTimer ?? 0) > 0 ? MUSE_BURST_INSPI_MULT : 1);
```

Keep the existing JSDoc on `getInspiMultiplier`. The ×7 tests in `multipliers.test.ts` must stay green without changes.

- [ ] **Step 4: Make the tree accrue unboosted.** In `src/core/treeTickPure.ts`, import `getInspiMultiplierBase` instead of `getInspiMultiplier` and use it for `multiplier`. Add this comment: "Unboosted: museBurstTickPure credits the Muse Burst boost for exactly the seconds it covered. Auto-growth below still reads the boosted rate via canGrowSapling."

- [ ] **Step 5: Report arm offsets from the canvas.** In `src/core/canvasTickPure.ts`:
  - Import `MUSE_BURST_SALE_INTERVAL` from `@/core/skillTreeTickPure`.
  - Export the result type:
    ```ts
    /** What the canvas tick reports to its caller. */
    export interface CanvasTickResult {
      /**
       * Offsets (seconds from this call's window start, ascending, ≥ 0) of each
       * sale that completed a multiple of MUSE_BURST_SALE_INTERVAL run sales —
       * only when the player owns `muse_burst_buff`. Fed to museBurstTickPure.
       */
      museBurstArmsSeconds: number[];
    }
    ```
  - Change the return type to `CanvasTickResult`. Every early `return;` becomes `return { museBurstArmsSeconds: [] };`.
  - Before the loop, add `const soldBefore = draft.statsRun.canvasesSold;`, `const museOwned = hasCapability(draft, "muse_burst_buff");` and `const museArms: number[] = [];`.
  - In `onChunkComplete`, right after `salesThisTick += 1;`, add:
    ```ts
        if (museOwned && (soldBefore + salesThisTick) % MUSE_BURST_SALE_INTERVAL === 0) {
          museArms.push(Math.max(0, nowUs) / US_PER_S);
        }
    ```
    `nowUs` must be declared before `onChunkComplete` is called. Move its `let` above the closure if needed.
  - End the function with `return { museBurstArmsSeconds: museArms };`.

- [ ] **Step 6: Give Muse Burst one owner.** Replace the entire content of `src/core/museBurstPure.ts` with:

```ts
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
```

- [ ] **Step 7: Wire it.** In `src/core/tickAllPure.ts`, import `museBurstTickPure`, drop `armMuseBurstOnMilestonePure`, and use:

```ts
  treeTickPure(draft, deltaSeconds);
  const canvas = canvasTickPure(draft, deltaSeconds);
  museBurstTickPure(draft, deltaSeconds, canvas.museBurstArmsSeconds);
  skillTreeTickPure(draft, deltaSeconds);
  workshopTickPure(draft, deltaSeconds);
  schoolTickPure(draft, deltaSeconds);
```

Update the order sentence in its JSDoc to "tree → canvas → museBurst → skillTree → workshop → school".

In `src/store/canvasSlice.ts` `canvasTick`:

```ts
      const result = canvasTickPure(draft, deltaSeconds, opts);
      // canvasTick is a canvas-only advance (click-to-paint, tests): it does not
      // move the buff clock — the frame tick owns that. Any arm is "now".
      museBurstTickPure(draft, 0, result.museBurstArmsSeconds.map(() => 0));
```

Drop the `soldBefore` arming call there, and keep the `fired` computation.

- [ ] **Step 8: Remove the countdown from `skillTreeTickPure`.**
  - In `src/core/skillTreeTickPure.ts`, delete the `if ((draft.museBurstTimer ?? 0) > 0) { … }` block and its comment. Keep the Muse constants and `crossedSaleMilestone` exported; other modules still import them.
  - In `tests/core/skillTreeTickPure.test.ts`, delete the two countdown tests ("decrements museBurstTimer by delta…" and "floors museBurstTimer at 0"). `museBurstPure.test.ts` now covers both.
  - Update the `museBurstTimer` JSDoc in `src/store/skillTreeSlice.ts`. It is armed and counted down by `museBurstTickPure`, it means remaining seconds, and it is persisted: the old "Transient — excluded from persistence" wording has been false since `df59430`.

- [ ] **Step 9: Update the order test** in `tests/core/tickAllPure.test.ts`. Add `import * as museMod from "@/core/museBurstPure";`, add `museBurst: vi.spyOn(museMod, "museBurstTickPure")` to `spies`, and expect `["tree", "canvas", "museBurst", "skillTree", "workshop", "school"]`.

- [ ] **Step 10: Run the touched suites, then the gate.**
  - Suites: `npx vitest run tests/core/museBurstPure.test.ts tests/core/tickAllPure.test.ts tests/core/skillTreeTickPure.test.ts tests/core/treeTickPure.test.ts tests/core/multipliers.test.ts tests/store/museBurst.integration.test.ts tests/store/tickAll.test.ts tests/systems/catchup.test.ts tests/store/persistence-integration.test.ts tests/components/shell/MuseBurstBuff.test.tsx`
  - Gate: `npm run lint`, `npx tsc -b`, then the full `npx vitest run`.
  - Expected: all green.

- [ ] **Step 11: Commit.**

```bash
git add src/core/multipliers.ts src/core/treeTickPure.ts src/core/canvasTickPure.ts src/core/museBurstPure.ts src/core/tickAllPure.ts src/store/canvasSlice.ts src/core/skillTreeTickPure.ts src/store/skillTreeSlice.ts tests/core/museBurstPure.test.ts tests/core/skillTreeTickPure.test.ts tests/core/tickAllPure.test.ts
git commit -m "fix(muse-burst): trigger offline and credit the boost for exactly the covered seconds" -m "Muse Burst never fired during catch-up (its trigger lived in the canvasTick slice action). museBurstTickPure now owns the buff: the canvas reports the offset of each 100th sale, the tree accrues the unboosted rate, and the boost is credited for the union of buff windows inside each tick — so live frames and 60s catch-up steps credit the same total." -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Lp44gA7X433Qvdj8JgRxCV"
```

---

### Task 4: Constellation graph from the runtime table (§1)

**Files:**
- Modify:
  - `src/components/constellation/nodeLayout.ts`
  - `src/config/skillTreeNodes.ts`: header comment
  - `tests/config/skillClusters.test.ts`: re-document the agreement test and keep its assertions
- Test: `tests/components/constellation/nodeLayout.test.ts` (extend)

**Interfaces:**
- Produces, from `@/components/constellation/nodeLayout`:
  - `buildConstellationLayout(runtimeNodes, designNodes, clusters): { positions: Record<string, Point>; edges: ReadonlyArray<{ from: SkillNodeId; to: SkillNodeId }> }`
  - `interface DesignPositionNode { readonly id: string; readonly position?: { x: number; y: number } | null }`
- `NODE_POSITIONS`, `EDGES`, `VIEWBOX` and `CLUSTER_REGIONS` keep their names and types.

- [ ] **Step 1: Capture today's output for a one-time equivalence check.** This check is not committed. Create `tests/_probe/layoutSnapshot.test.ts`:

```ts
import { it } from "vitest";
import { writeFileSync } from "node:fs";
import { NODE_POSITIONS, EDGES } from "@/components/constellation/nodeLayout";
it("snapshot", () => {
  writeFileSync(process.env.LAYOUT_SNAPSHOT_OUT!, JSON.stringify({
    positions: NODE_POSITIONS,
    edges: EDGES.map((e) => `${e.from}->${e.to}`).sort(),
  }));
});
```

Run (bash) `LAYOUT_SNAPSHOT_OUT="$TMPDIR/layout-before.json" npx vitest run tests/_probe/layoutSnapshot.test.ts`. If `$TMPDIR` is unset on Windows, use any absolute scratch path outside the repo.

- [ ] **Step 2: Write the failing tests.** Append to `tests/components/constellation/nodeLayout.test.ts`:

```ts
import { buildConstellationLayout } from "@/components/constellation/nodeLayout";
import { SKILL_CLUSTERS } from "@/config/skillClusters";

describe("buildConstellationLayout — graph from the runtime table, positions from the designer file", () => {
  const runtime = [
    { id: "root", clusterId: "inspiration", parentIds: [] as string[] },
    { id: "child", clusterId: "inspiration", parentIds: ["root"] },
    { id: "unplaced", clusterId: "inspiration", parentIds: ["root"] },
  ];
  const design = [
    { id: "root", position: { x: 111, y: 222 } },
    { id: "child", position: { x: 333, y: 444 } },
    // A JSON-only node (saved in the designer, not wired yet) and a JSON-only edge source.
    { id: "draft_only", position: { x: 9, y: 9 } },
  ];

  it("renders exactly the runtime nodes — designer-only nodes are ignored", () => {
    const { positions } = buildConstellationLayout(runtime, design, SKILL_CLUSTERS);
    expect(Object.keys(positions).sort()).toEqual(["child", "root", "unplaced"]);
  });

  it("uses authored positions verbatim and computes a fallback for unplaced nodes", () => {
    const { positions } = buildConstellationLayout(runtime, design, SKILL_CLUSTERS);
    expect(positions.root).toEqual({ x: 111, y: 222 });
    expect(positions.child).toEqual({ x: 333, y: 444 });
    expect(Number.isFinite(positions.unplaced!.x)).toBe(true);
    expect(Number.isFinite(positions.unplaced!.y)).toBe(true);
  });

  it("draws the runtime parent edges, never the designer's", () => {
    const { edges } = buildConstellationLayout(runtime, design, SKILL_CLUSTERS);
    expect(edges.map((e) => `${e.from}->${e.to}`).sort()).toEqual(["root->child", "root->unplaced"]);
  });
});

describe("nodeLayout — live tables", () => {
  it("NODE_POSITIONS covers exactly the SKILL_NODES ids", () => {
    expect(Object.keys(NODE_POSITIONS).sort()).toEqual(SKILL_NODES.map((n) => n.id).sort());
  });

  it("EDGES are exactly the SKILL_NODES parent edges", () => {
    const expected = SKILL_NODES.flatMap((n) => n.parentIds.map((p) => `${p}->${n.id}`)).sort();
    expect(EDGES.map((e) => `${e.from}->${e.to}`).sort()).toEqual(expected);
  });
});
```

`NODE_POSITIONS`, `EDGES` and `SKILL_NODES` are already imported at the top of the file.

- [ ] **Step 3: Run** `npx vitest run tests/components/constellation/nodeLayout.test.ts`. Expected: FAIL, because `buildConstellationLayout` is not exported.

- [ ] **Step 4: Implement it** in `src/components/constellation/nodeLayout.ts`. Keep `Point`, `EdgeFrom`, `VIEWBOX`, `ClusterRegion` and `CLUSTER_REGIONS` as they are. Replace the `designNodes` / `NODE_POSITIONS` / `EDGES` parts with:

```ts
import design from "@/config/skillTreeDesign.json";
import {
  computeClusterLayout,
  constellationViewbox,
  paddedRegion,
  type LayoutCluster,
  type LayoutNode,
} from "@/core/clusterLayout";
import { SKILL_CLUSTERS, type SkillClusterConfig } from "@/config/skillClusters";
import { SKILL_NODES, type SkillNodeConfig, type SkillNodeId } from "@/config/skillTreeNodes";

/** The only thing the runtime reads from the designer file: where each star sits. */
export interface DesignPositionNode {
  readonly id: string;
  readonly position?: { x: number; y: number } | null;
}

/**
 * The constellation's GRAPH — which stars exist, their cluster, their parent
 * edges — comes from the runtime table (`SKILL_NODES`, the same data the game
 * logic buys against). The designer file contributes star POSITIONS only, so a
 * designer save can move a star but can never make the drawn graph disagree
 * with what is purchasable. Designer-only nodes are ignored until wired.
 * Exported for tests.
 */
export function buildConstellationLayout(
  runtimeNodes: ReadonlyArray<Pick<SkillNodeConfig, "id" | "clusterId" | "parentIds">>,
  designNodes: ReadonlyArray<DesignPositionNode>,
  clusters: ReadonlyArray<LayoutCluster>,
): { positions: Record<string, Point>; edges: ReadonlyArray<{ from: SkillNodeId; to: SkillNodeId }> } {
  const authored = new Map<string, { x: number; y: number }>();
  for (const d of designNodes) if (d.position) authored.set(d.id, d.position);
  const layoutNodes: LayoutNode[] = runtimeNodes.map((n) => ({
    id: n.id,
    clusterId: n.clusterId,
    parentIds: n.parentIds,
    position: authored.get(n.id) ?? null,
  }));
  return {
    positions: computeClusterLayout(layoutNodes, clusters),
    edges: runtimeNodes.flatMap((n) => n.parentIds.map((from) => ({ from, to: n.id }))),
  };
}

const layout = buildConstellationLayout(
  SKILL_NODES,
  design.nodes as ReadonlyArray<DesignPositionNode>,
  SKILL_CLUSTERS,
);

/** Positions in the WORLD_PAD-padded space (see computeClusterLayout). */
export const NODE_POSITIONS: Record<string, Point> = layout.positions;
export const EDGES: ReadonlyArray<{ from: EdgeFrom; to: SkillNodeId }> = layout.edges;
```

`VIEWBOX` keeps `constellationViewbox(NODE_POSITIONS, SKILL_CLUSTERS)`. Confirm `LayoutCluster` is exported from `@/core/clusterLayout`; it is declared there as `export interface LayoutCluster`.

- [ ] **Step 5: Run the one-time equivalence check.**
  1. Run `LAYOUT_SNAPSHOT_OUT="$TMPDIR/layout-after.json" npx vitest run tests/_probe/layoutSnapshot.test.ts`.
  2. Compare the two snapshots: `node -e "const a=require(process.argv[1]),b=require(process.argv[2]);console.log(JSON.stringify(a)===JSON.stringify(b)?'IDENTICAL':'DIFFERENT')" "$TMPDIR/layout-before.json" "$TMPDIR/layout-after.json"`.
  3. Expected: `IDENTICAL` (positions are keyed by id; edges are sorted). If it prints `DIFFERENT`, stop and report the differing keys.
  4. **Then delete `tests/_probe/`** (`rm -r tests/_probe`).

- [ ] **Step 6: Re-document the designer mirror test without loosening it.**
  - In `tests/config/skillClusters.test.ts`, keep the `"design JSON ↔ runtime table agreement"` assertions exactly as they are. Rename the describe to `"designer file mirrors the runtime graph (designer UX)"`.
  - Add this comment above it: "The game no longer reads parents/clusters from the JSON (nodeLayout draws the runtime graph). This keeps the designer showing the truth: when the agent wires or corrects a node, the correction must be mirrored back into the JSON so the user's next designer session starts from what the game actually has."
  - In `src/config/skillTreeNodes.ts`, extend the header comment with: "The constellation (`nodeLayout.ts`) draws this table's nodes and parent edges; the JSON only supplies star positions."

- [ ] **Step 7: Run** `npx vitest run tests/components/constellation tests/config`, then `npm run lint`, `npx tsc -b`, and the full `npx vitest run`. Expected: all green.

- [ ] **Step 8: Commit.**

```bash
git add src/components/constellation/nodeLayout.ts src/config/skillTreeNodes.ts tests/components/constellation/nodeLayout.test.ts tests/config/skillClusters.test.ts
git commit -m "fix(constellation): draw the graph from the runtime table, positions only from the designer file (§1)" -m "Nodes, clusters and parent edges now come from SKILL_NODES — the data the game buys against — so the drawn constellation can no longer disagree with what is purchasable. skillTreeDesign.json contributes star positions only; designer-only nodes are ignored until wired. Output verified identical for the current data." -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Lp44gA7X433Qvdj8JgRxCV"
```

---

### Task 5: Direct test for `api/report-bug.ts` (S1)

**Files:**
- Create: `tests/api/report-bug.test.ts`
- Modify: `tsconfig.app.json` (add `"exclude": ["tests/api"]`) and `tsconfig.api.json` (`"include": ["api", "tests/api"]`)

**Interfaces:** none produced. The contract under test is the handler's behavior. **Do not modify `api/report-bug.ts`.** If a test reveals a bug there, stop and report it instead of fixing it in this task.

- [ ] **Step 1: Route the test to the API tsconfig.** In `tsconfig.app.json`, add a top-level `"exclude": ["tests/api"]`: the app project has DOM libs and no Node types, so it must not typecheck the server handler. In `tsconfig.api.json`, change `"include"` to `["api", "tests/api"]`.

- [ ] **Step 2: Write the test** `tests/api/report-bug.test.ts`. There is no failing-first step because it tests shipped behavior, but every assertion must fail if the branch it guards were deleted.

```ts
// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";

type Handler = (req: VercelRequest, res: VercelResponse) => Promise<void>;

/** Fresh module per test: the rate limiter is module-level, per-instance state. */
async function loadHandler(): Promise<Handler> {
  vi.resetModules();
  const mod = await import("../../api/report-bug.js");
  return mod.default;
}

interface FakeRes {
  statusCode: number;
  body: unknown;
  status(code: number): FakeRes;
  json(body: unknown): FakeRes;
}

function fakeRes(): FakeRes {
  return {
    statusCode: 0,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

interface ReqOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  ip?: string;
}

function fakeReq(opts: ReqOptions = {}): VercelRequest {
  return {
    method: opts.method ?? "POST",
    headers: {
      host: "artdle-web.vercel.app",
      "x-forwarded-for": opts.ip ?? "203.0.113.7",
      ...opts.headers,
    },
    body: "body" in opts ? opts.body : { title: "Crash on ascend", body: "Steps to reproduce…" },
    socket: { remoteAddress: "127.0.0.1" },
  } as unknown as VercelRequest;
}

async function call(handler: Handler, opts: ReqOptions = {}): Promise<FakeRes> {
  const res = fakeRes();
  await handler(fakeReq(opts), res as unknown as VercelResponse);
  return res;
}

const ISSUE_URL = "https://github.com/mitoufle/Artdle-web/issues/1";
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("GITHUB_TOKEN", "test-token");
  vi.stubEnv("GITHUB_REPO", "");
  fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ html_url: ISSUE_URL }), { status: 201 }),
  );
  vi.stubGlobal("fetch", fetchMock); // no request ever leaves the test
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("api/report-bug", () => {
  it("rejects non-POST with 405 and never calls GitHub", async () => {
    const res = await call(await loadHandler(), { method: "GET" });
    expect(res.statusCode).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin browser POST with 403", async () => {
    const res = await call(await loadHandler(), { headers: { origin: "https://evil.example" } });
    expect(res.statusCode).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts a same-origin POST", async () => {
    const res = await call(await loadHandler(), { headers: { origin: "https://artdle-web.vercel.app" } });
    expect(res.statusCode).toBe(200);
  });

  it("returns 500 when the server has no GITHUB_TOKEN", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    const res = await call(await loadHandler());
    expect(res.statusCode).toBe(500);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 400 for a missing or non-string title/body", async () => {
    const handler = await loadHandler();
    expect((await call(handler, { body: { title: 123, body: "x" }, ip: "198.51.100.1" })).statusCode).toBe(400);
    expect((await call(handler, { body: { title: "t" }, ip: "198.51.100.2" })).statusCode).toBe(400);
    expect((await call(handler, { body: undefined, ip: "198.51.100.3" })).statusCode).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 413 when the title or body is too large", async () => {
    const handler = await loadHandler();
    expect((await call(handler, { body: { title: "t", body: "x".repeat(30_001) }, ip: "198.51.100.4" })).statusCode).toBe(413);
    expect((await call(handler, { body: { title: "t".repeat(201), body: "x" }, ip: "198.51.100.5" })).statusCode).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("creates the issue on the default repo with the token and labels, returns its URL", async () => {
    const res = await call(await loadHandler());
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, url: ISSUE_URL });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/mitoufle/Artdle-web/issues");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
    expect(JSON.parse(init.body as string)).toEqual({
      title: "Crash on ascend",
      body: "Steps to reproduce…",
      labels: ["bug", "in-game-report"],
    });
  });

  it("honors GITHUB_REPO", async () => {
    vi.stubEnv("GITHUB_REPO", "someone/elsewhere");
    await call(await loadHandler());
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.github.com/repos/someone/elsewhere/issues");
  });

  it("returns 502 when GitHub refuses, without leaking the token", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    const res = await call(await loadHandler());
    expect(res.statusCode).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain("test-token");
  });

  it("rate-limits one IP to 5 reports per window; other IPs are unaffected", async () => {
    const handler = await loadHandler();
    for (let i = 0; i < 5; i++) {
      expect((await call(handler, { ip: "192.0.2.10" })).statusCode).toBe(200);
    }
    expect((await call(handler, { ip: "192.0.2.10" })).statusCode).toBe(429);
    expect((await call(handler, { ip: "192.0.2.11" })).statusCode).toBe(200);
  });

  it("counts malformed attempts toward the limit (probing is throttled too)", async () => {
    const handler = await loadHandler();
    for (let i = 0; i < 5; i++) {
      expect((await call(handler, { ip: "192.0.2.20", body: { title: 1 } })).statusCode).toBe(400);
    }
    expect((await call(handler, { ip: "192.0.2.20" })).statusCode).toBe(429);
  });

  it("enforces the global ceiling (60/hour across all IPs) to protect the token quota", async () => {
    const handler = await loadHandler();
    for (let i = 0; i < 60; i++) {
      expect((await call(handler, { ip: `10.0.${Math.floor(i / 250)}.${i % 250}` })).statusCode).toBe(200);
    }
    expect((await call(handler, { ip: "10.9.9.9" })).statusCode).toBe(429);
  });
});
```

- [ ] **Step 3: Run** `npx vitest run tests/api/report-bug.test.ts`. Expected: PASS (12 tests). If the `../../api/report-bug.js` import does not resolve under Vitest, check that Vite maps `.js` to the `.ts` source. If it doesn't, use the extension form that **both** `npx tsc -b` (nodenext) and Vitest accept, and state which in the commit body.

- [ ] **Step 4: Prove the assertions bite.**
  1. Temporarily change `PER_IP_LIMIT = 5` to `6` in `api/report-bug.ts` and run the file. The per-IP test must FAIL. Revert with `git checkout api/report-bug.ts`.
  2. Temporarily delete the `if (originHost !== req.headers.host)` block and run the file. The 403 test must FAIL. Revert with `git checkout api/report-bug.ts`.
  3. Confirm `git status` shows `api/report-bug.ts` unmodified.

- [ ] **Step 5: Gate.** Run `npm run lint`, then `npx tsc -b` (it must typecheck the new test under `tsconfig.api.json`), then the full `npx vitest run`. Expected: all green.

- [ ] **Step 6: Commit.**

```bash
git add tests/api/report-bug.test.ts tsconfig.app.json tsconfig.api.json
git commit -m "test(api): direct coverage for the report-bug function (S1)" -m "Covers method/origin guards, missing token, input validation and size caps, the GitHub call shape (URL, token, labels; fetch stubbed — no network), GITHUB_REPO override, upstream failure without token leak, and the per-IP, malformed-attempt and global rate limits. The test typechecks under tsconfig.api.json (Node types), excluded from the app project." -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Lp44gA7X433Qvdj8JgRxCV"
```

---

### Task 6 (controller, not a subagent): docs, final verification, ship

- [ ] **`CLAUDE.md`:** update the offline-progress pitfall. Drop the now-false caveat ("at large steps the multi-painter scheduler is not step-invariant and `MAX_SALES_PER_TICK` can clip throughput"). Replace it with:
  - catch-up replays `tickAllPure`, the same function as the live tick;
  - the canvas is step-invariant and lossless;
  - what remains approximate: mid-window changes (tree growth, research completion, item crafts) only take effect at step boundaries, and achievements are evaluated once, at the end.
- [ ] **`docs/HANDOVER.md`:** add a new top section for this wave and refresh "What's next".
- [ ] **`docs/CODE_AUDIT-2026-06-02-companion.md`:** in the status tables, mark F1, F2, S1 and the prior-audit rows §1, §3 and §4 FIXED with commit hashes. The S1 durable store stays open by user decision.
- [ ] **`docs/agent_docs/architecture.md`:** in the "Tick loop" section, the frame tick is now `tickAllPure` plus one `set()`.
- [ ] **Memory `project_designer_json_decoupled.md`:** the constellation graph now comes from the TS table; the JSON supplies positions only.
- [ ] **Final gate:** `npm run lint`, `npx tsc -b`, full `npx vitest run`, `npm run build`.
- [ ] **Ship:** commit the docs, push, run `npx vercel --prod`, then verify the live bundle.
