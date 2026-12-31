import { type CSSProperties, type FocusEvent, memo, useEffect, useRef, useState } from "react";
import type { User } from "../../../generated/User";
import type { ListModel } from "../../core/list";
import { type FoldedLine, foldedText, type OpenLine, openLineSays, openText, type ServerHeader } from "../../core/servers";
import { onPhone } from "../../core/phone";
import { lineProblem } from "../../core/you";
import { Icon, IconButton, MarkerCluster, Menu, type MenuAnchor, type MenuCloseReason, type MenuItem, Name, TextField, useHold, VoiceGlyph } from "../../kit";
import { markerFor } from "../markers";
import { boxOf, HeldSheet } from "./HeldSheet";
import { bodyActions, type Fold, ServerBody, type ServerBodyActions } from "./ServerBody";
import "./ServerSection.css";

/** One server, as the list with several servers shows it. */
export interface ServerListing extends ServerBodyActions {
  /** The server's address: the key everything is filed under. */
  id: string;
  name: string;
  /** The server's color: the host's accent palette key (a key, never a value), or none. */
  accent: string | null;
  model: ListModel;
  /** What its header and the line under it say (core/servers.ts). */
  header: ServerHeader;
  /** No chimes, no bold, no arrival cards for this server. Knocks still get through. */
  quiet: boolean;
  /** Who is talking right now, for the voice glyphs. */
  speaking?: ReadonlySet<string>;
  /** Change your status line on this server; answers with a problem in words, or null. */
  saveLine?: (line: string) => Promise<string | null>;
}

/**
 * A server that needs a newer app than this one (#793): Linger isn't
 * connected to it, so there's nothing in it to show, only that it's there.
 */
export interface BlockedListing {
  /** The server's address. */
  id: string;
  /** Its name, or its address when it hasn't said it this launch. */
  name: string;
  accent: string | null;
}

/** A palette key becomes a color only through the generated palette. */
export function serverColor(accent: string | null): CSSProperties {
  const key = accent && /^[a-z]{2,16}$/.test(accent) ? accent : "slate";
  return { "--server": `var(--name-${key})` } as CSSProperties;
}

/**
 * A server's section of the list (docs/design/buddy-list.md, "Several
 * servers"), like an AIM buddy group. Its header folds it, and stays pinned
 * while you scroll through a long one. Folded, it still shows its lights: the
 * name, bold when something inside is new, the dots of who's on, and one
 * plain line. Open, the line is who you are there when that's news, and the
 * section holds the server's rooms, DMs and people. The menu holds your
 * profile there, Quiet and the order.
 */
