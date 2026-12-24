import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Theme, ThemeId } from "../core/theme";
import { Icon } from "./Icon";
import { placeBeside } from "./place";
import { Sheet } from "./Sheet";
import { ThemeSample } from "./ThemeSample";
import "./ThemePicker.css";

/** Themes under a small heading: the dark ones, the light ones. */
export interface ThemeGroup {
  heading: string;
  themes: readonly Theme[];
}

const chosen = (box: HTMLElement) => box.querySelector<HTMLElement>('[aria-selected="true"]');

/**
 * Whether all of the row that's on shows in the list. Give or take a pixel: at
 * 125% or 150% the screen's pixels aren't the page's, so where the list is
 * scrolled to is never quite what was asked.
 */
function inSight(box: HTMLElement): boolean {
  const row = chosen(box);
  return row !== null && row.offsetTop >= box.scrollTop - 1 && row.offsetTop + row.offsetHeight <= box.scrollTop + box.clientHeight + 1;
}

/**
 * Scroll the list as little as it takes to show the row that's on: with the
 * heading over a group's first, and the list's own edge under the last.
 */
function reveal(box: HTMLElement): void {
  const row = chosen(box);
  if (!row) return;
  const above = row.previousElementSibling;
  const top = above instanceof HTMLElement && above.getAttribute("role") !== "option" ? above.offsetTop : row.offsetTop;
  const bottom = row.offsetTop + row.offsetHeight + Number.parseFloat(getComputedStyle(box).paddingBottom);
  if (top < box.scrollTop) box.scrollTop = top;
  else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
}

/**
 * The theme, as a drop-down with a small picture of each (#1102): one line in
 * Settings however many there are. A theme is chosen by looking at the app in
 * it, so the arrow keys put each one on as they reach it, and Escape goes back
 * to the one you had. Enter, Tab or a press outside keeps the one that's on.
 *
 * On a phone the list is a `Sheet` that stays up while you tap through
 * themes, over a page dimmed only a little. A tap outside closes it, and Back
 * is the caller's, which is why the caller holds `open`.
 */
