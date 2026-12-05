# Inventory Upgrade Indicator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Inventory items in the Workshop glow when equipping them would raise expected gold/s, with the gain shown in the hover panel.

**Architecture:** A pure estimator in `src/core/upgradeEstimate.ts` computes expected gold/s from the engine's own multiplier functions (player + roster workers, crit, combo Markov chain), and a verdict helper compares the current loadout against the loadout with the candidate swapped in. `WorkshopRoom.tsx` memoizes one verdict per inventory item and renders a gold glow plus a hover line.

**Tech Stack:** React 19, TypeScript strict, Zustand 5, break_eternity (`Big`), CSS modules, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-05-inventory-upgrade-indicator-design.md`

## Global Constraints

- English only in code, comments, UI strings, and docs.
- No save-schema change: `SAVE_VERSION` stays 30, no new persisted field.
- `src/core/upgradeEstimate.ts` is pure: no React, no store writes, no `rng()` calls (it must never consume the shared RNG stream).
- Reuse the engine's functions; do not re-implement a multiplier: `getCanvasGoldMultiplier`, `getCanvasSpeedMultiplier`, `getCritChance`, `getCritChunks`, `getComboBaseChance`, `getComboDecayReduction`, `getWorkerGoldFactor`, `getWorkerBaseStatBonuses` (`@/core/multipliers`); `applyBaseStatBonuses` (`@/core/workerModel`); `canvasGold`, `chunkInterval`, `chunksPerCanvas`, `comboEffectiveChance`, `COMBO_PER_LINK`, `COMBO_DECAY_PER_LINK` (`@/core/balance`); `getUnlockedSlotKinds` (`@/store/workshopSlice`).
- Upgrade rule: locked slot → never; empty unlocked slot → always; occupied → only on a strict gain.
- Glow: gold token family (`--gold`, `--gold-glow`), visually distinct from tier colors and the fusion rainbow caterpillar; static under `prefers-reduced-motion: reduce`.
- Hover copy, exact: `Upgrade: +<pct>% gold/s over equipped` (one decimal), `Upgrade: <0.1% gold/s over equipped` when the gain is below 0.1%, `Fills an empty slot.` for an empty slot.
- Stage files by explicit path. Never `git add -A`; never stage `.claude/settings.local.json` or the untracked `docs/superpowers/plans/2026-05-*.md` files.
- Real typecheck is `npx tsc -b`. Lint is `npm run lint`.

## Review Focus

1. A tiny real gain (e.g. +1% sell on a heavily boosted loadout) — the hover must read `<0.1%`, never `+0.0%`. Pinned in Task 2.
2. A second copy of the equipped item (same stats, different id) — must not glow (no float-noise "gain"). Pinned in Task 1.
3. After equipping an upgrade, the previously equipped item returns to the inventory — it must not glow. Pinned in Task 2.
4. A roster of workers — sell price boosts every sale, speed only the player, so a sell item must beat a same-magnitude speed item. Pinned in Task 1.
5. Socks on boots — a crit affix that only reaches the next whole chunk thanks to the ×1.5 must glow, and not without Socks. Pinned in Task 1.

---

### Task 1: Expected gold/s estimator and upgrade verdict

**Files:**
- Create: `src/core/upgradeEstimate.ts`
- Test: `tests/core/upgradeEstimate.test.ts`

**Interfaces:**
- Produces:
  - `export type GoldRateInputs = CanvasMultiplierInputs & Pick<GameStore, "roster">;`
  - `export const expectedComboFactor = (advanceChance: (chain: number) => number): number` — stationary-distribution mean of `1 + COMBO_PER_LINK × chain`.
  - `export const expectedGoldPerSecond = (state: GoldRateInputs): Big`
  - `export type UpgradeVerdict = { readonly kind: "none" } | { readonly kind: "emptySlot" } | { readonly kind: "gain"; readonly gainPct: number };`
  - `export const getUpgradeVerdict = (item: Item, state: GoldRateInputs): UpgradeVerdict`

- [ ] **Step 1: Write the failing tests**

Base state: `useGameStore.getInitialState()` (fields picked into a `GoldRateInputs`), overridden per test. Build roster workers from `createBaseStats()` (`@/core/workerModel`) in the `Worker` shape `officeSlice` defines (see how existing office tests build roster entries). Item literals as in `tests/components/painting/WorkshopRoom.test.tsx`. Find the boots-unlock node id in `getUnlockedSlotKinds`.

`expectedComboFactor`:
- `() => 0` → `1`.
- `() => 0.5` → `toBeCloseTo(1.1, 6)` (π_k ∝ 0.5^k, E[k] = 1).
- `k => (k === 0 ? 0.5 : 0)` → `toBeCloseTo(1 + 0.1 / 3, 9)`.
- `() => 1` terminates and returns a finite number `> 1`.
- Inputs outside [0, 1] are clamped: `() => 2` equals `() => 1`; `() => -1` equals `() => 0`.

`expectedGoldPerSecond`:
- Initial state → `toBeCloseTo(0.202, 9)` (interval 5 s → 0.2 strokes/s × (1 + 0.01 × 1 crit chunk) = 0.202 chunks/s ÷ 10 chunks × 10 gold).
- Brush `+sell_price%` 20 equipped → ratio to baseline `toBeCloseTo(1.2, 9)`.
- Brush `+speed%` 20 equipped, empty roster → ratio `toBeCloseTo(1.2, 9)`.
- Same two items with 3 base-stat workers → sell ratio `toBeCloseTo(1.2, 9)`, speed ratio `toBeCloseTo(1.05, 9)`, and sell > speed. (Review Focus 4.)
- Brush `+crit_chunks` 48 → equal to baseline (floors to 1 chunk); `+crit_chunks` 100 → greater.
- Does not call `rng()`: spy on `@/core/rng` `rng` and assert zero calls across all of the above.

`getUpgradeVerdict`:
- Hat item, `purchasedNodes: {}` → `{ kind: "none" }` (locked).
- Brush item, brush empty → `{ kind: "emptySlot" }`.
- Brush sell 20 equipped, candidate brush sell 30 → `kind: "gain"`, `gainPct` `toBeCloseTo((1.3 / 1.2 - 1) * 100, 9)`.
- Candidate with identical affixes to the equipped brush, different id → `{ kind: "none" }`. (Review Focus 2.)
- Candidate worse (sell 10 vs equipped sell 20) → `{ kind: "none" }`.
- Boots unlocked, boots equipped with no affix-relevant stats (e.g. `+sell_price%` 1), candidate boots `+crit_chunks` 70 + `+sell_price%` 1: without Socks → `none`; with `socks: 1` → `gain`. (Review Focus 5.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/core/upgradeEstimate.test.ts`
Expected: FAIL — module `@/core/upgradeEstimate` not found.

