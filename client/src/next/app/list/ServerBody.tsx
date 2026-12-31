import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CardSafety } from "../../core/safety";
import type { PushRoomChoice } from "../../../generated/PushRoomChoice";
import type { RoomId } from "../../../generated/RoomId";
import type { User } from "../../../generated/User";
import { markedName, placeWords } from "../../../lib/boards";
import { hostsHere } from "../../../lib/host";
import { type DmRow, type ListModel, type PersonRow, type RoomRow, splitPeople, splitRooms } from "../../core/list";
import { onPhone } from "../../core/phone";
import { Button, Icon, IconButton, MarkerCluster, type MenuAnchor, type MenuItem, Name, Row, RowList, SectionLabel, VoiceGlyph } from "../../kit";
import { markerFor } from "../markers";
import { useOneLine } from "../useOneLine";
import { useTheirTime } from "../useTheirTime";
import "./ListView.css";
import { NewDmPicker } from "./NewDmPicker";
import { knockOfflineLine, type KnockResult } from "../../core/knock";
import { PersonCard } from "./PersonCard";
import { LeaveGroup, LeaveQuestion, leaveItem } from "../LeaveGroup";
import { boxOf, HeldSheet } from "./HeldSheet";
import { FloatingForm } from "../chat/ReportBlock";
import "../chat/ReportBlock.css";

/** How long a knocked row rests before it can knock again (SPEC §4.9). */
const KNOCKED_MS = 3_000;

/** What one server's part of the list can do. */
export interface ServerBodyActions {
  onOpenRoom?: (id: RoomId) => void;
  onOpenDm?: (id: RoomId) => void;
  /**
   * A person clicked in the list (#351): them beside the list, card on top and
   * your conversation under it, as a preview the next person takes over.
   * `dm` is your DM with them, when you have one.
   */
  onOpenPerson?: (user: User, dm: RoomId | null) => void;
  /** From a person's card: open a DM with them (finding the one you already have). */
  onMessage?: (user: User) => void;
  /** From a person's card: knock (SPEC §4.9). */
  onKnock?: (user: User) => Promise<KnockResult>;
  /** From a person's card: report and block them (T-1605); nothing for you. */
  safetyFor?: (user: User) => CardSafety | undefined;
  /**
   * For the host, while a report is open (T-1605): one lit row at the top,
   * "A report to look at", that opens them. Never how many.
   */
  onReports?: () => void;
  /** From the picker the + on Rooms opens: open the DM with exactly these people; resolves to a problem in words, or null. */
  onStartDm?: (people: User[]) => Promise<string | null>;
  /** From a group's ⋯ menu: leave it (#565); resolves to a problem in words, or null. */
  onLeaveDm?: (id: RoomId) => Promise<string | null>;
  /** The host's way from an empty place to Settings → Hosting (decision 17). */
  onHost?: (section: "rooms" | "invites") => void;
  /**
   * On the phone (#830), from a server that can notify it: a room held
   * raises its notifications on this phone. With them off for this server,
   * its one item is the way to turn them on.
   */
  roomPush?: RoomPush;
  /** The conversation showing beside the list, on this server: its row, or its person's, is marked (#351). */
  showing?: RoomId | null;
}

/**
 * A listing's actions for its body, every one by name. Both lists draw a
 * body from a listing (ServerSection with several servers, ListView with
 * one), and each used to name the actions it passed: one added here could
 * reach neither, as `roomPush` didn't (#888). An action missing below is a
 * type error.
 */
export function bodyActions(from: ServerBodyActions): ServerBodyActions {
  const all: { [K in keyof Required<ServerBodyActions>]: ServerBodyActions[K] } = {
    onOpenRoom: from.onOpenRoom,
    onOpenDm: from.onOpenDm,
    onOpenPerson: from.onOpenPerson,
    onMessage: from.onMessage,
    onKnock: from.onKnock,
    safetyFor: from.safetyFor,
    onReports: from.onReports,
    onStartDm: from.onStartDm,
    onLeaveDm: from.onLeaveDm,
    onHost: from.onHost,
    roomPush: from.roomPush,
    showing: from.showing,
  };
  return all;
}