export function ThemePicker({
  label,
  value,
  groups,
  onChange,
  open,
  onOpen,
  sheet = false,
}: {
  label: string;
  value: ThemeId;
  groups: readonly ThemeGroup[];
  /** Applied at once, whether it's tried with the keys or picked. */
  onChange: (value: ThemeId) => void;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** On a phone. */
  sheet?: boolean;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  /** The one to go back to: what was on when the list opened. */
  const before = useRef(value);
  const [place, setPlace] = useState<{ top: number; left: number; width: number; maxHeight?: number } | null>(null);
  // In the order they're shown, so the keys go where the eye does.
  const all = groups.flatMap((group) => group.themes);
  const shown = all.find((theme) => theme.id === value) ?? all[0];

  const show = () => {
    before.current = value;
    onOpen(true);
  };
  const close = () => onOpen(false);

  // Beside the button, and still there when the page scrolls or the window
  // changes size under it. Scrolled out of sight, the button takes the list
  // with it: there'd be nothing to be beside. A sheet sits at the bottom, by
  // its style.
  useLayoutEffect(() => {
    if (!open || sheet) {
      setPlace(null);
      return;
    }
    const put = (event?: Event) => {
      const box = list.current;
      const from = button.current?.getBoundingClientRect();
      if (!box || !from) return;
      if (event && event.target instanceof Node && box.contains(event.target)) return;
      if (event && (from.bottom <= 0 || from.top >= window.innerHeight)) {
        onOpen(false);
        return;
      }
      const at = box.scrollTop;
      const seen = inSight(box);
      box.style.maxHeight = "";
      const height = box.offsetHeight;
      const { top, left, room } = placeBeside(from, { width: from.width, height }, "start");
      const maxHeight = room < height ? room : undefined;
      // Put back here, not only through the state: React writes a style only
      // when its value changes, so the same room again would leave it off,
      // and the list's end under the window's.
      box.style.maxHeight = maxHeight === undefined ? "" : `${maxHeight}px`;
      box.scrollTop = at;
      // Less room mustn't hide the row that's on. One scrolled away from stays
      // where it is: you're looking at others.
      if (seen) reveal(box);
      setPlace({ top, left, width: from.width, maxHeight });
    };
    put();
    window.addEventListener("resize", put);
    window.addEventListener("scroll", put, true);
    return () => {
      window.removeEventListener("resize", put);
      window.removeEventListener("scroll", put, true);
    };
  }, [open, sheet, onOpen]);

  // The list takes the keys once it's in place: nothing hidden for measuring
  // can be focused.
  const ready = open && (sheet || place !== null);
  useEffect(() => {
    if (ready) list.current?.focus({ preventScroll: true });
  }, [ready]);

  // Closed, however that came about (a phone's Back is the caller's), the
  // keys go back to the button: the list had them, and went. Unless they're
  // already somewhere else, with whatever was pressed.
  const wasOpen = useRef(open);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (closed && (document.activeElement === null || document.activeElement === document.body)) button.current?.focus({ preventScroll: true });
  }, [open]);

  // The one that's on stays in view as the keys move it.
  useLayoutEffect(() => {
    if (ready && list.current) reveal(list.current);
  }, [ready, value]);

  useEffect(() => {
    if (!open || sheet) return;
    const press = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      // The button closes it itself, with the click this press becomes.
      if (list.current?.contains(event.target) || button.current?.contains(event.target)) return;
      onOpen(false);
    };
    document.addEventListener("pointerdown", press, true);
    return () => document.removeEventListener("pointerdown", press, true);
  }, [open, sheet, onOpen]);

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = all.findIndex((theme) => theme.id === value);
    let next: Theme | undefined;
    if (event.key === "ArrowDown") next = all[(at + 1) % all.length];
    else if (event.key === "ArrowUp") next = all[(at - 1 + all.length) % all.length];
    else if (event.key === "Home") next = all[0];
    else if (event.key === "End") next = all.at(-1);
    else if (event.key === "Escape") {
      // Its own Escape, not the window's: Settings stays open.
      event.preventDefault();
      event.stopPropagation();
      if (value !== before.current) onChange(before.current);
      close();
      return;
    } else if (event.key === "Enter" || event.key === " " || event.key === "Tab") {
      event.preventDefault();
      close();
      return;
    }
    if (!next) return;
    event.preventDefault();
    if (next.id !== value) onChange(next.id);
  };

  const rows = (
    <div
      ref={list}
      id={`${id}-list`}
      className="k-themes"
      data-kit-list=""
      data-sheet={sheet ? "yes" : undefined}
      data-placed={sheet || place ? "yes" : "no"}
      role="listbox"
      aria-label={label}
      aria-activedescendant={shown ? `${id}-${shown.id}` : undefined}
      tabIndex={-1}
      style={place ? { top: place.top, left: place.left, width: place.width, maxHeight: place.maxHeight } : undefined}
      onKeyDown={keys}
    >
      {groups.map((group) => (
        <div key={group.heading} role="group" aria-label={group.heading}>
          <div className="k-themes-heading" aria-hidden="true">
            {group.heading}
          </div>
          {group.themes.map((theme) => (
            <div
              key={theme.id}
              id={`${id}-${theme.id}`}
              className="k-themes-row"
              role="option"
              aria-selected={theme.id === value}
              onClick={() => {
                if (theme.id !== value) onChange(theme.id);
                if (!sheet) close();
              }}
            >
              <ThemeSample theme={theme} />
              <span className="k-themes-name">{theme.name}</span>
              {theme.id === value ? <Icon name="check" size="md" /> : null}
            </div>
          ))}
        </div>
      ))}
    </div>
  );

  return (
    <>
      <button
        ref={button}
        type="button"
        className="k-themes-button"
        data-kit="ThemePicker"
        data-kit-control=""
        data-sheet={sheet ? "yes" : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-label={shown ? `${label}: ${shown.name}` : label}
        onClick={() => (open ? close() : show())}
        onKeyDown={(event) => {
          if (open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          show();
        }}
      >
        {shown ? <ThemeSample theme={shown} /> : null}
        <span className="k-themes-name">{shown?.name}</span>
        <Icon name="caret" size="sm" />
      </button>
      {!open ? null : sheet ? (
        <Sheet clear onClose={close}>
          {rows}
        </Sheet>
      ) : (
        createPortal(rows, document.body)
      )}
    </>
  );
}
