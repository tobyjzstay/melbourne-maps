import { useCallback, useEffect, useRef, useState } from "react";

export function useIsOverflowing<T extends HTMLElement>(deps: unknown[] = []) {
  const [overflowing, setOverflowing] = useState(false);
  const [animationKey, setAnimationKey] = useState(0);
  const cleanupRef = useRef<(() => void) | null>(null);
  const checkRef = useRef<(() => void) | null>(null);

  const ref = useCallback((el: T | null) => {
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }
    checkRef.current = null;
    if (!el) return;

    const check = () => {
      const overflow = el.scrollWidth - el.clientWidth;
      if (overflow > 0) {
        const w = el.clientWidth;
        const tw = el.scrollWidth;
        const speed = 80; // px/s
        el.style.setProperty("--marquee-from", `${w}px`);
        el.style.setProperty("--marquee-to", `-${tw}px`);
        el.style.setProperty("--marquee-duration", `${(w + tw) / speed}s`);
        el.style.setProperty("--marquee-delay", `-${w / speed}s`);
      }
      setOverflowing(overflow > 0);
    };

    checkRef.current = check;
    check();

    const resizeObserver = new ResizeObserver(check);
    resizeObserver.observe(el);

    // A web font finishing loading after the first measure changes the text width WITHOUT changing the
    // element's box, so the ResizeObserver won't fire — an overflow that only appears once the real font
    // swaps in would be missed (e.g. the always-scrolling selected stop truncating but never marqueeing).
    // Re-measure once fonts are ready. This only updates `overflowing` / the CSS vars; it never bumps
    // animationKey, so it can't restart a running animation.
    let cancelled = false;
    document.fonts.ready.then(() => {
      if (!cancelled) check();
    });

    cleanupRef.current = () => {
      cancelled = true;
      resizeObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    if (deps.length > 0) {
      // Measure first (updates CSS vars on the outer span), then bump
      // animationKey so the inner span remounts with the correct variables
      // and its CSS animation starts from position 0. Doing both in the
      // same rAF callback means React batches them into one render —
      // the new element immediately has the right vars and overflowing state.
      const raf = requestAnimationFrame(() => {
        checkRef.current?.();
        setAnimationKey((k) => k + 1);
      });
      return () => cancelAnimationFrame(raf);
    }
    checkRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ref, overflowing, animationKey };
}
