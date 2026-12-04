import { type FocusEvent, type MouseEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";
import { Icon, type IconName } from "./Icon";
import { BookMark, GroupMarker, HashMark, Marker, MarkerSlot, type MarkerPerson } from "./Marker";
import { TooltipBubble } from "./Tooltip";
import { useHold } from "./useHold";
import "./Row.css";

/** What sits in a row's lead column. */
export type RowLead =
  | { kind: "person"; person: MarkerPerson; typing?: boolean }
  | { kind: "group"; people: MarkerPerson[] }
  | { kind: "room" }
  /** A board's book, where a room has its # (SPEC §4.21). */
  | { kind: "board" }
  /** A mark of its own, like the flag on the host's "A report to look at" (T-1605). */
  | { kind: "icon"; icon: IconName }
  /** An emoji, as the `:` list in the message box offers it (#359). */
  | { kind: "emoji"; glyph: string }
  /** A server's own emoji's picture (#359). Decorative: the row's title names it. */
  | { kind: "picture"; url: string }
  | { kind: "none" };

export interface RowProps {
  lead: RowLead;
  /** One line (32px) or two (48px). Fixed either way. */
  lines: "one" | "two";
  /** The first line: usually a `Name`, or a room's name. */
  title: ReactNode;
  /** The second line of a two-line row: a status, an away message. */
  detail?: ReactNode;
  /** Draw the second line in the warm away color. */
  away?: boolean;
  /**
   * Show the whole second line in a tooltip on hover or keyboard focus, when
   * the row has had to cut it short (#351: a person's whole status, without
   * opening anything). It's in the row's text already for assistive
   * technology, so the tooltip is for eyes only. A one-line row with a
   * `detail` (one line per person, #197) has no second line to cut, so its
   * tooltip shows whenever there's a detail; its `label` should say it.
   */
  detailTip?: boolean;
  /** A short faint note at the end of the first line: "in #general". */
  note?: string;
  /** Small marks right after the title, like a voice glyph beside a name. */
  trailing?: ReactNode;
  /** Small marks at the end of the first line, like who's in a room. */
  end?: ReactNode;
  /**
   * Up to three `IconButton`s (size sm or md) shown on hover, where the
   * pointer can hover, and on keyboard focus. The row's text makes room for
   * them; they never cover it. A finger's tap never shows them: an iPhone
   * takes a tap that shows something to press as a hover only, and the row
   * didn't open until a second tap (#704). The phone holds the row for
   * them instead (`hold`).
   */
  actions?: ReactNode[];
  /**
   * Held with a finger, on the phone (SPEC §4.15, #704): `onHold` raises
   * the row's actions some other way, a `Menu` sheet, which the caller hands
   * back as `raised` while it's up. Drawn inside the row, it's where the
   * click a lifted finger leaves behind is caught, so that click chooses
   * nothing. A tap still activates the row.
   */
  hold?: { onHold: (button: HTMLButtonElement) => void; raised?: ReactNode };
  /** Something new here: the title goes bold. Weight only, never a count. */
  fresh?: boolean;
  /**
   * Something new that's addressed to you, a DM (#291): the row is lit in
   * the lamp, a soft fill and a thin edge, as well as bold. Never a count.
   */
  lit?: boolean;
  /** This row's card or window is open. */
  selected?: boolean;
  /** A knock just went to this person: the row gives one small shake (none for reduced motion). */
  knocked?: boolean;
  /** The accessible name, when the visible text isn't enough on its own. */
  label?: string;
  /** Shown but not usable for now, like people once a picker is full. */
  disabled?: boolean;
  onActivate?: (event: MouseEvent<HTMLButtonElement>) => void;
  onDoubleActivate?: (event: MouseEvent<HTMLButtonElement>) => void;
  /**
   * One choice in a listbox (`OptionList`) instead of a button. The keyboard
   * stays in the text box that owns the list, so the row never takes focus:
   * `active` is the choice that box has highlighted, and a click picks it.
   */
  option?: { id: string; active: boolean; onPick: () => void };
}

function Lead({ lead }: { lead: RowLead }) {
  switch (lead.kind) {
    case "person":
      return (
        <MarkerSlot>
          <Marker color={lead.person.color} state={lead.person.state} typing={lead.typing} />
        </MarkerSlot>
      );
    case "group":
      return (
        <MarkerSlot>
          <GroupMarker people={lead.people} />
        </MarkerSlot>
      );
    case "room":
      return (
        <MarkerSlot>
          <HashMark />
        </MarkerSlot>
      );
    case "board":
      return (
        <MarkerSlot>
          <BookMark />
        </MarkerSlot>
      );
    case "icon":
      return (
        <MarkerSlot>
          <Icon name={lead.icon} size="sm" />
        </MarkerSlot>
      );
    case "emoji":
      return (
        <MarkerSlot>
          <span className="nx-row-emoji" aria-hidden="true">
            {lead.glyph}
          </span>
        </MarkerSlot>
      );
    case "picture":
      return (
        <MarkerSlot>
          <img className="nx-row-picture" src={lead.url} alt="" draggable={false} />
        </MarkerSlot>
      );
    case "none":
      return <MarkerSlot />;
  }
}

/**
 * The list row: rooms, DMs, people, pickers. Every row has the same anatomy —
 * a fixed lead column, a fixed-height name line, an optional fixed-height
 * second line — so names line up and gaps are even by construction.
 */
export function Row({
  lead,
  lines,
  title,
  detail,
  away = false,
  detailTip = false,
  note,
  trailing,
  end,
  actions,
  hold,
  fresh = false,
  lit = false,
  selected = false,
  knocked = false,
  label,
  disabled = false,
  onActivate,
  onDoubleActivate,
  option,
}: RowProps) {
  const count = Math.min(actions?.length ?? 0, 3);
  // A row nothing happens to: no tap, double tap, hold or tooltip.
  const plain = onActivate === undefined && onDoubleActivate === undefined && hold === undefined && !(detailTip && detail);
  const detailNode = useRef<HTMLSpanElement | null>(null);
  const [tipAt, setTipAt] = useState<HTMLElement | null>(null);
  const main = useRef<HTMLButtonElement | null>(null);
  const holder = useHold(
    () => {
      if (main.current) hold?.onHold(main.current);
    },
    (target) => main.current?.contains(target) ?? false,
    hold !== undefined && !disabled && option === undefined,
  );
  // The second line, cut short where it shows, or not shown at all in a
  // one-line row: either way the tooltip is the way to read it.
  const cut = () => {
    if (lines === "one") return true;
    const node = detailNode.current;
    return node !== null && node.scrollWidth > node.clientWidth + 1;
  };
  const tip =
    detailTip && detail
      ? {
          // A finger is "over" the row only while it's down, which is a
          // tap or a hold, not a look (#704).
          onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
            if (event.pointerType !== "touch" && cut()) setTipAt(event.currentTarget);
          },
          onPointerLeave: () => setTipAt(null),
          onFocus: (event: FocusEvent<HTMLButtonElement>) => {
            if (event.currentTarget.matches(":focus-visible") && cut()) setTipAt(event.currentTarget);
          },
          onBlur: () => setTipAt(null),
        }
      : {};
  const text = (
    <span className="k-row-text" data-kit-row-text="">
      <span className="k-row-top">
        <span className="k-row-title">{title}</span>
        {trailing ? <span className="k-row-trailing">{trailing}</span> : null}
        {note ? <span className="k-row-note">{note}</span> : null}
        {end ? <span className="k-row-end">{end}</span> : null}
      </span>
      {/* No second line to show: the row keeps its height and the name sits level with the marker. */}
      {lines === "two" && detail ? (
        <span className="k-row-detail" data-away={away ? "yes" : undefined} ref={detailNode}>
          {detail}
        </span>
      ) : null}
    </span>
  );
  if (option) {
    return (
      <li
        className="k-row"
        data-kit="Row"
        data-row-kind={lines}
        data-active={option.active ? "yes" : undefined}
        role="option"
        id={option.id}
        aria-selected={option.active}
        aria-label={label}
        onClick={option.onPick}
      >
        <span className="k-row-main">
          <Lead lead={lead} />
          {text}
        </span>
      </li>
    );
  }
  return (
    <li
      className="k-row"
      data-kit="Row"
      data-row-kind={lines}
      data-actions={count || undefined}
      data-fresh={fresh ? "yes" : undefined}
      data-lit={lit ? "yes" : undefined}
      data-selected={selected ? "yes" : undefined}
      data-knocked={knocked ? "yes" : undefined}
      data-holdable={holder ? "yes" : undefined}
      {...holder}
    >
      {plain ? (
        // Nothing to do here, only something to read: not a button, so a
        // screen reader doesn't announce one and the keyboard doesn't stop
        // on it (#819). A list of names, as people in a conversation are.
        <div className="k-row-main" data-plain="">
          <Lead lead={lead} />
          {text}
        </div>
      ) : (
        <button
          ref={main}
          type="button"
          className="k-row-main"
          aria-label={label}
          aria-current={selected || undefined}
          disabled={disabled}
          onClick={onActivate}
          onDoubleClick={onDoubleActivate}
          {...tip}
        >
          <Lead lead={lead} />
          {text}
        </button>
      )}
      {count > 0 ? <span className="k-row-actions">{actions?.slice(0, 3)}</span> : null}
      {tipAt ? <TooltipBubble anchor={tipAt}>{detail}</TooltipBubble> : null}
      {hold?.raised ?? null}
    </li>
  );
}

/** A list of rows, with a name for assistive technology. */
export function RowList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="k-rows" data-kit="RowList" data-kit-list="" aria-label={label}>
      {children}
    </ul>
  );
}
