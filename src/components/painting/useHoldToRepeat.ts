import { useCallback, useEffect, useRef } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

export interface HoldToRepeatHandlers {
  onMouseDown: (e: ReactMouseEvent<HTMLElement>) => void;
  onMouseUp: () => void;
  onMouseLeave: () => void;
}

/**
 * Press-and-hold repeater for the left mouse button. `onFire` runs once on the
 * press (so a plain click is exactly one call), then every `intervalMs` while
 * the button stays down over the element.
 *
 * The repeat stops on release, on leaving the element, when the window loses
 * focus (alt-tab while holding never delivers a mouseup), when the tab hides
 * (the catch-up replays hidden time on its own), and on unmount.
 *
 * `onFire` is read through a ref, so a caller that passes a fresh closure on
 * every render (BoundCanvasStage re-renders per tick) keeps one timer and the
 * repeat always calls the latest closure.
 */
export function useHoldToRepeat(
  onFire: (() => void) | undefined,
  intervalMs: number,
): HoldToRepeatHandlers {
  const onFireRef = useRef(onFire);
  useEffect(() => {
    onFireRef.current = onFire;
  });

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stop = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const onMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      // Holding the button must not start a text selection or a drag.
      e.preventDefault();
      stop();
      onFireRef.current?.();
      timerRef.current = setInterval(() => onFireRef.current?.(), intervalMs);
    },
    [intervalMs, stop],
  );

  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") stop();
    };
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stop();
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [stop]);

  return { onMouseDown, onMouseUp: stop, onMouseLeave: stop };
}
