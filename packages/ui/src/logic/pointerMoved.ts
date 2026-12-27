import { useCallback, useRef } from 'react';

/**
 * Tells a pointer that moved from a list that appeared, or changed, under a resting one: browsers
 * send `mouseenter` (WebKit `mousemove` too) for both, and only the first may move a highlight that
 * Enter acts on. Call it from `onMouseMove`; true once the pointer is seen at a second position.
 * `reset` forgets the last one, for a list that opens again.
 */
export function usePointerMoved(): {
  moved(e: { clientX: number; clientY: number }): boolean;
  reset(): void;
} {
  const last = useRef<{ x: number; y: number } | null>(null);
  const moved = useCallback((e: { clientX: number; clientY: number }) => {
    const was = last.current;
    last.current = { x: e.clientX, y: e.clientY };
    return was !== null && (was.x !== e.clientX || was.y !== e.clientY);
  }, []);
  const reset = useCallback(() => {
    last.current = null;
  }, []);
  return { moved, reset };
}