export const ServerSection = memo(function ServerSection({
  listing,
  index,
  folded,
  headings,
  first,
  last,
  onToggle,
  onFold,
  onQuiet,
  onMove,
  onProfile,
  topName,
}: {
  listing: ServerListing;
  /** Its place in your order, for ids. */
  index: number;
  folded: boolean;
  /** Which headings inside it are folded. */
  headings: ReadonlySet<Fold>;
  first: boolean;
  last: boolean;
  /**
   * Each takes the server, so the list hands every section the same ones:
   * a section is drawn again only when its own server changes (#533).
   */
  onToggle: (server: string, index: number) => void;
  onFold: (server: string, heading: Fold) => void;
  onQuiet?: (server: string, quiet: boolean) => void;
  onMove?: (server: string, by: -1 | 1) => void;
  /** Settings → Profile for who you are on this server (#719). */
  onProfile?: (server: string) => void;
  /** Your name at the top of the list: open, the line under the header says yours here only when it's another (#719). */
  topName?: string | null;
}) {
  const { id, name, header, quiet } = listing;
  const bodyId = `nx-srv-${index}-body`;
  // Where it was opened from, and whether that was its header held on the
  // phone (#704) rather than its ⋯.
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; held: boolean } | null>(null);
  // The menu's button, for focus to come back to when the menu closes.
  const menuSlot = useRef<HTMLSpanElement | null>(null);
  const toggleButton = useRef<HTMLButtonElement | null>(null);
  const backToMenuButton = () => menuSlot.current?.querySelector("button")?.focus();
  const backFrom = (held: boolean) => (held ? toggleButton.current?.focus() : backToMenuButton());

  // The line under the header goes once it has nothing to say (#719): your
  // status cleared from it, say. Focus that was in it goes to the header,
  // not off the page; focus anywhere else, or none, stays as it was, so a
  // status cleared elsewhere moves nothing. A focused button that goes
  // takes no blur with it, so the last focus in or out of the line says.
  const lineSays = !folded && header.open !== null && openLineSays(header.open, topName ?? null);
  const lineSaid = useRef(lineSays);
  const focusInLine = useRef(false);
  useEffect(() => {
    const focused = document.activeElement;
    if (lineSaid.current && !lineSays && focusInLine.current && (focused === null || focused === document.body)) toggleButton.current?.focus();
    if (!lineSays) focusInLine.current = false;
    lineSaid.current = lineSays;
  }, [lineSays]);

  const items: MenuItem[] = [];
  // Not until the server has said who you are: Settings would wait for it.
  if (onProfile && header.open !== null) items.push({ id: "profile", label: "Edit your profile here", icon: "tag", onSelect: () => onProfile(id) });
  if (onQuiet) items.push({ id: "quiet", label: "Quiet", icon: "quiet", checked: quiet, onSelect: () => onQuiet(id, !quiet) });
  if (onMove && !first) items.push({ id: "up", label: "Move up", icon: "up", onSelect: () => onMove(id, -1) });
  if (onMove && !last) items.push({ id: "down", label: "Move down", icon: "down", onSelect: () => onMove(id, 1) });

  // On the phone the header is held for what its ⋯ has, which shows only
  // where there's hover or a keyboard (#704); a tap still folds it.
  const phone = onPhone();
  const holder = useHold(
    () => {
      if (toggleButton.current) setMenu({ anchor: boxOf(toggleButton.current), held: true });
    },
    (target) => toggleButton.current?.contains(target) ?? false,
    phone && items.length > 0,
  );
  const closeMenu = (reason: MenuCloseReason | "select") => {
    const held = menu?.held ?? false;
    setMenu(null);
    // A choice made with a finger on the phone leaves the focus alone.
    if (reason === "escape" || reason === "tab" || (reason === "select" && !phone)) backFrom(held);
  };
  const menuItems = items.map((item) => ({
    ...item,
    onSelect: () => {
      item.onSelect();
      closeMenu("select");
    },
  }));

  // Folded over a DM you haven't read, the header is lit (#291) and says so.
  const lit = folded && header.lit;
  const toggleLabel = [name, lit ? "a DM for you" : header.fresh ? "something new" : null, quiet ? "quiet" : null].filter(Boolean).join(", ");

  return (
    <section
      className="nx-srv"
      aria-label={name}
      data-folded={folded ? "yes" : undefined}
      data-quiet={quiet ? "yes" : undefined}
      style={serverColor(listing.accent)}
    >
      <div className="nx-srv-top">
      <div className="nx-srv-head" data-holdable={holder ? "yes" : undefined} {...holder}>
        <button
          ref={toggleButton}
          type="button"
          className="nx-srv-toggle"
          data-lit={lit ? "yes" : undefined}
          aria-expanded={!folded}
          aria-controls={bodyId}
          aria-label={toggleLabel}
          onClick={() => onToggle(id, index)}
        >
          <span className="nx-srv-caret" aria-hidden="true">
            <Icon name="caret" size="sm" />
          </span>
          <span className="nx-srv-slot" aria-hidden="true">
            <span className="nx-srv-mark" />
          </span>
          <span className="nx-srv-title">
            <span className="nx-srv-name" data-fresh={header.fresh ? "yes" : undefined}>
              {name}
            </span>
            {quiet ? (
              <span className="nx-srv-quiet" title="Quiet: no chimes, no bold, no arrival cards">
                <Icon name="quiet" size="sm" />
              </span>
            ) : null}
            <span className="nx-srv-dots">
              <MarkerCluster people={header.dots.map(({ user, state }) => markerFor(user, state))} max={16} />
            </span>
          </span>
        </button>
        {items.length > 0 ? (
          // Open from a held header, the sheet isn't the ⋯'s, so it stays out of sight.
          <span ref={menuSlot} className="nx-srv-menu" data-open={menu && !menu.held ? "yes" : undefined}>
            <IconButton
              icon="more"
              label={`${name} options`}
              size="sm"
              expanded={menu !== null && !menu.held}
              onClick={(event) => setMenu({ anchor: boxOf(event.currentTarget), held: false })}
            />
          </span>
        ) : null}
        {/* Inside the header, so the click a held finger leaves behind on its sheet is caught there. */}
        {menu ? (
          phone ? (
            <HeldSheet label={`${name} options`} head={name} items={menuItems} anchor={menu.anchor} onClose={closeMenu} />
          ) : (
            <Menu label={`${name} options`} items={menuItems} anchor={menu.anchor} onClose={closeMenu} />
          )
        ) : null}
      </div>

      {folded ? (
        <p className="nx-srv-line" data-kind={header.folded.kind}>
          <span className="nx-srv-line-icon" aria-hidden="true">
            {header.folded.kind === "voice" ? (
              <VoiceGlyph speaking={isTalking(header.folded, listing.speaking)} />
            ) : null}
          </span>
          <span className="nx-srv-line-text" data-text={foldedText(header.folded)}>
            <Folded line={header.folded} />
          </span>
        </p>
      ) : header.open && lineSays ? (
        <YouHere line={header.open} saveLine={listing.saveLine} onFocusIn={(inside) => (focusInLine.current = inside)} />
      ) : null}
      </div>

      {folded ? null : (
        <div id={bodyId} className="nx-srv-body">
          <ServerBody
            server={id}
            model={listing.model}
            folded={headings}
            onFold={onFold}
            speaking={listing.speaking}
            idPrefix={`s${index}-`}
            serverName={name}
            {...bodyActions(listing)}
            onEditProfile={onProfile ? () => onProfile(id) : undefined}
          />
        </div>
      )}

    </section>
  );
});

