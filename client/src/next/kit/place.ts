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
 * The part of the window a floating box may use: a band from `top`,
 * `height` tall, in the anchor's frame (`getBoundingClientRect`'s).
 */
export interface View {
  top: number;
  width: number;
  height: number;
  /**
   * What turns a place in that frame into a `position: fixed` top. Zero but
   * on an iPhone with its keyboard up: the page slides up out of sight, and
   * WebKit measures from the screen while it draws a fixed box from where
   * the page was, so the list offered after an `@` was drawn the keyboard's
   * height above the box (a friend's iPhone, 2026-12-18). Only `OptionList`
   * adds it, since only it places itself again as the page slides back: a
   * menu, and the card it may open from, are drawn without it, together.
   */
  shift: number;
}

/**
 * A phone's page body, which styles/phone.css holds to the part of the
 * screen you can see (`followKeyboard` in core/phone.ts), padded clear of
 * the status bar, a cutout and the gesture bar.
 */
export interface HeldBody {
  /** Its `top`, as `position: fixed` places it (`--phone-top`). */
  fixedTop: number;
  /** Its top and bottom, where `getBoundingClientRect` measures them. */
  top: number;
  bottom: number;
  paddingTop: number;
  paddingBottom: number;
}

/**
 * The part of the window a floating box may use. A computer's is the whole
 * window. A phone's keyboard covers the bottom of the page rather than
 * shortening it, so measured by the whole page, the room under the message
 * box was the keyboard's, and the people offered after an `@` opened under
 * it. There the body says what's visible, since it's held there, in the
 * same frame as the anchor whichever way the phone's web view measures,
 * and how that frame lines up with `position: fixed`.
 */
export function visibleView(width: number, height: number, body: HeldBody | null): View {
  if (body === null) return { top: 0, width, height, shift: 0 };
  const top = body.top + body.paddingTop;
  return { top, width, height: Math.max(0, body.bottom - body.paddingBottom - top), shift: body.fixedTop - body.top };
}

/** The body as `visibleView` takes it, or null when it isn't held: a computer's isn't. */
function heldBody(page: Document): HeldBody | null {
  const style = getComputedStyle(page.body);
  const fixedTop = Number.parseFloat(style.top);
  if (style.position !== "fixed" || !Number.isFinite(fixedTop)) return null;
  const { top, bottom } = page.body.getBoundingClientRect();
  return { fixedTop, top, bottom, paddingTop: Number.parseFloat(style.paddingTop), paddingBottom: Number.parseFloat(style.paddingBottom) };
}

/** This page's view (`visibleView`). */
export function pageView(): View {
  return visibleView(window.innerWidth, window.innerHeight, onPhone() ? heldBody(document) : null);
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
 * the window you can see (`visibleView`). The anchor and the place it
 * answers are in the view's frame; a fixed box adds the view's `shift`.
 *
 * `view` is a parameter so the rule can be tested without a window.
 */
export function placeBeside(
  anchor: Anchor,
  size: { width: number; height: number },
  align: "start" | "end",
  view: View = pageView(),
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
