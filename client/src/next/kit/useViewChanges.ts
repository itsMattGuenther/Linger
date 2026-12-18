import { useEffect, useState } from "react";

/**
 * How many times the part of the window you can see has changed since this
 * mounted, for a box placed by `placeBeside` (place.ts) to place itself
 * again on each. On an iPhone the page slides as the keyboard comes and
 * goes, which moves where a fixed box is drawn from without moving what it
 * floats beside, so the box's own anchor can't say when. followKeyboard has
 * moved the page by the time this hears it (core/phone.ts, set up first).
 */
export function useViewChanges(): number {
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const visible = window.visualViewport;
    if (!visible) return;
    const changed = () => setChanges((times) => times + 1);
    visible.addEventListener("resize", changed);
    visible.addEventListener("scroll", changed);
    return () => {
      visible.removeEventListener("resize", changed);
      visible.removeEventListener("scroll", changed);
    };
  }, []);
  return changes;
}
