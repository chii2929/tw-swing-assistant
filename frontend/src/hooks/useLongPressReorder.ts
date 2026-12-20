import { useCallback, useRef, useState } from "react";

/**
 * Mobile-friendly Touch / Pointer Long-Press Drag-and-Drop reorder hook.
 *
 * - Touching & scrolling normally works with zero interference.
 * - Holding an element for `delayMs` (default 260ms) activates drag mode with subtle
 *   haptic feedback (`navigator.vibrate`), highlights the active item, and tracks
 *   drop targets via `document.elementFromPoint(x, y)` matching `[data-reorder-code]`.
 * - Releasing commits `onReorder(fromCode, toCode)`.
 */
export function useLongPressReorder(
  onReorder?: (fromCode: string, toCode: string) => void,
  delayMs = 260
) {
  const [touchDragCode, setTouchDragCode] = useState<string | null>(null);
  const [touchOverCode, setTouchOverCode] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const activeCodeRef = useRef<string | null>(null);
  const overCodeRef = useRef<string | null>(null);
  const suppressClickRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const resetState = useCallback(() => {
    clearTimer();
    activeCodeRef.current = null;
    overCodeRef.current = null;
    startPosRef.current = null;
    setTouchDragCode(null);
    setTouchOverCode(null);
  }, [clearTimer]);

  const getTouchHandlers = useCallback(
    (code: string, scopeAttr = "data-reorder-code") => {
      if (!onReorder) return {};

      return {
        onTouchStart: (e: React.TouchEvent) => {
          if (e.touches.length !== 1) return;
          const t = e.touches[0];
          startPosRef.current = { x: t.clientX, y: t.clientY };
          clearTimer();
          timerRef.current = window.setTimeout(() => {
            activeCodeRef.current = code;
            overCodeRef.current = code;
            suppressClickRef.current = true;
            setTouchDragCode(code);
            setTouchOverCode(code);
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              try {
                navigator.vibrate(18);
              } catch {
                // ignore unsupported
              }
            }
          }, delayMs);
        },
        onTouchMove: (e: React.TouchEvent) => {
          if (e.touches.length !== 1) return;
          const t = e.touches[0];

          // Before long-press activates: cancel if user starts scrolling (> 10px)
          if (!activeCodeRef.current) {
            if (startPosRef.current) {
              const dx = Math.abs(t.clientX - startPosRef.current.x);
              const dy = Math.abs(t.clientY - startPosRef.current.y);
              if (dx > 10 || dy > 10) {
                clearTimer();
                startPosRef.current = null;
              }
            }
            return;
          }

          // Active touch drag: prevent page scroll & hit-test drop target
          if (e.cancelable) e.preventDefault();
          const el = document.elementFromPoint(t.clientX, t.clientY);
          const targetEl = el?.closest?.(`[${scopeAttr}]`) as HTMLElement | null;
          const targetCode = targetEl?.getAttribute(scopeAttr) ?? null;
          if (targetCode && targetCode !== overCodeRef.current) {
            overCodeRef.current = targetCode;
            setTouchOverCode(targetCode);
          }
        },
        onTouchEnd: () => {
          const from = activeCodeRef.current;
          const to = overCodeRef.current;
          if (from && to && from !== to) {
            onReorder(from, to);
          }
          resetState();
          if (suppressClickRef.current) {
            window.setTimeout(() => {
              suppressClickRef.current = false;
            }, 120);
          }
        },
        onTouchCancel: () => {
          resetState();
          suppressClickRef.current = false;
        },
      };
    },
    [onReorder, delayMs, clearTimer, resetState]
  );

  const shouldSuppressClick = useCallback(() => suppressClickRef.current, []);

  return {
    touchDragCode,
    touchOverCode,
    isTouchDragging: touchDragCode !== null,
    getTouchHandlers,
    shouldSuppressClick,
  };
}