/** A room's notifications on this phone (#830), for its held menu. */
export interface RoomPush {
  /** Notifications from this server are on, on this phone. */
  on: boolean;
  choice: (room: RoomId) => PushRoomChoice | null;
  /** Resolves to the problem in words, or null. */
  set: (room: RoomId, choice: PushRoomChoice | null) => Promise<string | null>;
  /** Settings → Notifications, for this server. */
  settings: () => void;
}

/** A heading inside a server that folds. */
export type Fold = "rooms" | "more" | "people" | "away" | "others" | "offline";

/**
 * What's folded in a server you haven't touched: Offline, the quiet rooms
 * past eight (decision 22) and, on a big server, everyone you don't talk to
 * (#197). Everything else starts open.
 */
export const STARTS_FOLDED: ReadonlySet<Fold> = new Set<Fold>(["offline", "more", "others"]);

/**
 * The most dots a room's row shows (#197): a full raid looks full, still
 * with no number, as a folded server's header does. A room's name gives way
 * first, ending in "…".
 */
const ROOM_DOTS = 16;

/**
 * One server's places and people (docs/design/buddy-list.md, #351): its
 * rooms with your group DMs after them, then everyone on it, each person
 * once, their DM with you on their row. The whole list with one server, a
 * server's section with several. The person card and the picker for a new
 * group are its own, so each server's are about that server's people.
 *
 * `idPrefix` keeps the ids inside unique when several servers share a window
 * (empty with one server); `serverName`, with several, says which server a
 * list or button belongs to, for assistive technology.
 *
 * Which headings are `folded` is the list's to hold, by `server`: with
 * several servers a folded one's body isn't drawn, and anything held here
 * would go with it (#1113).
 */
