# Artdle Web — CLAUDE.md

## What this project is

**Artdle** is an idle painting game. The player grows an inspiration tree, paints canvases for gold, ascends when inspiration hits a threshold (converts to permanent fame), and spends fame in a skill tree. The Workshop produces equippable items that boost the canvas. This repo is the **web port** of a Godot prototype; v1 ships a stripped minimum playable loop, and waves v1.1+ progressively bring richness online from the source design specs.

**Tech stack:** React 19 + TypeScript strict + Vite + Tailwind 4 (CSS-first config) + Zustand 5 (one store with slices, persist middleware) + IndexedDB via `idb-keyval` + `break_eternity.js` (big numbers) + Motion + Vitest.

**Long-term target:** ~3 years of player time to fully unlock the game once all features ship. v1 itself plays in 1-3 hours.

## What to read first

- **`docs/HANDOVER.md`** — the state-of-the-project snapshot: where we are, what's next, what's already decided.
- **`docs/PORT_PLAN.md`** — the v1 spec. Authoritative source for what's in v1 and what's deferred to waves.
- **`docs/superpowers/plans/`** — current and past implementation plans. The active plan is the one with the latest date that hasn't been fully executed yet.
- **`docs/specs/`** — the four source design specs from the Godot prototype. **Reference only for waves v1.1+.** v1 does NOT implement these end-to-end.

## How to work in this repo

- **Plan-driven.** Every non-trivial change starts from a written plan in `docs/superpowers/plans/`. Plans decompose into bite-sized tasks (test → fail → impl → pass → commit). Don't implement off-plan.
- **TDD.** Tests precede implementation. Every formula in `src/core/balance.ts` has a Vitest test in `tests/core/balance.test.ts`.
- **Frequent commits.** One commit per task step is fine. Commit messages are conventional: `feat:`, `fix:`, `test:`, `docs:`, `refactor:`, `core:`, `store:`, `ui:`, etc.
- **Subagent-driven dev workflow.** When executing plans, prefer dispatching one subagent per task and reviewing between tasks (see `docs/agent_docs/workflow.md`).
- **English only.** No French in code, comments, UI strings, or docs (the source specs are mixed French/English; that's reference material, not a translation target).

## Project map

```
src/
├── main.tsx, App.tsx        # bootstrap (rehydration gate) + route shell
├── core/                    # pure, no-React utilities (bigNumber, formatter, balance, rng, tickLoop, playerId)
├── config/                  # data only (treeStages, workshopAffixes, skillTreeNodes)
├── store/                   # Zustand slices + combined index.ts
├── systems/                 # logic awkward inside slices (persistence, ascend, catchup)
├── routes/                  # one component per route (tree, painting, ascension, constellation, achievements)
├── components/              # feature UI, grouped by area (shell, tree, painting, constellation, ascension, catchup)
├── dev/                     # /dev/* designer tooling — DEV builds only, never bundled for production
├── ui/                      # cross-cutting widgets + hooks (PixelLock, CurrencyAmount, useMusic, …)
├── styles/                  # design tokens
└── assets/                  # art (WebP) + audio, imported through the bundler

public/                      # served verbatim; also holds unused Godot-prototype art (see HANDOVER)
api/                         # Vercel serverless functions (report-bug)
tests/                       # mirrors src/ structure
docs/
├── PORT_PLAN.md             # v1 spec
├── HANDOVER.md              # state-of-the-project
├── CODE_AUDIT-*.md          # point-in-time audits
├── specs/                   # source design specs (reference)
├── superpowers/plans/       # implementation plans
└── agent_docs/              # focused topic guides — see below
design_handoff_artdle/       # design handoff (mockups + tokens), reference only
```

## Key conventions and pitfalls

- **`@/` is the alias for `src/`.** Use it in imports.
- **Big numbers everywhere monetary or inspiration-scale.** `break_eternity.js` via the `Big` type from `@/core/bigNumber`. Don't use raw JS numbers for fame, palier, late-game inspi.
- **Selectors, not whole-store subscriptions.** `useGameStore((s) => s.gold)` — never `useGameStore()` from a component.
- **InfoPanel is a fixed strip, not a tooltip.** Hover info pushes through the `hoverInfoSlice`. Don't reach for Radix Tooltip / Popover.
- **Offline progress is an uncapped catch-up** (`src/systems/catchup.ts`).
  - **How it works.** While the tab is hidden, ticking pauses. On return, the elapsed time is replayed through `tickAllPure` against a cloned draft, then committed once. `tickAllPure` (`src/core/tickAllPure.ts`) is the same function the live frame tick runs.
  - **No cap on elapsed time.** This follows the offline-progress spec; the user chose none. The replay step size scales with the elapsed window (`chooseDelta`: 0.1s/1s/10s/60s). That keeps a long absence tractable, but it does NOT bound the total reward.
  - `MAX_WORK_PER_CALL` in `canvasTickPure` bounds work per call, for pathological states only. It is not a cap.
  - **Exact across step sizes:**
    - the canvas stroke schedule (integer-µs clock);
    - sale throughput (no per-tick clip);
    - the Muse Burst trigger and its ×7 credit.
  - **Approximate:**
    - RNG outcomes (crits, combos, crafts) are statistically equivalent but not draw-identical once Taylorism auto-craft runs, because it shares the global RNG stream with the canvas.
    - Mid-window state changes land at step boundaries: tree growth (including growth unlocked by an active Muse Burst), research completion, and crafts.
    - Achievements are evaluated once, at the end.
- **Save persists via `idb-keyval`.** First render gates on rehydration completion (see `src/main.tsx` Bootstrap).
- **`playerId` is a UUID v4 inside the save object.** Generated by the meta slice initializer; preserved across ascends and migrations.

## Topic guides (request when relevant)

- `docs/agent_docs/architecture.md` — Zustand store/slice pattern, persistence flow, tick loop, big numbers, RNG seed discipline.
- `docs/agent_docs/conventions.md` — TypeScript strictness, file structure, slice anatomy, formula testing discipline.
- `docs/agent_docs/workflow.md` — subagent-driven dev, plan execution, commit cadence, what to do when stuck.

## Deployment

- **Production URL:** https://artdle-web.vercel.app
- **Deploy command:** `npx vercel --prod` from the repo root. This builds and pushes to production directly. Do not use localtunnel.
- **Vercel is not wired to auto-deploy from git push** — always run `npx vercel --prod` after pushing to trigger a production build.
- **Verify deployment:** after `npx vercel --prod` completes, fetch `/assets/index-<hash>.js` from the production URL and grep for a known string (e.g. a route name) to confirm the new bundle is live.

## Out of scope (permanently)

Mobile-first design, multiplayer, French language. The game ships in English on desktop browsers only.

## Out of scope (still deferred)

Expositions, multi-art-form architecture, PWA, backend, accounts. See `docs/PORT_PLAN.md` §13 for the full deferred list and §2.1 for the wave roadmap.

**Already shipped (no longer deferred):** Painter's Office, Painting School, audio (canvas-sold SFX + music), achievements, and offline progress (uncapped catch-up via `src/systems/catchup.ts`). The original "no audio / no achievements / no offline progress in v1" framing is historical — those waves landed in the 2026-05-30/31 cycles.