- [ ] **Step 3: Implement `src/core/upgradeEstimate.ts`**

Model (mirror `canvasTickPure`'s painter list, in expectation):
- Painters: the player (`chunkInterval(getCanvasSpeedMultiplier(s))`, `getCritChance(s)`, `getCritChunks(s)`, `getComboBaseChance(s)`) plus each roster worker via `applyBaseStatBonuses(w.stats, getWorkerBaseStatBonuses(s))` → `chunkInterval(eff.speed)`, `eff.critChance`, `eff.strokesPerCrit`, `eff.comboChance`. Skip a painter whose interval is `<= 0`, as the engine does.
- Per-painter chunk rate `(1 / interval) × (1 + critChance × critChunks)`; total = sum.
- Combo: `decay = max(0, COMBO_DECAY_PER_LINK − getComboDecayReduction(s))`; `advance(k) = Σ_i (rate_i / total) × comboEffectiveChance(comboBase_i, k, decay)`.
- Result: `canvasGold(getCanvasGoldMultiplier(s), s.canvasTier).mul(getWorkerGoldFactor(s)).mul((total / chunksPerCanvas(s.canvasTier)) × expectedComboFactor(advance))`.

`expectedComboFactor` algorithm (stationary π_{k+1} = π_k × q_k of the "advance or reset to 0" chain):

```ts
const MAX_COMBO_LINKS = 10_000;
const WEIGHT_FLOOR = 1e-12;
let w = 1, sumW = 0, sumWK = 0;
for (let k = 0; k < MAX_COMBO_LINKS && w > WEIGHT_FLOOR; k++) {
  sumW += w;
  sumWK += w * k;
  w *= Math.min(1, Math.max(0, advanceChance(k)));
}
return 1 + COMBO_PER_LINK * (sumWK / sumW);
```

`getUpgradeVerdict`: locked (`!getUnlockedSlotKinds(s).includes(item.slot)`) → `none`; `!s.equipped[item.slot]` → `emptySlot`; else compare `expectedGoldPerSecond({ ...s, equipped: { ...s.equipped, [item.slot]: item } })` to `expectedGoldPerSecond(s)`. `ratio = with.div(without).toNumber()`; `gain` iff `ratio > 1 + UPGRADE_EPSILON` (`UPGRADE_EPSILON = 1e-9`, exported), `gainPct = (ratio − 1) × 100`. If `without` is not `> 0`, return `none`.

Header JSDoc: what the estimate models, the two known approximations (no crit roll on a canvas's last chunk is ignored; the sale completer is approximated by chunk share), and that it only drives a comparison, never a payout.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/core/upgradeEstimate.test.ts`
Expected: PASS, no warnings in output.

- [ ] **Step 5: Typecheck and commit**

Run: `npx tsc -b` → no errors. Then:

```bash
git add src/core/upgradeEstimate.ts tests/core/upgradeEstimate.test.ts
git commit -m "feat(workshop): expected gold/s estimator and upgrade verdict"
```

---

### Task 2: Workshop inventory glow and hover line

**Files:**
- Modify: `src/components/painting/WorkshopRoom.tsx` (inventory rows ~lines 503-560, `itemHoverBody` ~line 145, component selectors ~line 208)
- Modify: `src/components/painting/WorkshopRoom.module.css`
- Test: `tests/components/painting/WorkshopRoom.test.tsx`, `tests/components/painting/WorkshopRoom.hover.test.tsx`

**Interfaces:**
- Consumes (Task 1): `GoldRateInputs`, `UpgradeVerdict`, `getUpgradeVerdict(item, state)` from `@/core/upgradeEstimate`.
- Produces: inventory row button carries `data-upgrade="true"` when the verdict is not `none` (attribute absent otherwise) and the class `styles.itemRowUpgrade`.

- [ ] **Step 1: Write the failing component tests**

In `WorkshopRoom.test.tsx` (existing `beforeEach` resets `inventory`, `equipped`, `purchasedNodes`; also reset the estimator inputs it reads — `sellPriceLevel`, `speedLevel`, `critLevel`, `comboLevel`, `canvasTier`, `roster`, `completedResearches`, `completedAchievements` — to initial values):
- `marks an inventory item for an empty unlocked slot as an upgrade`: brush in inventory, nothing equipped → `inventory-equip-<id>` has `data-upgrade="true"`.
- `marks a strictly better item as an upgrade`: equipped brush sell 20, inventory brush sell 30 → `data-upgrade="true"`.
- `does not mark a worse or identical item`: equipped brush sell 20; inventory brush sell 10 and a second brush sell 20 → neither has `data-upgrade`.
- `does not mark an item for a locked slot`: inventory hat, `purchasedNodes: {}` → no `data-upgrade`.
- `the swapped-out item does not glow after equipping the upgrade`: equipped brush sell 20, inventory brush sell 30 → click `inventory-equip-<sell30 id>` → the sell-20 brush, now in inventory, has no `data-upgrade`. (Review Focus 3.)

In `WorkshopRoom.hover.test.tsx` (existing pattern: `fireEvent.mouseEnter`, then render `useGameStore.getState().hoverBody`):
- gain case (equipped sell 20, candidate sell 30) → body text contains `Upgrade: +8.3% gold/s over equipped`.
- empty slot → body contains `Fills an empty slot.`
- tiny gain → body contains `Upgrade: <0.1% gold/s over equipped`: set `sellPriceLevel` high enough (or many color-node levels) that a `+sell_price%` 1 → 2 swap gains under 0.1%; assert via the verdict first so the fixture is self-checking. (Review Focus 1.)
- no-upgrade item → body contains no `Upgrade:` and no `Fills an empty slot.`

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/components/painting/WorkshopRoom.test.tsx tests/components/painting/WorkshopRoom.hover.test.tsx`
Expected: the new tests FAIL (no `data-upgrade`, no hover line); existing tests still pass.

- [ ] **Step 3: Implement**

- `WorkshopRoom`: add selectors for `sellPriceLevel`, `speedLevel`, `critLevel`, `comboLevel`, `canvasTier`, `completedResearches`, `completedAchievements`, `roster` (one selector each, as the file already does). `useMemo` a `GoldRateInputs` from them plus `equipped` and `purchasedNodes`, then `useMemo` a `Map<string, UpgradeVerdict>` over `inventory`. Do not depend on `gold`.
- Inventory row button: `data-upgrade={verdict.kind !== "none" ? "true" : undefined}` and append `styles.itemRowUpgrade` when marked.
- `itemHoverBody`: add a trailing optional `upgrade?: UpgradeVerdict` parameter; for `gain` render `───` then `Upgrade: +<gainPct.toFixed(1)>% gold/s over equipped`, or `Upgrade: <0.1% gold/s over equipped` when `gainPct < 0.1`; for `emptySlot` render `───` then `Fills an empty slot.`. Only the inventory call site passes it; equipped-row calls are unchanged.
- CSS `.itemRowUpgrade`: a pulsing gold glow built from an inset ring (`inset 0 0 0 1px var(--gold)`, stays visible if an ancestor clips) plus `var(--gold-glow)`; a `@keyframes` pulse of ~1.6 s ease-in-out infinite; `@media (prefers-reduced-motion: reduce) { .itemRowUpgrade { animation: none; } }` keeping the static glow. Do not touch `::before` (the tier bar and fusion caterpillar live there).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/components/painting/WorkshopRoom.test.tsx tests/components/painting/WorkshopRoom.hover.test.tsx`
Expected: PASS, no warnings.

- [ ] **Step 5: Full gate and commit**

Run: `npm run lint`, `npx tsc -b`, `npx vitest run` → all clean. Then:

```bash
git add src/components/painting/WorkshopRoom.tsx src/components/painting/WorkshopRoom.module.css tests/components/painting/WorkshopRoom.test.tsx tests/components/painting/WorkshopRoom.hover.test.tsx
git commit -m "feat(workshop): glow inventory items that raise expected gold/s"
```
