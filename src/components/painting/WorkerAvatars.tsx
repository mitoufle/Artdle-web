import type { JSX, CSSProperties } from "react";
import { useRef } from "react";
import { useGameStore } from "@/store";
import { chunkInterval, workerXpToNext } from "@/core/balance";
import { getWorkerXpGrowth, getWorkerBaseStatBonuses, type Worker } from "@/store/officeSlice";
import { applyBaseStatBonuses } from "@/core/workerModel";
import { WORKER_AVATARS } from "./workerAvatarMap";
import styles from "./WorkerAvatars.module.css";

/** Avatars 2 & 3 flank the canvas on the left; 1 & 4 on the right. */
const LEFT_AVATARS = new Set([2, 3]);

/**
 * Read-only overlay of worker avatars flanking the canvas. SELF-SUBSCRIBES to
 * `roster` + `painterClocks` (do NOT prop-drill — that re-renders the whole
 * route every tick). `pointer-events:none` so it never eats click-to-paint.
 * Each portrait shows a gold stroke-cycle ring (clock/interval) and a teal XP
 * bar (xp / workerXpToNext(level)).
 */
export function WorkerAvatars(): JSX.Element | null {
  const roster = useGameStore((s) => s.roster);
  const painterClocks = useGameStore((s) => s.painterClocks);
  const purchasedNodes = useGameStore((s) => s.purchasedNodes);
  const xpGrowth = getWorkerXpGrowth({ purchasedNodes });
  const baseBonuses = getWorkerBaseStatBonuses({ purchasedNodes });

  // Per-worker previous clock + a monotonic "stroke happened" nonce. A worker
  // strokes exactly when its clock DROPS (resets toward 0). Updating prev within
  // the same render makes this idempotent under StrictMode's double-invoke.
  // NOTE: refs are mutated during render on purpose. Do NOT "fix" this into a
  // useEffect — this subtree re-renders every tick by design, so an effect would
  // fire every tick. Worst case under a discarded concurrent render is one
  // missed/doubled shake, which self-corrects on the next tick (purely cosmetic).
  const prevClocks = useRef<Record<string, number>>({});
  const procNonce = useRef<Record<string, number>>({});

  if (roster.length === 0) return null;

  const left = roster.filter((w) => LEFT_AVATARS.has(w.avatar));
  const right = roster.filter((w) => !LEFT_AVATARS.has(w.avatar));

  const renderAvatar = (w: Worker): JSX.Element => {
    const interval = chunkInterval(applyBaseStatBonuses(w.stats, baseBonuses).speed);
    const clock = painterClocks[w.id] ?? 0;
    const prev = prevClocks.current[w.id] ?? 0;
    if (clock < prev) procNonce.current[w.id] = (procNonce.current[w.id] ?? 0) + 1;
    prevClocks.current[w.id] = clock;
    const nonce = procNonce.current[w.id] ?? 0;
    const fillPct = interval > 0 ? Math.max(0, Math.min(1, clock / interval)) : 0;
    const xpToNext = workerXpToNext(w.level, xpGrowth);
    const xpFrac = Math.max(0, Math.min(1, w.xp.div(xpToNext).toNumber()));
    return (
      <div key={w.id} className={styles.avatar} data-testid="worker-avatar">
        <div className={styles.name} data-testid="worker-name">
          {w.name}
        </div>
        <div
          key={`rw-${nonce}`}
          className={styles.ringWrap}
          data-testid="worker-ringwrap"
          data-proc={nonce}
        >
          <div className={styles.ring} style={{ "--fill": fillPct } as CSSProperties} />
          <div
            className={styles.portrait}
            data-testid="worker-portrait"
            style={{ backgroundImage: `url(${WORKER_AVATARS[w.avatar - 1]})` }}
          />
        </div>
        <div className={styles.xpBar}>
          <div
            className={styles.xpFill}
            data-testid="worker-xp-fill"
            style={{ width: `${xpFrac * 100}%` }}
          />
        </div>
        <div className={styles.level} data-testid="worker-level">
          Lv {w.level}
        </div>
      </div>
    );
  };

  return (
    <div
      className={styles.layer}
      style={{ pointerEvents: "none" }}
      data-testid="worker-avatar-layer"
      aria-hidden="true"
    >
      <div className={styles.columnLeft} data-testid="worker-column-left">
        {/* eslint-disable-next-line react-hooks/refs -- renderAvatar reads/writes
            prevClocks + procNonce during render on purpose; see the NOTE above the
            useRef declarations for why an effect is the wrong tool here. */}
        {left.map(renderAvatar)}
      </div>
      <div className={styles.columnRight} data-testid="worker-column-right">
        {/* eslint-disable-next-line react-hooks/refs -- same deliberate
            render-phase ref mutation as the left column (see NOTE above). */}
        {right.map(renderAvatar)}
      </div>
    </div>
  );
}
