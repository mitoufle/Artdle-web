# Inventory upgrade indicator — design

**Date:** 2026-12-05 · **Size:** small change (short design)

## Intent

In the Workshop, an inventory item glows when equipping it would raise the
player's gold income, so the player sees at a glance which drops are worth
equipping without comparing affix percentages by hand.

## Decisions (user)

- "Better" means **the real gold/s gain** of swapping the item in, not a
  weighted sum of affix magnitudes.
- Computed with an **expected-value formula** (approach 1 below).

## Approaches considered

1. **Expected-value formula (picked).** A pure function computes the
   expected gold/s of a state by reusing the engine's own multiplier
   functions. Compare the current state against the same state with the
   candidate item in its slot. Instant, deterministic, unit-testable, and it
   follows any future formula change automatically.
2. **Monte-Carlo run of the real engine** on a cloned draft per candidate.
   Exact by construction, but noisy (near-equal items would flicker), it
   consumes the game's shared global RNG stream, and it is too heavy to
   recompute on every render. Rejected.
3. **Sell × speed only** (the StatsRoom "gold/s at base"). Trivial, but crit
   and combo items would never glow — contradicts "real gain". Rejected.

## The model

New pure function in `src/core/` (no React, no store writes), e.g.
`expectedGoldPerSecond(state)`. It mirrors what `canvasTickPure` pays, in
expectation:

- **Painters:** the player (`chunkInterval(getCanvasSpeedMultiplier)`,
  `getCritChance`, `getCritChunks`, `getComboBaseChance`) plus every roster
  worker (`applyBaseStatBonuses(w.stats, getWorkerBaseStatBonuses(state))`:
  `speed`, `critChance`, `strokesPerCrit`, `comboChance`) — the same painter
  list `canvasTickPure` builds.
- **Chunk rate:** per painter, `(1 / interval) × (1 + critChance × critChunks)`;
  summed over painters.
- **Sales/s:** total chunk rate ÷ `chunksPerCanvas(canvasTier)`.
- **Gold per sale:** `canvasGold(getCanvasGoldMultiplier, canvasTier) ×
  getWorkerGoldFactor × E[comboBonusFactor(chain)]`.
- **Combo expectation:** the chain is a Markov chain — at each sale the chain
  advances with probability `q_k`, else resets to 0. `q_k` is the
  chunk-share-weighted mix of `comboEffectiveChance(base_i, k, decay)` over
  painters, with `decay = max(0, COMBO_DECAY_PER_LINK − getComboDecayReduction)`.
  Use the stationary distribution `π_k ∝ Π_{j<k} q_j` to get
  `E[1 + COMBO_PER_LINK × k]`. Bound the sum (e.g. stop when the
  running product underflows or at a fixed link cap) so `decay = 0` with
  `q = 1` cannot loop forever.

Known approximations (they mostly cancel in a with/without comparison):
- no crit roll on a canvas's last chunk is ignored;
- the painter who completes a sale is approximated by chunk share.

These are acceptable: the output only drives a comparison, not a payout.

## Upgrade rule

For each inventory item:
- **Slot locked** (not in `getUnlockedSlotKinds`) → never glows.
- **Slot empty** → always glows (equipping never lowers gold/s).
- **Slot occupied** → glows iff
  `expectedGoldPerSecond(state with equipped[slot] = item)` is **strictly
  greater** than `expectedGoldPerSecond(state)`.

Exact integer flooring (`getCritChunks`), the Socks ×1.5 boots multiplier,
crit/combo gating, and worker effects all come for free from the reused
engine functions. A crit affix that does not reach the next whole chunk
gives zero gain and does not glow — that is the real behavior.

## UI

- `WorkshopRoom.tsx` inventory rows only. The equipped rows' fusion
  "rainbow caterpillar" is untouched; both can show at once.
- Upgrade rows get a soft pulsing glow, visually distinct from the tier
  colors and the fusion rainbow. Builder's call: the gold token family
  (`--gold`, `--gold-glow` in `src/styles/tokens.css`). Under
  `prefers-reduced-motion`, the glow is static.
- **My call (add-on):** the item's hover body gains one line with the
  number, per the InfoPanel "numbers always" rule, e.g.
  `Upgrade: +12.4% gold/s over equipped`. For an empty slot:
  `Fills an empty slot.`
- A `data-upgrade` attribute (or equivalent) on the row so tests can assert
  the state without reading CSS.

## Non-goals

- No glow on the painting-screen `EquippedItemsOverlay`.
- Inspiration effects (e.g. Enlightenment's per-equipped-item bonus) are not
  part of "better"; gold/s only.
- No auto-equip, no sorting by upgrade value.
- No save-schema change (`SAVE_VERSION` stays 30).

## Tests

- Unit tests for the estimator: more sell → higher; more speed → higher; a
  crit affix below the next whole chunk → equal; one reaching it → higher;
  combo chain expectation against a hand-computed small case; the
  `decay = 0, q = 1` bound terminates; Socks on boots.
- A component test: an upgrade item carries the upgrade marker, a worse
  item does not, an item for an empty slot does, a locked-slot item does not.

## Left to the builder

File and function names, whether the estimator returns `Big` gold/s or a
tier-free relative number (tier scale is a common factor), the exact glow
styling within the constraints above, and memoization in the component.