/**
 * A server that needs a newer app (#793), in the list with the rest: its
 * header, dimmed, with no dots (nobody's known to be on, since Linger isn't
 * connected) and "needs a newer Linger" where the folded line goes. Nothing
 * opens: the foot says what to do.
 */
export const BlockedSection = memo(function BlockedSection({ listing }: { listing: BlockedListing }) {
  return (
    <section className="nx-srv" aria-label={listing.name} data-folded="yes" data-blocked="yes" style={serverColor(listing.accent)}>
      <div className="nx-srv-top">
        <div className="nx-srv-head">
          <div className="nx-srv-toggle">
            <span className="nx-srv-caret" aria-hidden="true" />
            <span className="nx-srv-slot" aria-hidden="true">
              <span className="nx-srv-mark" />
            </span>
            <span className="nx-srv-title">
              <span className="nx-srv-name">{listing.name}</span>
            </span>
          </div>
        </div>
        <p className="nx-srv-line" data-kind="blocked">
          <span className="nx-srv-line-icon" aria-hidden="true" />
          <span className="nx-srv-line-text">needs a newer Linger</span>
        </p>
      </div>
    </section>
  );
});

function isTalking(line: FoldedLine, speaking: ReadonlySet<string> | undefined): boolean {
  return line.kind === "voice" && speaking !== undefined && line.people.some((user) => speaking.has(user.id));
}

/**
 * Names in a sentence, each in its own face: "Eli", "Eli and Jules", "Eli,
 * Jules and others". One shape for one name or two, each keyed by its
 * person, so a name still in the line keeps its Shimmer's rest when
 * somebody joins or the order changes, and only somebody new crosses (#532).
 */
