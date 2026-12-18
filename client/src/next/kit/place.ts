import { onPhone } from "../core/phone";

/**
 * Where something that floats goes beside what opened it (lessons L-06 and
 * L-11): one rule for every menu and list in the kit, so none of them can
 * cover its trigger or run off the part of the window you can see.
 */

/** Distance from the trigger, and the closest a floating box may come to the window's edge. */
export const GAP = 4;
export const EDGE = 8;

/** What it floats beside: the trigger's box in the window. */
export interface Anchor {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

/**
 * The part of the window a floating box may use, in the same frame as the
 * anchor and `position: fixed`: a band from `top`, `height` tall.
 */
export interface View {
  top: number;
  width: number;
  height: number;
}

/** The part of `Window` that `visibleView` needs, so tests can hand it a plain one. */
export interface Viewed {
  innerWidth: number;
  innerHeight: number;
  visualViewport: { offsetTop: number; height: number } | null;
}

/**
 * The part of the window a floating box may use. A computer's is the whole
 * window. A phone's keyboard covers the bottom of the page rather than
 * shortening it, and the page is held to the part above it
 * (`followKeyboard` in core/phone.ts), so there that part is the window:
 * measured by the whole page, the room under the message box was the
 * keyboard's, and the people offered after an `@` opened under it.
 */
export function visibleView(page: Viewed, phone: boolean): View {
  const visible = phone ? page.visualViewport : null;
  return visible
    ? { top: visible.offsetTop, width: page.innerWidth, height: visible.height }
    : { top: 0, width: page.innerWidth, height: page.innerHeight };
}

export interface Placement {
  top: number;
  left: number;
  /**
   * The most height it may take where it went. Only less than its own height
   * when the view has no room for it either way; a list then scrolls rather
   * than run off the edge or over its trigger.
   */
  room: number;
}

/**
 * Below the anchor, or above when there's no room below. With no room
 * either way, it takes the side with more. Its `start` or `end` edge lines
 * up with the anchor's, and it always stays inside the view: the part of
 * the window you can see (`visibleView`).
 *
 * `view` is a parameter so the rule can be tested without a window.
 */
export function placeBeside(
  anchor: Anchor,
  size: { width: number; height: number },
  align: "start" | "end",
  view: View = visibleView(window, onPhone()),
): Placement {
  const roomBelow = Math.max(0, view.top + view.height - EDGE - (anchor.bottom + GAP));
  const roomAbove = Math.max(0, anchor.top - GAP - (view.top + EDGE));
  const below = size.height <= roomBelow || (size.height > roomAbove && roomBelow >= roomAbove);
  const room = below ? roomBelow : roomAbove;
  const height = Math.min(size.height, room);
  const top = below ? anchor.bottom + GAP : anchor.top - GAP - height;
  const wanted = align === "end" ? anchor.right - size.width : anchor.left;
  const left = Math.max(EDGE, Math.min(wanted, view.width - EDGE - size.width));
  return { top, left, room };
}
