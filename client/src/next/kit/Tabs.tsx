import { type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./icons";
import { IconButton } from "./IconButton";
import { Marker, type MarkerPerson } from "./Marker";
import { VoiceGlyph } from "./VoiceGlyph";
import "./Tabs.css";

/** A press has to travel this far along the row before it's a drag and not a click. */
const DRAG_START_PX = 4;

/**
 * How far one line of a wheel goes along the row, for a wheel that counts in
 * lines rather than pixels (`WheelEvent.deltaMode` 1). A page is the row's width.
 */
const WHEEL_LINE_PX = 40;

/** A palette key becomes a color only through the generated palette. */
function stripeStyle(key: string | undefined): CSSProperties | undefined {
  if (!key || !/^[a-z]{2,16}$/.test(key)) return undefined;
  return { "--tab-stripe": `var(--name-${key})` } as CSSProperties;
}

/** What leads a tab's title: a room's #, a one-to-one DM's person, or the icon of a tab that isn't a conversation (Media, Search). */
export type TabLead = { kind: "room" } | { kind: "person"; person: MarkerPerson } | { kind: "icon"; icon: IconName };

export interface TabItem {
  id: string;
  /** What the tab shows: a room's name (the # comes from `lead`), a DM's people. */
  title: ReactNode;
  lead?: TabLead;
  /** The tab's accessible name, like "#general" or "DM with Jules". */
  label: string;
  /** Something new arrived while another tab was showing: bold, never a count. */
  fresh?: boolean;
  /**
   * Something new that's addressed to you, a DM (#291), while another tab is
   * showing: the tab is lit in the lamp, as well as bold. Never a count.
   */
  lit?: boolean;
  /**
   * A person opened from the list, until it's kept (#351): the title is in
   * italics, since the next person opened takes this tab's place.
   */
  preview?: boolean;
  /** Voice here: `mine` when you're in it, `others` when only others are. */
  voice?: "mine" | "others";
  speaking?: boolean;
  closable?: boolean;
  /**
   * With several servers, the server's palette key (never a color value): a
   * thin stripe along the tab's top says which server it belongs to.
   */
  stripe?: string;
}

export interface TabStripProps {
  /** The tab list's accessible name, like "Conversations". */
  label: string;
  tabs: TabItem[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  /** Drag a tab along the row to here (its new place, from 0). Leave out for tabs that don't move. */
  onMove?: (id: string, to: number) => void;
  /** The id prefix of the panels the tabs control, for `aria-controls`. */
  panelIdPrefix?: string;
}

/**
 * A row of tabs, like a browser's. Keyboard: arrows move between tabs (and
 * show them), Home and End jump to the ends, Delete closes the focused tab.
 * Only the showing tab is in the tab order; the rest are reached by arrows.
 * When there are more tabs than fit, the row scrolls sideways and keeps the
 * showing tab in view: a mouse's wheel scrolls it, and an arrow at each edge
 * with tabs past it brings the next one in, lit when a lit tab is past it
 * (#979). With `onMove`, a tab can be dragged along the row:
 * the others slide aside to show where it will land, and a press that moves
 * less than a few pixels is still a click. In a `TitleBar`, the row's empty
 * space moves the window and the tabs never do.
 */
export function TabStrip({ label, tabs, activeId, onSelect, onClose, onMove, panelIdPrefix }: TabStripProps) {
  const row = useRef<HTMLDivElement | null>(null);
  const strip = useRef<HTMLDivElement | null>(null);
  // The press that may become a drag: where the pointer and every tab were
  // when it began, and how far the row was scrolled then. The row can scroll
  // under a press or a drag (the wheel, #979), so a drag counts the scroll
  // since as distance travelled: the tab stays under the pointer, and lands
  // where it's let go.
  const pressed = useRef<Held | null>(null);
  const [drag, setDrag] = useState<{ id: string; dx: number; from: number; to: number; step: number } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>, id: string, index: number) => {
    if (!onMove || event.button !== 0 || (event.target instanceof Element && event.target.closest(".k-tab-close"))) return;
    const rects = [...(strip.current?.querySelectorAll<HTMLElement>(".k-tab") ?? [])].map((node) => node.getBoundingClientRect());
    const scroll = strip.current?.scrollLeft ?? 0;
    pressed.current = { id, x: event.clientX, last: event.clientX, scroll, from: index, rects, pointer: event.pointerId, moved: false };
  };
  /** Where a drag has got to: the tab follows the pointer, and the others slide aside. */
  const dragTo = (held: Held) => {
    const dx = held.last - held.x + (strip.current?.scrollLeft ?? held.scroll) - held.scroll;
    const own = held.rects[held.from];
    if (!own) return;
    const center = own.left + own.width / 2 + dx;
    const to = held.rects.filter((rect, index) => index !== held.from && rect.left + rect.width / 2 < center).length;
    const next = held.rects[held.from + 1] ?? held.rects[held.from - 1];
    const gap = next ? Math.abs(next.left - own.left) - (next.left > own.left ? own.width : next.width) : 0;
    setDrag({ id: held.id, dx, from: held.from, to, step: own.width + gap });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = pressed.current;
    if (!held || event.pointerId !== held.pointer) return;
    // No button down: the press was let go where the tabs never heard it (off
    // the tab, or outside the window), so it's over, and so is any drag.
    if ((event.buttons & 1) === 0) {
      onPointerCancel();
      return;
    }
    held.last = event.clientX;
    if (!held.moved) {
      // Only the pointer's own travel starts a drag, not the row scrolling under it.
      if (Math.abs(event.clientX - held.x) < DRAG_START_PX) return;
      held.moved = true;
      // Only now: capturing on the press would take the click from the tab's button.
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    dragTo(held);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const held = pressed.current;
    pressed.current = null;
    if (!held || event.pointerId !== held.pointer || !held.moved) return;
    const landed = drag;
    setDrag(null);
    onSelect(held.id);
    if (landed && landed.to !== landed.from) onMove?.(landed.id, landed.to);
  };
  const onPointerCancel = () => {
    pressed.current = null;
    setDrag(null);
  };
  /** How far a tab slides while another is dragged past it. */
  const shiftOf = (index: number): number => {
    if (!drag) return 0;
    if (index === drag.from) return drag.dx;
    if (drag.from < drag.to && index > drag.from && index <= drag.to) return -drag.step;
    if (drag.to < drag.from && index >= drag.to && index < drag.from) return drag.step;
    return 0;
  };
  const [overflow, setOverflow] = useState<Edges>("none");
  const [litPast, setLitPast] = useState<Edges>("none");

  // Which edges have tabs hidden past them, so the strip can fade those and
  // put an arrow there, and which have a lit tab past them, so that arrow is
  // lit too (#979). A lit tab counts as past an edge once less than half of
  // it shows clear of the arrow.
  const measure = useCallback(() => {
    const node = strip.current;
    if (!node) return;
    const before = node.scrollLeft > 1;
    const after = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
    setOverflow(edgesOf(before, after));
    const [padStart, padEnd] = scrollPadding(node);
    const view = node.getBoundingClientRect();
    let litBefore = false;
    let litAfter = false;
    for (const tab of node.querySelectorAll<HTMLElement>('.k-tab[data-lit="yes"]')) {
      const box = tab.getBoundingClientRect();
      const middle = box.left + box.width / 2;
      if (before && middle < view.left + padStart) litBefore = true;
      if (after && middle > view.right - padEnd) litAfter = true;
    }
    setLitPast(edgesOf(litBefore, litAfter));
  }, []);

  // A tab lit or put out, opened or closed, can change which arrow is lit.
  useLayoutEffect(measure, [measure, tabs, activeId]);

  // Tabs can grow or shrink with the strip the same size: the fonts arriving,
  // or a new text size. That can start or end the overflow, and with it the
  // arrows, so each tab's size is watched too.
  const ids = tabs.map((tab) => tab.id).join("\n");
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    const observer = new ResizeObserver(measure);
    for (const tab of node.querySelectorAll(".k-tab")) observer.observe(tab);
    return () => observer.disconnect();
  }, [measure, ids]);

  // The strip narrowing (the window, or the list beside it) can leave the
  // tab you're on scrolled out past an edge (#512): each change of size
  // brings it back into the strip, moving only the strip, never the page.
  const showing = useRef(activeId);
  showing.current = activeId;
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    measure();
    const observer = new ResizeObserver(() => {
      const tab = node.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(showing.current)}"]`);
      if (tab) {
        const box = tab.getBoundingClientRect();
        const from = box.left - node.getBoundingClientRect().left + node.scrollLeft;
        node.scrollLeft = scrollToShow(node.scrollLeft, node.clientWidth, from, box.width, ...scrollPadding(node));
      }
      measure();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure, tabs.length]);

  useEffect(() => {
    const tab = strip.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId)}"]`);
    tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  // A mouse's wheel turns up and down, and the row only scrolls sideways, so
  // without this a tab past either edge can't be reached with a mouse (#979):
  // up goes toward the first tab, down toward the last. A sideways swipe or
  // wheel already scrolls the row and is left alone, as is Ctrl with the wheel
  // (zoom). A tab being dragged rides along with the pointer while the row
  // scrolls under it (`dragTo`). At an end, the wheel goes on to whatever is
  // under the row. Added by hand rather than as `onWheel`: React may listen to the
  // wheel passively, and then the page under the row would scroll as well.
  // On the row rather than the strip, so it works over the arrows too.
  useEffect(() => {
    const node = strip.current;
    const over = row.current;
    if (!node || !over) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const room = node.scrollWidth - node.clientWidth;
      if (room < 1) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? node.clientWidth : 1;
      const to = Math.min(room, Math.max(0, node.scrollLeft + event.deltaY * unit));
      if (Math.abs(to - node.scrollLeft) < 1) return;
      event.preventDefault();
      node.scrollLeft = to;
    };
    over.addEventListener("wheel", onWheel, { passive: false });
    return () => over.removeEventListener("wheel", onWheel);
  }, []);

  // An edge's arrow brings in the nearest tab that reaches under it, whole
  // and clear of the arrow and its fade, so each press shows one more (#979).
  // A tab too wide for the room between the arrows shows its start first, so
  // its name can be read, and its end at the next press, so every press moves
  // the row on. At once rather than smoothly, as the wheel does: a second
  // press partway through a glide would measure the row mid-way and bring in
  // the same tab again.
  const step = (side: "start" | "end") => {
    const node = strip.current;
    if (!node) return;
    const [padStart, padEnd] = scrollPadding(node);
    const edge = row.current?.querySelector<HTMLElement>(`.k-tabs-edge[data-side="${side}"]`)?.getBoundingClientRect().width ?? 0;
    const view = node.getBoundingClientRect();
    const left = node.scrollLeft;
    const width = node.clientWidth;
    const boxes = [...node.querySelectorAll<HTMLElement>(".k-tab")].map((tab) => {
      const box = tab.getBoundingClientRect();
      return { from: box.left - view.left + left, size: box.width };
    });
    const next = side === "start" ? boxes.filter((box) => box.from < left + edge - 1).pop() : boxes.find((box) => box.from + box.size > left + width - edge + 1);
    if (!next) return;
    const start = Math.max(0, next.from - padStart);
    const end = next.from + next.size - width + padEnd;
    node.scrollLeft = side === "start" ? start : start > left + 1 ? Math.min(start, end) : end;
  };

  const focusTab = (id: string) => {
    strip.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"] [role="tab"]`)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex((tab) => tab.id === activeId);
    if (index < 0 || tabs.length === 0) return;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else if (event.key === "Delete" && onClose && tabs[index]?.closable !== false) {
      event.preventDefault();
      onClose(activeId);
      return;
    }
    const target = next === null ? undefined : tabs[next];
    if (!target) return;
    event.preventDefault();
    onSelect(target.id);
    focusTab(target.id);
  };

  // The row scrolling under a drag (the wheel) carries the dragged tab along.
  const onStripScroll = () => {
    measure();
    const held = pressed.current;
    if (held?.moved) dragTo(held);
  };

  const before = overflow === "start" || overflow === "both";
  const after = overflow === "end" || overflow === "both";
  const litBefore = litPast === "start" || litPast === "both";
  const litAfter = litPast === "end" || litPast === "both";

  return (
    <div ref={row} className="k-tabs-row" data-kit="TabStrip">
      <div
        ref={strip}
        className="k-tabs"
        role="tablist"
        aria-label={label}
        aria-orientation="horizontal"
        data-overflow={overflow === "none" ? undefined : overflow}
        data-dragging={drag ? "yes" : undefined}
        onKeyDown={onKeyDown}
        onScroll={onStripScroll}
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          const shift = shiftOf(index);
          return (
            <div
              key={tab.id}
              className="k-tab"
              data-tab-id={tab.id}
              data-active={active ? "yes" : undefined}
              data-fresh={tab.fresh && !active ? "yes" : undefined}
              data-lit={tab.lit && !active ? "yes" : undefined}
              data-preview={tab.preview ? "yes" : undefined}
              data-stripe={tab.stripe ? "yes" : undefined}
              data-dragged={drag?.id === tab.id ? "yes" : undefined}
              style={{ ...stripeStyle(tab.stripe), ...(shift === 0 ? {} : { transform: `translateX(${shift}px)` }) }}
              role="presentation"
              // A press on a tab is the tab's, to show it or drag it along the
              // row, never the window's (TitleBar.tsx).
              data-tauri-drag-region="false"
              onPointerDown={(event) => onPointerDown(event, tab.id, index)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerCancel}
            >
              <button
                type="button"
                role="tab"
                className="k-tab-main"
                data-kit="Tab"
                data-kit-control=""
                aria-selected={active}
                aria-label={tab.label}
                aria-controls={panelIdPrefix ? `${panelIdPrefix}${tab.id}` : undefined}
                tabIndex={active ? 0 : -1}
                onClick={() => onSelect(tab.id)}
              >
                {tab.lead?.kind === "person" ? <Marker {...tab.lead.person} size="sm" /> : null}
                {tab.lead?.kind === "icon" ? (
                  <span className="k-tab-icon" aria-hidden="true">
                    <Icon name={tab.lead.icon} size="sm" />
                  </span>
                ) : null}
                <span className="k-tab-title">
                  {tab.lead?.kind === "room" ? (
                    <span className="k-tab-hash" aria-hidden="true">
                      #
                    </span>
                  ) : null}
                  {tab.title}
                </span>
                {tab.voice ? <VoiceGlyph speaking={tab.speaking ?? false} mine={tab.voice === "mine"} /> : null}
              </button>
              {onClose && tab.closable !== false ? (
                <span className="k-tab-close">
                  <IconButton icon="close" label={`Close ${tab.label}`} size="sm" skipTab onClick={() => onClose(tab.id)} />
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      {/* Keyboard users reach every tab with the arrow keys, so these are
          for the pointer only, like a tab's close. */}
      {before ? (
        <span className="k-tabs-edge" data-side="start">
          <IconButton icon="left" label={litBefore ? "More tabs to the left, a DM for you" : "More tabs to the left"} size="sm" tone={litBefore ? "lit" : "plain"} skipTab onClick={() => step("start")} />
        </span>
      ) : null}
      {after ? (
        <span className="k-tabs-edge" data-side="end">
          <IconButton icon="right" label={litAfter ? "More tabs to the right, a DM for you" : "More tabs to the right"} size="sm" tone={litAfter ? "lit" : "plain"} skipTab onClick={() => step("end")} />
        </span>
      ) : null}
    </div>
  );
}

/** A press on a tab that may become a drag (`TabStrip`). */
interface Held {
  id: string;
  /** The pointer's x at the press, and now. */
  x: number;
  last: number;
  /** How far the row was scrolled at the press. */
  scroll: number;
  from: number;
  /** Where every tab was at the press. */
  rects: DOMRect[];
  pointer: number;
  moved: boolean;
}

/** Which edges of the row something is past. */
type Edges = "none" | "start" | "end" | "both";

function edgesOf(before: boolean, after: boolean): Edges {
  return before && after ? "both" : before ? "start" : after ? "end" : "none";
}

/**
 * The strip's scroll padding at its start and end, from Tabs.css: room for
 * an edge's arrow and its fade, which a tab brought into view stays clear of.
 */
function scrollPadding(node: HTMLElement): [number, number] {
  const style = getComputedStyle(node);
  return [Number.parseFloat(style.scrollPaddingLeft) || 0, Number.parseFloat(style.scrollPaddingRight) || 0];
}

/**
 * Where a strip scrolled to `left`, `width` wide, scrolls so a tab from
 * `from` to `from + size` is in it, clear of `padStart` and `padEnd` at its
 * edges: as little as it takes, and not at all when it's already in. A tab
 * wider than the room left shows its start.
 */
function scrollToShow(left: number, width: number, from: number, size: number, padStart = 0, padEnd = 0): number {
  if (from < left + padStart || size >= width - padStart - padEnd) return Math.max(0, from - padStart);
  if (from + size > left + width - padEnd) return from + size - width + padEnd;
  return left;
}