function Names({ people, more }: { people: readonly User[]; more: boolean }) {
  const [first, second] = people;
  if (!first) return null;
  return (
    <>
      <Name key={first.id} person={first} size="inline" shine="list" />
      {second ? (more ? ", " : " and ") : null}
      {second ? <Name key={second.id} person={second} size="inline" shine="list" /> : null}
      {more ? " and others" : null}
    </>
  );
}

/** Between two parts of a line: real spaces, so it reads as a pause and copies as words. */
const Sep = () => <span className="nx-srv-sep">{" · "}</span>;

/** A folded server's one line (core/servers.ts `foldedText` says the same in plain words). */
function Folded({ line }: { line: FoldedLine }) {
  switch (line.kind) {
    case "voice":
      return (
        <>
          {line.people.length > 0 ? (
            <>
              <Names people={line.people} more={false} /> in <b className="nx-srv-room">{line.room}</b>
            </>
          ) : (
            <>
              <b className="nx-srv-room">{line.room}</b> in voice
            </>
          )}
          {line.seats ? (
            <>
              <Sep />
              {line.seats}
            </>
          ) : null}
        </>
      );
    case "room":
      return (
        <>
          <Names people={line.people} more={line.more} /> in <b className="nx-srv-room">{line.room}</b>
        </>
      );
    case "quiet":
      return line.up.length === 0 ? (
        <>quiet</>
      ) : (
        <>
          quiet
          <Sep />
          <Names people={line.up} more={line.more} />
          {line.up.length === 1 && !line.more ? "'s up" : " are up"}
        </>
      );
  }
}

/**
 * An open server's line: who you are there and your status there, which you
 * can change from here (with several servers the top card only holds what's
 * true everywhere). Drawn only when it says something (`openLineSays`).
 */
function YouHere({ line, saveLine, onFocusIn }: { line: OpenLine; saveLine?: (line: string) => Promise<string | null>; onFocusIn?: (inside: boolean) => void }) {
  // Whether focus is in the line, for the section to know when it goes.
  const focusing = {
    onFocus: () => onFocusIn?.(true),
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) onFocusIn?.(false);
    },
  };
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);

  const stop = () => {
    setEditing(false);
    setProblem(null);
    requestAnimationFrame(() => button.current?.focus());
  };
  const save = async () => {
    if (!saveLine || busy) return;
    const tooLong = lineProblem(draft);
    if (tooLong) {
      setProblem(tooLong);
      return;
    }
    setBusy(true);
    const refused = await saveLine(draft);
    setBusy(false);
    if (refused) setProblem(refused);
    else stop();
  };

  if (editing) {
    return (
      <div
        className="nx-srv-edit"
        {...focusing}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            stop();
          }
        }}
      >
        <TextField
          label={`Your status as ${line.me.display_name}`}
          hideLabel
          value={draft}
          onChange={setDraft}
          placeholder="What's up?"
          size="sm"
          italic
          autoFocus
          error={problem ?? undefined}
          onEnter={() => void save()}
        />
      </div>
    );
  }

  const away = line.away !== null;
  const words = (
    <>
      <span className="nx-srv-you-is">
        you're <Name person={line.me} size="inline" shine="list" /> here
      </span>
      {away || line.status ? (
        <>
          <Sep />
          <span className="nx-srv-you-status" data-away={away ? "yes" : undefined}>
            {away ? `“${line.away}”` : line.status}
          </span>
        </>
      ) : null}
    </>
  );

  return (
    <p className="nx-srv-line" data-kind="you" {...focusing}>
      <span className="nx-srv-line-icon" aria-hidden="true" />
      {saveLine && !away ? (
        <button
          ref={button}
          type="button"
          className="nx-srv-line-text nx-srv-you"
          aria-label={`${openText(line)}. Change your status here`}
          onClick={() => {
            setDraft(line.status ?? "");
            setProblem(null);
            setEditing(true);
          }}
        >
          {words}
        </button>
      ) : (
        <span className="nx-srv-line-text">{words}</span>
      )}
    </p>
  );
}