export function ServerBody({
  server,
  model,
  folded,
  onFold,
  speaking,
  idPrefix = "",
  serverName,
  onOpenRoom,
  onOpenDm,
  onOpenPerson,
  onMessage,
  onKnock,
  safetyFor,
  onReports,
  onStartDm,
  onLeaveDm,
  onHost,
  roomPush,
  showing = null,
  onEditProfile,
}: ServerBodyActions & {
  /** The server's address, as the list files its folds. */
  server: string;
  model: ListModel;
  folded: ReadonlySet<Fold>;
  /** Folds a heading, or opens it. The same function every time, so a heading isn't drawn again for nothing (#533). */
  onFold: (server: string, fold: Fold) => void;
  /** Who is talking right now, for the voice glyphs. */
  speaking?: ReadonlySet<string>;
  /** From your own row's card (#1129): Settings → Profile, for who you are here. */
  onEditProfile?: () => void;
  idPrefix?: string;
  serverName?: string;
}) {
  // One line per person, a choice in Settings → Appearance (#197). The
  // phone's rows are sized for a thumb, so it keeps two.
  const phone = onPhone();
  const oneLine = useOneLine() && !phone;
  // The host or a co-host (#424): the ways from an empty place to Hosting.
  const host = hostsHere(model.me?.user);
  // One for each heading, the same every time, so a heading isn't drawn again for nothing (#533).
  const toggles = useMemo(
    (): Record<Fold, () => void> => ({
      rooms: () => onFold(server, "rooms"),
      more: () => onFold(server, "more"),
      people: () => onFold(server, "people"),
      away: () => onFold(server, "away"),
      others: () => onFold(server, "others"),
      offline: () => onFold(server, "offline"),
    }),
    [onFold, server],
  );
  const open = (fold: Fold) => !folded.has(fold);
  const talking = (user: User) => speaking?.has(user.id) ?? false;
  const id = (fold: Fold) => `nx-${idPrefix}${fold}`;
  const on = (words: string) => (serverName ? `${words} on ${serverName}` : words);

  // The card that is open, the row it came from, and where that row was.
  const [card, setCard] = useState<{ row: PersonRow; anchor: { top: number; bottom: number }; problem?: string } | null>(null);
  // Who was just knocked, for three seconds: their row gives a shake, and its
  // Knock button rests (SPEC §4.9: an acknowledgement, not a record).
  const [knocked, setKnocked] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const held = timers.current;
    return () => {
      for (const timer of held) window.clearTimeout(timer);
    };
  }, []);
  const knockedOn = (userId: string) => {
    setKnocked((held) => new Set(held).add(userId));
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setKnocked((held) => {
        const next = new Set(held);
        next.delete(userId);
        return next;
      });
    }, KNOCKED_MS);
    timers.current.add(timer);
  };
  const knock = async (user: User): Promise<KnockResult> => {
    const result = (await onKnock?.(user)) ?? { ok: false, problem: "Knocking isn't available here." };
    if (result.ok) knockedOn(user.id);
    return result;
  };
  const opener = useRef<HTMLButtonElement | null>(null);
  const [picking, setPicking] = useState<{ bottom: number } | null>(null);
  const pickerOpener = useRef<HTMLButtonElement | null>(null);
  const everyone = [...model.people.here, ...model.people.away, ...model.people.offline];
  // The open card follows the person as they come and go (#288): coming
  // online brings Knock back while their card is open.
  const cardRow = card ? (everyone.find((row) => row.user.id === card.row.user.id) ?? card.row) : null;
  const closeCard = () => {
    setCard(null);
    // Focus goes back to the row that opened it.
    opener.current?.focus();
  };

  // The same few functions for every row, so a row is drawn again only when
  // what it shows changes (#533): they read the newest of everything else.
  const knockNow = useRef(knock);
  knockNow.current = knock;
  const openPersonNow = useRef(onOpenPerson);
  openPersonNow.current = onOpenPerson;
  const hands = useMemo<PersonHands>(() => {
    const cardFor = (row: PersonRow, rowButton: HTMLButtonElement, problem?: string) => {
      opener.current = rowButton;
      const box = rowButton.getBoundingClientRect();
      setCard({ row, anchor: { top: box.top, bottom: box.bottom }, problem });
    };
    return {
      card: (row, rowButton) => {
        if (rowButton) cardFor(row, rowButton);
      },
      knock: (row, rowButton) =>
        void knockNow.current(row.user).then((result) => {
          // A knock that didn't go says why, on their card.
          if (!result.ok && rowButton) cardFor(row, rowButton, result.problem);
        }),
      activate: (row) => {
        setCard(null);
        openPersonNow.current?.(row.user, row.dm);
      },
    };
  }, []);
  const person = (row: PersonRow) => (
    <PersonItem
      key={row.user.id}
      row={row}
      yours={row.user.id === model.me?.user.id}
      oneLine={oneLine}
      talking={talking(row.user)}
      // Their card is open, or they're showing beside the list (#351).
      selected={card?.row.user.id === row.user.id || (showing !== null && row.dm === showing)}
      knocked={knocked.has(row.user.id)}
      hands={hands}
      holdable={phone}
    />
  );

  const openRoomNow = useRef(onOpenRoom);
  openRoomNow.current = onOpenRoom;
  const openDmNow = useRef(onOpenDm);
  openDmNow.current = onOpenDm;
  const leaveDmNow = useRef(onLeaveDm);
  leaveDmNow.current = onLeaveDm;
  const openRoom = useCallback((id: RoomId) => openRoomNow.current?.(id), []);
  const openDm = useCallback((id: RoomId) => openDmNow.current?.(id), []);
  const leaveDm = useCallback((id: RoomId) => leaveDmNow.current?.(id) ?? Promise.resolve(null), []);
  // A group DM: a small private room, drawn with the rooms (#351).
  const groupRow = (dm: DmRow) => (
    <GroupItem
      key={dm.id}
      dm={dm}
      selected={dm.id === showing}
      holdable={phone}
      onOpen={onOpenDm ? openDm : undefined}
      onLeave={onLeaveDm ? leaveDm : undefined}
    />
  );
  const rooms = splitRooms(model.rooms);
  const roomRow = (room: RoomRow) => (
    <RoomItem
      key={room.id}
      room={room}
      selected={room.id === showing}
      talking={room.people.some(talking)}
      onOpen={onOpenRoom ? openRoom : undefined}
      // Held on the phone, a room or a board raises its notifications (#830, #992).
      push={phone ? roomPush : undefined}
    />
  );
  // The + on Rooms: a new group, from the people here.
  const canStart = onStartDm !== undefined;
  const startLabel = on("Start a group");
  const startGroup = useMemo(
    () =>
      canStart ? (
        <IconButton
          icon="plus"
          label={startLabel}
          size="sm"
          onClick={(event) => {
            pickerOpener.current = event.currentTarget;
            setPicking({ bottom: event.currentTarget.getBoundingClientRect().bottom });
          }}
        />
      ) : undefined,
    [canStart, startLabel],
  );
  const meId = model.me?.user.id ?? null;
  const nobodyElse = everyone.every((row) => row.user.id === meId);
  // A big server (#197): the people you talk to, then everyone else folded.
  const split = splitPeople(model.people, meId);

  return (
    <>
      {onReports ? (
        <RowList label={on("Reports")}>
          <Row lead={{ kind: "icon", icon: "flag" }} lines="one" title="A report to look at" lit label="A report to look at, in Settings, People" onActivate={onReports} />
        </RowList>
      ) : null}
      <SectionLabel
        label="Rooms"
        open={open("rooms")}
        onToggle={toggles.rooms}
        controls={id("rooms")}
        // Folded, it's lit while a group DM inside hasn't been read (#291).
        lit={!open("rooms") && model.groups.some((group) => group.fresh)}
        action={startGroup}
      />
      {open("rooms") ? (
        <div id={id("rooms")}>
          {model.rooms.length === 0 ? (
            <Empty words="No rooms yet." action={host && onHost ? { label: "Make the first room", run: () => onHost("rooms") } : undefined} />
          ) : null}
          {rooms.shown.length + model.groups.length > 0 ? (
            <RowList label={on("Rooms")}>
              {rooms.shown.map(roomRow)}
              {model.groups.map(groupRow)}
            </RowList>
          ) : null}
          {rooms.more.length > 0 ? (
            <>
              <SectionLabel label="More rooms" level="group" open={open("more")} onToggle={toggles.more} controls={id("more")} />
              {open("more") ? (
                <div id={id("more")}>
                  <RowList label={on("More rooms")}>{rooms.more.map(roomRow)}</RowList>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      <SectionLabel
        label="People"
        open={open("people")}
        onToggle={toggles.people}
        controls={id("people")}
        // Folded, it's lit while somebody inside has written to you (#291, #351).
        lit={!open("people") && everyone.some((row) => row.fresh)}
      />
      {open("people") ? (
        <div id={id("people")}>
          {split ? (
            // Here and away together, each person's mark and note saying which.
            split.yours.length > 0 ? (
              <RowList label={on("People you talk to")}>{split.yours.map(person)}</RowList>
            ) : null
          ) : model.people.here.length > 0 || !nobodyElse ? (
            <RowList label={on("People here")}>{model.people.here.map(person)}</RowList>
          ) : null}
          {split && split.others.length > 0 ? (
            <>
              <SectionLabel label="Everyone else" level="group" open={open("others")} onToggle={toggles.others} controls={id("others")} />
              <Group fold="others" rows={split.others} open={open("others")} id={id("others")} label={on("Everyone else")} person={person} />
            </>
          ) : null}
          {!split && model.people.away.length > 0 ? (
            <>
              <SectionLabel label="Away" level="group" open={open("away")} onToggle={toggles.away} controls={id("away")} />
              <Group fold="away" rows={model.people.away} open={open("away")} id={id("away")} label={on("Away")} person={person} />
            </>
          ) : null}
          {model.people.offline.length > 0 ? (
            <>
              <SectionLabel label="Offline" level="group" open={open("offline")} onToggle={toggles.offline} controls={id("offline")} />
              <Group fold="offline" rows={model.people.offline} open={open("offline")} id={id("offline")} label={on("Offline")} person={person} />
            </>
          ) : null}
          {/* Under your own row, where the server has you in People (#1129). */}
          {nobodyElse ? (
            <Empty words="Nobody else is here yet." action={host && onHost ? { label: "Invite people", run: () => onHost("invites") } : undefined} />
          ) : null}
        </div>
      ) : null}

      {picking && onStartDm ? (
        <NewDmPicker
          people={everyone}
          meId={model.me?.user.id ?? null}
          dms={model.dmMembers}
          anchor={picking}
          onStart={async (people) => {
            const problem = await onStartDm(people);
            if (problem === null) setPicking(null);
            return problem;
          }}
          onCancel={() => {
            setPicking(null);
            pickerOpener.current?.focus();
          }}
        />
      ) : null}

      {card && cardRow ? (
        <PersonCard
          key={cardRow.user.id}
          user={cardRow.user}
          state={cardRow.state}
          note={cardRow.note}
          anchor={card.anchor}
          onClose={closeCard}
          {...(card.row.user.id === meId
            ? {
                onEditProfile: () => {
                  closeCard();
                  onEditProfile?.();
                },
              }
            : {
                onMessage: () => {
                  onMessage?.(card.row.user);
                  setCard(null);
                },
                onKnock: () => knock(card.row.user),
                safety: safetyFor?.(card.row.user),
                problem: card.problem ?? null,
              })}
        />
      ) : null}
    </>
  );
}

/** What a person's row does: the same functions for every row (#533). */
interface PersonHands {
  /** Their card, beside the row it came from. */
  card: (row: PersonRow, rowButton: HTMLButtonElement | null) => void;
  knock: (row: PersonRow, rowButton: HTMLButtonElement | null) => void;
  /** Them beside the list, card and conversation (#351). */
  activate: (row: PersonRow) => void;
}

/** The row's own main button, which a card opened from the row goes back to. */
function rowButtonOf(button: HTMLElement): HTMLButtonElement | null {
  return button.closest("li")?.querySelector<HTMLButtonElement>(".k-row-main") ?? null;
}

/** A person, on their row: drawn again only when what it shows changes (#533). */
const PersonItem = memo(function PersonItem({
  row,
  yours,
  oneLine,
  talking,
  selected,
  knocked,
  hands,
  holdable,
}: {
  row: PersonRow;
  /** You (#1129): your card and your DM with yourself, and nobody to knock for. */
  yours: boolean;
  oneLine: boolean;
  talking: boolean;
  selected: boolean;
  knocked: boolean;
  hands: PersonHands;
  /** The phone (SPEC §4.15): held, the row raises what its buttons do (#704). */
  holdable: boolean;
}) {
  // Their clock, when they show it (#604): said on Knock, so you know it's
  // 3 AM for them before you knock. It never stops one.
  const clock = useTheirTime(row.user);
  const name = row.user.display_name;
  const knockLabel = knocked ? `Knocked on ${name}'s door` : `Knock on ${name}'s door`;
  const knockWords = clock && !knocked ? `${knockLabel}, ${clock}` : knockLabel;
  // Offline, Knock stays greyed out and says why (#288).
  const offline = row.state === "offline" ? knockOfflineLine(name) : undefined;
  // The row held on the phone, while its sheet is up.
  const [held, setHeld] = useState<HTMLButtonElement | null>(null);
  return (
    <Row
      lead={{ kind: "person", person: markerFor(row.user, row.state) }}
      lines={oneLine ? "one" : "two"}
      // The lights are on only for somebody here (#301): idle, away and
      // offline names are the dim grey, and their mark says which.
      title={<Name person={row.user} shine="list" dim={row.state === "idle" || row.state === "away" || row.state === "offline"} />}
      // Written to you and not read: said in words too, never a count (SPEC §4.2).
      // One line per person has no second line, so the status goes in the words (#197).
      label={`${row.user.display_name}${yours ? ", you" : ""}, ${row.note}${row.sharing ? ", sharing their screen" : ""}${oneLine && row.line ? `, ${row.line}` : ""}${row.fresh ? ", wrote to you" : ""}`}
      trailing={
        row.inVoice || row.sharing ? (
          <span className="nx-list-room-end">
            {row.sharing ? <ScreenMark /> : null}
            {row.inVoice ? <VoiceGlyph speaking={talking} /> : null}
          </span>
        ) : undefined
      }
      note={row.note}
      detail={row.line ?? undefined}
      detailTip
      away={row.state === "away"}
      // Their DM with you lives on their row (#351): unread, it's lit (#291).
      lit={row.fresh}
      selected={selected}
      knocked={knocked}
      actions={[
        // Their card, for a look at their fields without opening them (#351).
        <IconButton
          key="card"
          icon="card"
          size="sm"
          label={yours ? "Your card" : `${row.user.display_name}'s card`}
          onClick={(event) => hands.card(row, rowButtonOf(event.currentTarget))}
        />,
        // Your own row has nobody to knock for, and keeps no room for it (#1129).
        ...(yours
          ? []
          : [
              <IconButton
                key="knock"
                icon="knock"
                size="sm"
                label={knockWords}
                disabled={knocked}
                // Offline, it stays greyed out and says why, on hover, on focus
                // and to a screen reader (#288).
                unavailable={offline}
                onClick={(event) => hands.knock(row, rowButtonOf(event.currentTarget))}
              />,
            ]),
      ]}
      // The same two from the bottom, with their name over them; Knock
      // greyed out with its reason in place of its words (#704).
      hold={
        holdable
          ? {
              onHold: setHeld,
              raised: held ? (
                <HeldSheet
                  label={`Actions for ${name}`}
                  head={row.line ? `${name}: ${row.line}` : name}
                  anchor={boxOf(held)}
                  items={[
                    {
                      id: "card",
                      label: yours ? "Your card" : `${name}'s card`,
                      icon: "card",
                      onSelect: () => {
                        setHeld(null);
                        hands.card(row, held);
                      },
                    },
                    ...(yours
                      ? []
                      : [
                          {
                            id: "knock",
                            label: knockWords,
                            icon: "knock" as const,
                            unavailable: offline ?? (knocked ? knockLabel : undefined),
                            onSelect: () => {
                              setHeld(null);
                              hands.knock(row, held);
                            },
                          },
                        ]),
                  ]}
                  onClose={(reason) => {
                    setHeld(null);
                    if (reason === "escape" || reason === "tab") held.focus();
                  }}
                />
              ) : null,
            }
          : undefined
      }
      onActivate={() => hands.activate(row)}
    />
  );
});

/** A room, on its row (#533). */
/** A room's notification choice the server didn't take: what it said, and Try again. `room` is in words: "#general", or a board's name. */
function ChoiceFailed({ room, problem, onAgain, onClose }: { room: string; problem: string; onAgain: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    box.current?.querySelector("button")?.focus();
  }, []);
  return (
    <div ref={box} className="nx-report" role="group" aria-label={`Notifications from ${room}`}>
      <h3 className="nx-report-title">{`Notifications from ${room} didn't change`}</h3>
      <p className="nx-report-problem" role="alert">
        {problem}
      </p>
      <div className="nx-report-buttons">
        <Button variant="secondary" size="md" onClick={onClose}>
          Close
        </Button>
        <Button
          variant="primary"
          size="md"
          busy={busy}
          onClick={() => {
            if (busy) return;
            setBusy(true);
            void onAgain().finally(() => setBusy(false));
          }}
        >
          Try again
        </Button>
      </div>
    </div>
  );
}

const RoomItem = memo(function RoomItem({
  room,
  selected,
  talking,
  onOpen,
  push,
}: {
  room: RoomRow;
  selected: boolean;
  talking: boolean;
  onOpen?: (id: RoomId) => void;
  /** The phone (#830): held, the room raises its notifications on this phone. */
  push?: RoomPush;
}) {
  const [held, setHeld] = useState<HTMLButtonElement | null>(null);
  // A choice the server didn't take, said where it was made (#894 review).
  const [failed, setFailed] = useState<{ choice: PushRoomChoice | null; problem: string; anchor: MenuAnchor } | null>(null);
  const choice = push?.on ? push.choice(room.id) : null;
  // In words, a board is its name, with no # (SPEC §4.21).
  const where = placeWords({ kind: room.board ? "board" : "room", name: room.name });
  const choose = async (to: PushRoomChoice | null, anchor: MenuAnchor): Promise<void> => {
    const problem = (await push?.set(room.id, to)) ?? null;
    setFailed(problem === null ? null : { choice: to, problem, anchor });
  };
  // A choice closes the sheet, as every held sheet's do: the menu leaves that to its owner.
  const pick = (to: PushRoomChoice | null) => () => {
    const anchor = held ? boxOf(held) : null;
    setHeld(null);
    if (anchor) void choose(to, anchor);
  };
  const toSettings = () => {
    setHeld(null);
    push?.settings();
  };
  const items: MenuItem[] = !push
    ? []
    : push.on
      ? [
          { id: "off", label: "No notifications", checked: choice === null, onSelect: pick(null) },
          { id: "wakes", label: "When it wakes up", checked: choice === "wakes", onSelect: pick("wakes") },
          { id: "every", label: "Every message", checked: choice === "every", onSelect: pick("every") },
          { id: "settings", label: "Notification settings", icon: "bell", onSelect: toSettings },
        ]
      : [{ id: "settings", label: "Turn on notifications", icon: "bell", onSelect: toSettings }];
  return (
    <Row
      hold={
        push
          ? {
              onHold: setHeld,
              raised: held ? (
                <HeldSheet
                  label={`Notifications from ${where}`}
                  head={where}
                  anchor={boxOf(held)}
                  items={items}
                  onClose={(reason) => {
                    setHeld(null);
                    if (reason === "escape" || reason === "tab") held.focus();
                  }}
                />
              ) : failed ? (
                <FloatingForm anchor={failed.anchor} label={`Notifications from ${where}`} onClose={() => setFailed(null)}>
                  <ChoiceFailed
                    room={where}
                    problem={failed.problem}
                    onAgain={() => choose(failed.choice, failed.anchor)}
                    onClose={() => setFailed(null)}
                  />
                </FloatingForm>
              ) : null,
            }
          : undefined
      }
      lead={room.board ? { kind: "board" } : { kind: "room" }}
      lines="one"
      title={markedName({ kind: room.board ? "board" : "room", name: room.name })}
      fresh={room.fresh}
      selected={selected}
      label={roomLabel(room, room.people.length, room.voice, room.screen)}
      end={
        room.people.length > 0 || room.voice ? (
          <span className="nx-list-room-end">
            {room.screen ? <ScreenMark /> : null}
            {room.voice ? <VoiceGlyph speaking={talking} /> : null}
            <MarkerCluster people={room.people.map((user) => markerFor(user, "in_room"))} max={ROOM_DOTS} />
          </span>
        ) : undefined
      }
      onActivate={onOpen ? () => onOpen(room.id) : undefined}
    />
  );
});

/** A group DM, on its row with the rooms (#351, #533). */
const GroupItem = memo(function GroupItem({
  dm,
  selected,
  holdable,
  onOpen,
  onLeave,
}: {
  dm: DmRow;
  selected: boolean;
  /** The phone (SPEC §4.15): held, the row raises what its ⋯ has (#704). */
  holdable: boolean;
  onOpen?: (id: RoomId) => void;
  onLeave?: (id: RoomId) => Promise<string | null>;
}) {
  // The row held on the phone, while its sheet is up; then the question.
  const [held, setHeld] = useState<HTMLButtonElement | null>(null);
  const [asking, setAsking] = useState<MenuAnchor | null>(null);
  const from = useRef<HTMLButtonElement | null>(null);
  const leave = onLeave && dm.leavable ? () => onLeave(dm.id) : undefined;
  return (
    <Row
      lead={
        dm.people.length === 1 && dm.people[0]
          ? { kind: "person", person: markerFor(dm.people[0].user, dm.people[0].state) }
          : { kind: "group", people: dm.people.map(({ user, state }) => markerFor(user, state)) }
      }
      lines="one"
      title={dm.label}
      fresh={dm.fresh}
      // Addressed to you: unread, it's lit, not only bold (#291).
      lit={dm.fresh}
      selected={selected}
      // Its ⋯ menu, with Leave (#565). Never on a one-to-one DM, which has
      // no row of its own.
      actions={leave ? [<LeaveGroup key="more" label={dm.label} last={dm.last} onLeave={leave} />] : undefined}
      // Leave from the bottom, and then its question (#704).
      hold={
        holdable && leave
          ? {
              onHold: (button) => {
                from.current = button;
                setHeld(button);
              },
              raised: (
                <>
                  {held ? (
                    <HeldSheet
                      label={`Actions for ${dm.label}`}
                      head={dm.label}
                      anchor={boxOf(held)}
                      items={[
                        leaveItem(() => {
                          setAsking(boxOf(held));
                          setHeld(null);
                        }),
                      ]}
                      onClose={(reason) => {
                        setHeld(null);
                        if (reason === "escape" || reason === "tab") held.focus();
                      }}
                    />
                  ) : null}
                  {asking ? (
                    <LeaveQuestion
                      anchor={asking}
                      label={dm.label}
                      last={dm.last}
                      onLeave={leave}
                      onClose={(refocus) => {
                        setAsking(null);
                        if (refocus) from.current?.focus();
                      }}
                    />
                  ) : null}
                </>
              ),
            }
          : undefined
      }
      onActivate={onOpen ? () => onOpen(dm.id) : undefined}
    />
  );
});

/**
 * A room row's accessible name. The markers are decoration, so the words say
 * who is in it and whether voice is on, without a number on screen (a count
 * spoken to a screen reader is allowed, AGENTS rule 3).
 */
function roomLabel(room: RoomRow, people: number, voice: boolean, screen: boolean): string {
  // A board is its name with no #, and says it's a board (SPEC §4.21).
  const parts = [room.board ? `${room.name}, a board` : placeWords({ kind: "room", name: room.name })];
  if (people === 1) parts.push("one person in it");
  else if (people > 1) parts.push(`${people} people in it`);
  if (voice) parts.push("voice on");
  if (screen) parts.push("a screen shared");
  return parts.join(", ");
}

/** Somebody's screen is shared here (#360): its mark, before the voice glyph. The row's label says it in words. */
function ScreenMark() {
  return (
    <span className="nx-list-screen" aria-hidden="true">
      <Icon name="screen" size="sm" />
    </span>
  );
}

/**
 * Away, Everyone else (#197) or Offline under People. Folded, it still shows
 * anybody in it who has written to you and you haven't read (#351): a DM is
 * addressed to you, so folding a group never hides it.
 */
function Group({
  fold,
  rows,
  open,
  id,
  label,
  person,
}: {
  fold: Fold;
  rows: PersonRow[];
  open: boolean;
  id: string;
  label: string;
  person: (row: PersonRow) => ReactNode;
}) {
  const shown = open ? rows : rows.filter((row) => row.fresh);
  if (shown.length === 0) return null;
  return (
    <div id={open ? id : undefined} data-fold={fold}>
      <RowList label={label}>{shown.map(person)}</RowList>
    </div>
  );
}

/**
 * An empty place, said in one quiet line (decision 17), with the host's way
 * to fill it where there is one: "Make the first room", "Invite people".
 */
function Empty({ words, action }: { words: string; action?: { label: string; run: () => void } }) {
  return (
    <div className="nx-list-empty-place">
      <p className="nx-list-empty">{words}</p>
      {action ? (
        <span className="nx-list-empty-action">
          <Button size="sm" variant="secondary" onClick={action.run}>
            {action.label}
          </Button>
        </span>
      ) : null}
    </div>
  );
}

