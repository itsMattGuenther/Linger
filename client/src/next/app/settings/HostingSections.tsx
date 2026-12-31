import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { CustomEmoji } from "../../../generated/CustomEmoji";
import type { EmojiId } from "../../../generated/EmojiId";
import type { Invite } from "../../../generated/Invite";
import type { PresenceState } from "../../../generated/PresenceState";
import type { Report } from "../../../generated/Report";
import type { Room } from "../../../generated/Room";
import type { RoomId } from "../../../generated/RoomId";
import { markedName, placeWords } from "../../../lib/boards";
import type { ServerHealth } from "../../../generated/ServerHealth";
import type { User } from "../../../generated/User";
import { EMOJI_NAME_RULE, emojiNameFrom, emojiNameOk, MAX_CUSTOM_EMOJI } from "../../../lib/emoji/names";
import { deadWords, expiryWords, signInLinkMadeWords, useWords } from "../../../lib/host";
import { fullTime, isoTime } from "../../../lib/time";
import { PALETTE_KEYS } from "../../../lib/palette";
import { MAX_MOTD_CHARS } from "../../core/chat/motd";
import {
  backupLine,
  bucketLine,
  draftSlug,
  HEADINGS,
  INVITE_EXPIRY,
  INVITE_USES,
  nameTyped,
  NEW_ROOM_DRAFT,
  type RoomDraft,
  roomSlugOf,
  slugLeft,
  slugNeeded,
  slugTyped,
} from "../../core/settings";
import { BookMark, Button, Checkbox, HashMark, Icon, IconButton, Marker, markerOf, Name, Select, SettingRow, Swatch, Switch, TextField } from "../../kit";
import { Actions, Block, ChoiceRow, Fields, Note, type SavePhase, SaveLine, useFollowSaved, useSave } from "./parts";
import "../chat/ReportBlock.css";

/**
 * Hosting: running the server from Settings (HOST-1 to HOST-9), for the host
 * and any co-host they named (#424). A member never sees these: they are
 * absent, not greyed out, and the server refuses every one of them to
 * anybody else (HOST-10).
 */

/** Escape backs out of an inline form or a question and returns focus to what opened it. */
function useBackOut(onBack: () => void, returnTo: () => HTMLElement | null | undefined) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    onBack();
    requestAnimationFrame(() => returnTo()?.focus());
  };
}

// ---------------------------------------------------------------------------
// Rooms

export interface HostRoomsProps {
  /** The server's rooms and boards, not archived, in their one order. */
  rooms: readonly Room[];
  /** The server has boards (SPEC §4.21): one can be made here, as a room is. */
  boards?: boolean;
  create: (room: { kind: "room" | "board"; slug: string; name: string; topic: string | null }) => Promise<string | null>;
  /** `motd` only when it changed: setting one puts a line in the room (#464). A board has none. */
  update: (id: RoomId, change: { name: string; topic: string; motd?: string; reactions_off?: boolean }) => Promise<string | null>;
  move: (id: RoomId, delta: -1 | 1) => Promise<string | null>;
  archive: (id: RoomId) => Promise<string | null>;
}

/** "#general", or a board by its name (SPEC §4.21): how a row and its buttons say it. */
function said(room: Room): string {
  return placeWords(room);
}

export function RoomsSection({ rooms, boards = false, create, update, move, archive }: HostRoomsProps) {
  const [editing, setEditing] = useState<RoomId | null>(null);
  const [asking, setAsking] = useState<RoomId | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const save = useSave();
  const busy = save.phase.kind === "saving";
  const buttonOf = (id: RoomId, what: "edit" | "archive") => list.current?.querySelector<HTMLElement>(`[data-room="${CSS.escape(id)}"] [data-do="${what}"] button`);

  return (
    <>
      <NewRoom create={create} boards={boards} />
      <Block heading={boards ? HEADINGS.places : HEADINGS.rooms} lead="The order everyone's list shows them in.">
        {rooms.length === 0 ? (
          <Note>No rooms yet. The one above will be the first.</Note>
        ) : (
          <ul className="nx-set-list" ref={list} aria-label={boards ? "Rooms and boards" : "Rooms"}>
            {rooms.map((room, index) => (
              <li key={room.id} className="nx-set-item" data-room={room.id}>
                {editing === room.id ? (
                  <EditRoom
                    room={room}
                    update={update}
                    onDone={() => {
                      setEditing(null);
                      requestAnimationFrame(() => buttonOf(room.id, "edit")?.focus());
                    }}
                  />
                ) : (
                  <>
                    <div className="nx-set-item-line">
                      {room.kind === "board" ? <BookMark /> : <HashMark />}
                      <span className="nx-set-item-name">{markedName(room)}</span>
                      <span className="nx-set-item-sub">{room.topic ?? ""}</span>
                      {asking === room.id ? null : (
                        <span className="nx-set-item-buttons">
                          <IconButton icon="up" label={`Move ${said(room)} up`} size="sm" disabled={busy || index === 0} onClick={() => void save.run(move(room.id, -1))} />
                          <IconButton
                            icon="down"
                            label={`Move ${said(room)} down`}
                            size="sm"
                            disabled={busy || index === rooms.length - 1}
                            onClick={() => void save.run(move(room.id, 1))}
                          />
                          <span data-do="edit">
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() => {
                                setAsking(null);
                                setEditing(room.id);
                              }}
                            >
                              Edit
                            </Button>
                          </span>
                          <span data-do="archive">
                            <Button size="sm" disabled={busy} onClick={() => setAsking(room.id)}>
                              Archive
                            </Button>
                          </span>
                        </span>
                      )}
                    </div>
                    {asking === room.id ? (
                      <Question
                        words={`Archive ${said(room)} for everyone? There's no way to bring a ${room.kind === "board" ? "board" : "room"} back.`}
                        yes="Yes, archive"
                        no="Keep it"
                        busy={busy}
                        onYes={() => void save.run(archive(room.id)).then((ok) => ok && setAsking(null))}
                        onNo={() => {
                          setAsking(null);
                          requestAnimationFrame(() => buttonOf(room.id, "archive")?.focus());
                        }}
                      />
                    ) : null}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <SaveLine phase={save.phase.kind === "problem" ? save.phase : { kind: "idle" }} />
        <Note>
          {boards
            ? "Archiving takes a room or a board off everyone's list. What was written in it stays, and comes with an export, but it can't be put back."
            : "Archiving takes a room off everyone's list. What was written in it stays, and comes with an export, but the room can't be put back."}
        </Note>
      </Block>
    </>
  );
}

/**
 * Name first, and the slug fills itself in from it (#221): `roomSlugOf` in
 * core/settings.ts is the rule, and the server still judges what's sent.
 */
function NewRoom({ create, boards }: { create: HostRoomsProps["create"]; boards: boolean }) {
  const [draft, setDraft] = useState<RoomDraft>(NEW_ROOM_DRAFT);
  const [topic, setTopic] = useState("");
  // A board is made as a room is, a name and a topic (SPEC §4.21).
  const [kind, setKind] = useState<"room" | "board">("room");
  const board = boards && kind === "board";
  const save = useSave();
  const slug = draftSlug(draft);
  // Nothing in the name to make a slug from: the box stays empty, with no example in it, and asks.
  const needed = slugNeeded(draft);
  const ready = slug !== "" && save.phase.kind !== "saving";
  const submit = async () => {
    if (!ready) return;
    const name = draft.name.trim();
    const ok = await save.run(create({ kind: board ? "board" : "room", slug, name: name === "" ? slug : name, topic: topic.trim() === "" ? null : topic.trim() }));
    if (ok) {
      setDraft(NEW_ROOM_DRAFT);
      setTopic("");
    }
  };
  const typed = (set: (value: string) => void) => (value: string) => {
    set(value);
    if (save.phase.kind !== "saving") save.reset();
  };
  return (
    <Block heading={boards ? HEADINGS.newPlace : HEADINGS.newRoom}>
      {boards ? (
        <ChoiceRow label="Make">
          <Button size="sm" pressed={!board} onClick={() => setKind("room")}>
            Room
          </Button>
          <Button size="sm" pressed={board} onClick={() => setKind("board")}>
            Board
          </Button>
        </ChoiceRow>
      ) : null}
      {board ? <Note>A board keeps things: each post has a title and its own replies, and the newest activity comes first.</Note> : null}
      <Fields>
        <TextField
          label="Name"
          value={draft.name}
          placeholder={board ? (draft.follows ? "Guides" : draft.slug.trim()) : draft.follows ? "Front Porch" : draft.slug.trim()}
          hint="What everyone's list says."
          onChange={typed((value) => setDraft((held) => nameTyped(held, value)))}
          onEnter={() => void submit()}
        />
        <TextField
          label="Slug"
          mono
          literal
          value={draft.slug}
          placeholder={needed ? undefined : roomSlugOf(draft.name) || (board ? "guides" : "front-porch")}
          hint={needed ? "Needs a–z or 0–9. Type a slug here." : board ? "Its short name. A room and a board can't share one." : "What people type after the #."}
          onChange={typed((value) => setDraft((held) => slugTyped(held, value)))}
          onBlur={() => setDraft(slugLeft)}
          onEnter={() => void submit()}
        />
      </Fields>
      <TextField
        label="Topic"
        value={topic}
        placeholder={board ? "Raid guides and builds." : "Pull up a chair."}
        hint={board ? "Optional. Says what the board is for, in its header." : "Optional. Sits in the room's header."}
        onChange={typed(setTopic)}
        onEnter={() => void submit()}
      />
      <Actions phase={save.phase} saved="Made">
        <Button variant="primary" icon="plus" disabled={!ready} busy={save.phase.kind === "saving"} onClick={() => void submit()}>
          {board ? "Make the board" : "Make the room"}
        </Button>
      </Actions>
    </Block>
  );
}

function EditRoom({ room, update, onDone }: { room: Room; update: HostRoomsProps["update"]; onDone: () => void }) {
  const [name, setName] = useState(room.name);
  const [topic, setTopic] = useState(room.topic ?? "");
  const [motd, setMotd] = useState(room.motd?.text ?? "");
  const [reactions, setReactions] = useState(room.reactions_off !== true);
  const save = useSave();
  const busy = save.phase.kind === "saving";
  const submit = async () => {
    if (busy || name.trim() === "") return;
    // The server writes any topic it's handed, so "" is how a topic is cleared.
    // The message of the day goes only when it changed: setting it puts a
    // line in the room, and "" clears it (#464).
    const changedMotd = motd.trim() === (room.motd?.text ?? "") ? {} : { motd: motd.trim() };
    // Reactions only when switched (#485): hidden, not deleted.
    const changedReactions = reactions === (room.reactions_off !== true) ? {} : { reactions_off: !reactions };
    if (await save.run(update(room.id, { name: name.trim(), topic: topic.trim(), ...changedMotd, ...changedReactions }))) onDone();
  };
  const onKeyDown = useBackOut(onDone, () => null);
  const board = room.kind === "board";
  return (
    <div className="nx-set-edit" role="group" aria-label={`Editing ${said(room)}`} onKeyDown={onKeyDown}>
      <Fields>
        <TextField label="Name" value={name} autoFocus onChange={setName} onEnter={() => void submit()} />
        <TextField label="Topic" value={topic} placeholder="No topic" onChange={setTopic} onEnter={() => void submit()} />
      </Fields>
      {/* A board has no message of the day: a pinned post does that (SPEC §4.21). */}
      {board ? null : (
        <TextField
          label="Message of the day"
          value={motd}
          placeholder="None"
          hint="What's happening now, shown whole under the room's header. Setting it puts a line in the room; /motd in the room does the same."
          maxLength={MAX_MOTD_CHARS}
          onChange={setMotd}
          onEnter={() => void submit()}
        />
      )}
      <SettingRow
        title="Reactions"
        description={`People can react to messages here. Turned off, the ${board ? "board" : "room"} shows none and offers no way to add one. Nothing is deleted: turn them back on and they're all there.`}
        control={<Switch label="Reactions" checked={reactions} onChange={setReactions} />}
      />
      <Actions phase={save.phase}>
        <Button variant="quiet" size="sm" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" disabled={name.trim() === ""} busy={busy} onClick={() => void submit()}>
          Save
        </Button>
      </Actions>
    </div>
  );
}

/**
 * A yes-or-no asked in place: the question, then the two answers. Escape is
 * "no". `children` go on a line of their own under the words, inside it, so
 * Escape works from them too: a box that changes what "yes" does (#650).
 */
function Question({
  words,
  yes,
  no,
  busy,
  onYes,
  onNo,
  children,
}: {
  words: string;
  yes: string;
  no: string;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
  children?: ReactNode;
}) {
  const first = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    first.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, []);
  const onKeyDown = useBackOut(onNo, () => null);
  return (
    <div className="nx-set-question" role="group" aria-label={words} onKeyDown={onKeyDown}>
      <p className="nx-set-question-words">{words}</p>
      {children ? <div className="nx-set-question-more">{children}</div> : null}
      <div className="nx-set-buttons" ref={first}>
        <Button size="sm" disabled={busy} onClick={onNo}>
          {no}
        </Button>
        <Button size="sm" variant="danger" busy={busy} onClick={onYes}>
          {yes}
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Emoji (#359)

export interface HostEmojiProps {
  /** The server's own emoji, by name. */
  emoji: readonly CustomEmoji[];
  /** What everyone's picker calls them: the server's name. */
  serverName: string;
  /** Who added one, by name. */
  nameOf: (userId: string) => string;
  /** Make a picture an emoji called `name`: null, or what went wrong. */
  add: (file: File, name: string) => Promise<string | null>;
  rename: (id: EmojiId, name: string) => Promise<string | null>;
  remove: (id: EmojiId) => Promise<string | null>;
  /** False on a server too old for emoji of its own (`GatewayState.ownEmoji`). */
  supported: boolean;
  /** The host guide's "Updating the server": the host's alone, as the version line is (#424). */
  openGuide?: () => void;
}

/** A picture on its way to being an emoji. */
interface Adding {
  key: number;
  name: string;
  problem: string | null;
}

const PICTURES = "image/png,image/gif,image/webp,image/jpeg,.png,.gif,.webp,.jpg,.jpeg";

/**
 * A server's own emoji (#359): add pictures, rename them, remove them. As
 * little in the way as Discord's: choose or drop any number of pictures and
 * each becomes an emoji at once, named from its file, a big picture shrunk to
 * fit and a GIF kept moving. A name is changed after, in place, if wanted.
 */
export function EmojiSection({ emoji, serverName, nameOf, add, rename, remove, supported, openGuide }: HostEmojiProps) {
  const [adding, setAdding] = useState<Adding[]>([]);
  const [over, setOver] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [full, setFull] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const serial = useRef(0);
  const save = useSave();
  const busy = save.phase.kind === "saving";
  const ordered = [...emoji].sort((a, b) => a.name.localeCompare(b.name));
  const room = MAX_CUSTOM_EMOJI - emoji.length;

  const addFiles = async (files: File[]) => {
    const pictures = files.filter((file) => file.type.startsWith("image/") || /\.(png|gif|webp|jpe?g)$/i.test(file.name));
    const taking = pictures.slice(0, Math.max(0, room - adding.length));
    setFull(
      pictures.length > taking.length
        ? `This server has room for ${MAX_CUSTOM_EMOJI} emoji, so ${pictures.length - taking.length === 1 ? "one picture wasn't" : `${pictures.length - taking.length} pictures weren't`} added.`
        : null,
    );
    const taken = new Set([...emoji.map((one) => one.name), ...adding.map((one) => one.name)]);
    const queued = taking.map((file) => {
      const name = emojiNameFrom(file.name, taken);
      taken.add(name);
      serial.current += 1;
      return { file, row: { key: serial.current, name, problem: null } satisfies Adding };
    });
    setAdding((held) => [...held, ...queued.map((one) => one.row)]);
    // One at a time: each is an upload, and the host's connection is shared.
    for (const { file, row } of queued) {
      const problem = await add(file, row.name);
      setAdding((held) => (problem === null ? held.filter((one) => one.key !== row.key) : held.map((one) => (one.key === row.key ? { ...one, problem } : one))));
    }
  };

  // A server from before emoji of its own would refuse the add, so it says
  // what to do instead (#315: an older server gets words, not a failure).
  if (!supported) {
    return (
      <Block heading={HEADINGS.emoji}>
        <Note>
          This server runs a Linger from before servers had emoji of their own. {openGuide ? "Once you've updated it" : "Once the host updates it"}, you can add
          them here.
        </Note>
        {openGuide ? (
          <Actions start>
            <Button icon="go" onClick={openGuide}>
              How to update
            </Button>
          </Actions>
        ) : null}
      </Block>
    );
  }

  return (
    <>
      <Block heading={HEADINGS.addEmoji}>
        <div
          className="nx-set-drop"
          data-over={over ? "yes" : undefined}
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            void addFiles([...event.dataTransfer.files]);
          }}
        >
          <Button variant="primary" size="sm" disabled={room <= 0} onClick={() => picker.current?.click()}>
            Choose pictures
          </Button>
          <span className="nx-set-drop-words">or drop them here</span>
          <input
            ref={picker}
            type="file"
            accept={PICTURES}
            multiple
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => {
              void addFiles([...(event.target.files ?? [])]);
              event.target.value = "";
            }}
          />
        </div>
        {adding.length > 0 ? (
          <ul className="nx-set-list" aria-label="Being added">
            {adding.map((one) => (
              <li key={one.key} className="nx-set-item">
                <div className="nx-set-item-line">
                  <span className="nx-set-item-mark" />
                  <span className="nx-set-emoji-name">:{one.name}:</span>
                  <span className="nx-set-item-sub" data-tone={one.problem ? "problem" : undefined} role={one.problem ? "alert" : "status"}>
                    {one.problem ?? "Adding…"}
                  </span>
                  {one.problem ? (
                    <span className="nx-set-item-buttons">
                      <IconButton icon="close" label={`Forget :${one.name}:`} size="sm" onClick={() => setAdding((held) => held.filter((row) => row.key !== one.key))} />
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {full ? <Note tone="problem">{full}</Note> : null}
        <Note>
          Each one is named from its file: <span className="nx-set-mono">party-parrot.gif</span> is :party_parrot:. PNG, GIF, WebP or JPEG; a big picture is
          made small, and a GIF keeps moving if it's under 256 KB. {emoji.length} of {MAX_CUSTOM_EMOJI} used.
        </Note>
      </Block>

      <Block heading={HEADINGS.emoji}>
        {ordered.length === 0 ? (
          <Note>No emoji yet. The first one you add is in everyone's emoji picker at once, under {serverName}.</Note>
        ) : (
          <ul className="nx-set-list" ref={list} aria-label="This server's emoji">
            {ordered.map((one) => (
              <li key={one.id} className="nx-set-item" data-emoji={one.id}>
                {renaming === one.id ? (
                  <RenameEmoji
                    emoji={one}
                    taken={emoji}
                    rename={rename}
                    onDone={() => {
                      setRenaming(null);
                      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-emoji="${CSS.escape(one.id)}"] [data-do="rename"] button`)?.focus());
                    }}
                  />
                ) : (
                  <div className="nx-set-item-line">
                    <span className="nx-set-item-mark nx-set-emoji">
                      <img src={one.url} alt="" draggable={false} />
                    </span>
                    <span className="nx-set-emoji-name">:{one.name}:</span>
                    <span className="nx-set-item-sub">added by {nameOf(one.created_by)}</span>
                    <span className="nx-set-item-buttons">
                      {asking === one.id ? null : (
                        <>
                          <span data-do="rename">
                            <Button size="sm" variant="quiet" disabled={busy} onClick={() => setRenaming(one.id)}>
                              Rename
                            </Button>
                          </span>
                          <span data-do="remove">
                            <Button size="sm" disabled={busy} onClick={() => setAsking(one.id)}>
                              Remove
                            </Button>
                          </span>
                        </>
                      )}
                    </span>
                  </div>
                )}
                {asking === one.id ? (
                  <Question
                    words={`Remove :${one.name}:? Messages that used it show :${one.name}: as words from now on.`}
                    yes="Yes, remove"
                    no="Keep it"
                    busy={busy}
                    onYes={() => void save.run(remove(one.id)).then((ok) => ok && setAsking(null))}
                    onNo={() => {
                      setAsking(null);
                      requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-emoji="${CSS.escape(one.id)}"] [data-do="remove"] button`)?.focus());
                    }}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <SaveLine phase={save.phase.kind === "problem" ? save.phase : { kind: "idle" }} />
      </Block>
    </>
  );
}

function RenameEmoji({ emoji, taken, rename, onDone }: { emoji: CustomEmoji; taken: readonly CustomEmoji[]; rename: HostEmojiProps["rename"]; onDone: () => void }) {
  const [name, setName] = useState(emoji.name);
  const save = useSave();
  const busy = save.phase.kind === "saving";
  const typed = name.trim().toLowerCase();
  const clash = typed !== emoji.name && taken.some((one) => one.name === typed);
  const problem = typed === "" ? null : !emojiNameOk(typed) ? EMOJI_NAME_RULE : clash ? `There's already an emoji called :${typed}:.` : null;
  const submit = async () => {
    if (busy || problem !== null || typed === "") return;
    if (typed === emoji.name) return onDone();
    if (await save.run(rename(emoji.id, typed))) onDone();
  };
  const onKeyDown = useBackOut(onDone, () => null);
  return (
    <div className="nx-set-edit" role="group" aria-label={`Renaming :${emoji.name}:`} onKeyDown={onKeyDown}>
      <TextField label="Name" value={name} autoFocus onChange={setName} onEnter={() => void submit()} />
      <Actions phase={problem ? { kind: "problem", words: problem } : save.phase}>
        <Button variant="quiet" size="sm" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" disabled={typed === "" || problem !== null} busy={busy} onClick={() => void submit()}>
          Save
        </Button>
      </Actions>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Invites

export interface HostInvitesProps {
  /** Links you've made, newest first; null while they're being read. */
  invites: readonly Invite[] | null;
  /** The link to paste for a code (lib/host.ts, `inviteUrl`). */
  linkOf: (code: string) => string;
  /** Who made an invite, by name. */
  nameOf: (userId: string) => string;
  now: number;
  /** Make a link. The wiring puts it on the clipboard and says whether that worked. */
  create: (choice: { uses: number | null; hours: number | null }) => Promise<{ code: string; copied: boolean } | { problem: string }>;
  /** Put a link on the clipboard. False when the clipboard refused. */
  copy: (code: string) => Promise<boolean>;
  revoke: (code: string) => Promise<string | null>;
}

export function InvitesSection({ invites, linkOf, nameOf, now, create, copy, revoke }: HostInvitesProps) {
  const [uses, setUses] = useState<number | null>(1);
  const [hours, setHours] = useState<number | null>(24 * 7);
  const [copied, setCopied] = useState<string | null>(null);
  const making = useSave();
  const list = useSave();

  const make = async () => {
    const pending = create({ uses, hours });
    const done = await making.run(pending.then((result) => ("problem" in result ? result.problem : null)));
    if (!done) return;
    const result = await pending;
    if ("code" in result) {
      setCopied(result.copied ? result.code : null);
      if (!result.copied) making.fail("Made. The clipboard said no: copy the link below yourself.");
    }
  };

  const copyOne = (code: string) =>
    void copy(code).then((ok) => {
      setCopied(ok ? code : null);
      if (!ok) list.fail("Couldn't reach the clipboard. Select the link and copy it yourself.");
    });

  return (
    <>
      <Block heading={HEADINGS.newInvite}>
        <div className="nx-set-look">
          <ChoiceRow label="Good for">
            {INVITE_USES.map((choice) => (
              <Button key={choice.label} size="sm" pressed={uses === choice.uses} onClick={() => setUses(choice.uses)}>
                {choice.label}
              </Button>
            ))}
          </ChoiceRow>
          <ChoiceRow label="Expires after">
            {INVITE_EXPIRY.map((choice) => (
              <Button key={choice.label} size="sm" pressed={hours === choice.hours} onClick={() => setHours(choice.hours)}>
                {choice.label}
              </Button>
            ))}
          </ChoiceRow>
        </div>
        <Actions phase={making.phase} saved="Made, and copied">
          <Button variant="primary" icon="link" busy={making.phase.kind === "saving"} onClick={() => void make()}>
            Make a link
          </Button>
        </Actions>
      </Block>
      <Block heading={HEADINGS.links}>
        {invites === null ? (
          <Note tone="status">Reading your links…</Note>
        ) : invites.length === 0 ? (
          <Note>No links yet. Make one above.</Note>
        ) : (
          <ul className="nx-set-list" aria-label="Invite links">
            {invites.map((invite) => {
              const dead = deadWords(invite, now);
              return (
                <li key={invite.code} className="nx-set-item" data-dead={dead ? "yes" : undefined}>
                  <div className="nx-set-item-line">
                    <InviteLink link={linkOf(invite.code)} code={invite.code} />
                    <span className="nx-set-item-buttons">
                      {dead === null ? (
                        <>
                          <Button size="sm" icon={copied === invite.code ? "check" : undefined} onClick={() => copyOne(invite.code)}>
                            {copied === invite.code ? "Copied" : "Copy"}
                          </Button>
                          <Button size="sm" variant="danger" disabled={list.phase.kind === "saving"} onClick={() => void list.run(revoke(invite.code))}>
                            Revoke
                          </Button>
                        </>
                      ) : null}
                    </span>
                  </div>
                  <p className="nx-set-item-meta">
                    {dead === null ? `${useWords(invite)} · ${expiryWords(invite, now)}` : `${dead} · ${useWords(invite)}`} · made by {nameOf(invite.created_by)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        <SaveLine phase={list.phase.kind === "problem" ? list.phase : { kind: "idle" }} />
      </Block>
    </>
  );
}

/**
 * A link, drawn so its code always shows: the address before it gives way
 * first, and the scheme isn't drawn at all. Selecting it selects the whole
 * link, which is what gets pasted.
 */
function InviteLink({ link, code }: { link: string; code: string }) {
  const shown = link.replace(/^https?:\/\//, "");
  const base = shown.endsWith(code) ? shown.slice(0, shown.length - code.length) : shown;
  return (
    <span className="nx-set-link" title={link}>
      <span className="nx-set-link-base">{base}</span>
      {shown.endsWith(code) ? <span className="nx-set-link-code">{code}</span> : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// People

export interface HostPeopleProps {
  /** Everyone on the server, you included. */
  members: readonly User[];
  meId: string;
  /** Where each person is, for their marker. */
  presenceOf: (userId: string) => PresenceState;
  /** People who've been removed; null while being read. */
  removed: readonly User[] | null;
  remove: (userId: string) => Promise<string | null>;
  restore: (userId: string) => Promise<string | null>;
  /**
   * Delete a removed person's account (#650, SPEC §4.19), for somebody who
   * can't sign in to do it; with what they wrote if `everything`. The host's
   * alone: it can't be undone, and is left out for a co-host.
   */
  deleteRemoved?: (userId: string, everything: boolean) => Promise<string | null>;
  /**
   * People can DM themselves here (#1129): deleting an account deletes that
   * DM whatever the host picks. It says nothing about whether they had one.
   */
  selfDm?: boolean;
  /**
   * Make a one-time sign-in link for somebody who forgot their password
   * (#581). The wiring puts it on the clipboard and says whether that worked.
   * The host's alone: left out, as it is for a co-host, the Sign-in Links
   * block doesn't show.
   */
  makeSignInLink?: (userId: string) => Promise<{ link: string; code: string; expiresAt: number; copied: boolean } | { problem: string }>;
  /** Put a link on the clipboard. False when the clipboard refused. */
  copyLink?: (link: string) => Promise<boolean>;
  now?: number;
  /**
   * The open reports, newest first (T-1605), and what the host can do about
   * one. Left out, or none open: nothing shows.
   */
  reports?: HostReports;
}

/** The host's reports, and their three answers to one (PROTOCOL §5). */
export interface HostReports {
  open: readonly Report[];
  /** Somebody a report names, if the server still knows them. */
  personOf: (userId: string) => User | undefined;
  /** What to call somebody it doesn't: "somebody", or "Deleted account" (#650). */
  nameless?: (userId: string) => string;
  /** Where a reported message was said: "#general", or "a DM". */
  placeOf: (roomId: RoomId) => string;
  /** Delete the reported message, then close the report. */
  deleteMessage: (report: Report) => Promise<string | null>;
  /** Let it go: close the report and do nothing else. */
  close: (reportId: string) => Promise<string | null>;
}

export function PeopleSection({
  members,
  meId,
  presenceOf,
  removed,
  remove,
  restore,
  deleteRemoved,
  selfDm = false,
  reports,
  makeSignInLink,
  copyLink,
  now = Date.now(),
}: HostPeopleProps) {
  const [asking, setAsking] = useState<string | null>(null);
  const save = useSave();
  const busy = save.phase.kind === "saving";
  // The Removed list's own: letting somebody back in, or deleting their account.
  const [deleting, setDeleting] = useState<string | null>(null);
  const [everything, setEverything] = useState(false);
  const back = useSave();
  const backBusy = back.phase.kind === "saving";
  const removedList = useRef<HTMLUListElement | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const ordered = [...members].sort((a, b) => Number(b.id === meId) - Number(a.id === meId) || a.display_name.localeCompare(b.display_name));

  return (
    <>
      {reports && reports.open.length > 0 ? <ReportsBlock reports={reports} remove={remove} meId={meId} members={members} /> : null}
      <Block heading={HEADINGS.members}>
        <ul className="nx-set-list" ref={list} aria-label="Members">
          {ordered.map((person) => (
            <li key={person.id} className="nx-set-item" data-person={person.id}>
              <div className="nx-set-item-line">
                <span className="nx-set-item-mark">
                  <Marker {...markerOf(person, presenceOf(person.id))} size="md" />
                </span>
                <Name person={person} />
                <span className="nx-set-item-sub nx-set-mono">
                  @{person.username}
                  {person.is_cohost === true && person.id !== meId ? " · co-host" : ""}
                </span>
                <span className="nx-set-item-buttons">
                  {person.id === meId ? (
                    <span className="nx-set-tag">{person.is_host ? "You, the host" : "You, a co-host"}</span>
                  ) : person.is_host ? (
                    <span className="nx-set-tag">The host</span>
                  ) : asking === person.id ? null : (
                    <span data-do="remove">
                      <Button size="sm" disabled={busy} onClick={() => setAsking(person.id)}>
                        Remove from the server
                      </Button>
                    </span>
                  )}
                </span>
              </div>
              {asking === person.id ? (
                <Question
                  words={`Remove ${person.display_name} from this server? They lose their sign-in and any invite links they made. What they wrote stays, and you can let them back in below.`}
                  yes="Yes, remove"
                  no="Keep them"
                  busy={busy}
                  onYes={() => void save.run(remove(person.id)).then((ok) => ok && setAsking(null))}
                  onNo={() => {
                    setAsking(null);
                    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-person="${CSS.escape(person.id)}"] [data-do="remove"] button`)?.focus());
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
        <SaveLine phase={save.phase.kind === "problem" ? save.phase : { kind: "idle" }} />
      </Block>
      {makeSignInLink ? <SignInLinks people={ordered.filter((person) => person.id !== meId && !person.is_host)} make={makeSignInLink} copyLink={copyLink} now={now} /> : null}
      <Block heading={HEADINGS.removed}>
        {removed === null ? (
          <Note tone="status">Reading who has been removed…</Note>
        ) : removed.length === 0 ? (
          <Note>Nobody has been removed.</Note>
        ) : (
          <ul className="nx-set-list" ref={removedList} aria-label="Removed">
            {removed.map((person) => (
              <li key={person.id} className="nx-set-item" data-person={person.id}>
                <div className="nx-set-item-line">
                  {/* An empty lead, so these names start where the members' names do. */}
                  <span className="nx-set-item-mark" />
                  <Name person={person} />
                  <span className="nx-set-item-sub nx-set-mono">@{person.username}</span>
                  {deleting === person.id ? null : (
                    <span className="nx-set-item-buttons">
                      <Button size="sm" disabled={backBusy} onClick={() => void back.run(restore(person.id))}>
                        Let them back in
                      </Button>
                      {deleteRemoved ? (
                        <span data-do="delete">
                          <Button
                            size="sm"
                            disabled={backBusy}
                            onClick={() => {
                              setEverything(false);
                              back.reset();
                              setDeleting(person.id);
                            }}
                          >
                            Delete account
                          </Button>
                        </span>
                      ) : null}
                    </span>
                  )}
                </div>
                {deleting === person.id && deleteRemoved ? (
                  <Question
                      words={`Delete ${person.display_name}'s account for good? Their name, status and settings go, and it can't be undone. ${
                        everything ? "Their messages, files, reactions and votes in open polls go too." : `What they wrote stays, as “Deleted account”.${selfDm ? " Any DM they had with themselves is deleted either way." : ""}`
                      } Their username stays taken.`}
                      yes="Yes, delete it"
                      no="Keep it"
                      busy={backBusy}
                      onYes={() => void back.run(deleteRemoved(person.id, everything)).then((ok) => ok && setDeleting(null))}
                      onNo={() => {
                        setDeleting(null);
                        requestAnimationFrame(() =>
                          removedList.current?.querySelector<HTMLElement>(`[data-person="${CSS.escape(person.id)}"] [data-do="delete"] button`)?.focus(),
                        );
                      }}
                    >
                      <Checkbox checked={everything} disabled={backBusy} onChange={setEverything}>
                        Also delete everything they wrote
                      </Checkbox>
                    </Question>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <SaveLine phase={back.phase.kind === "problem" ? back.phase : { kind: "idle" }} />
        {deleteRemoved && removed !== null && removed.length > 0 ? (
          <Note>Somebody removed can't sign in to delete their own account. If they ask you to, Delete account does it for them. It can't be undone.</Note>
        ) : null}
        <Note>
          Letting somebody back in isn't an undo. Their old sign-ins stay ended and the invite links they made stay revoked, so they sign in again with their
          password. Their username is the one they always had, and everything they wrote is where they left it.
        </Note>
      </Block>
    </>
  );
}

type MadeLink = { link: string; code: string; expiresAt: number; copied: boolean; name: string };

/**
 * Sign-in links (#581): for somebody who forgot their password, a link that
 * lets them choose a new one. Its own block under Members rather than a
 * button on every row, which a phone has no room for. It asks first, then
 * shows the link once: the server keeps only its hash.
 */
function SignInLinks({
  people,
  make,
  copyLink,
  now,
}: {
  people: readonly User[];
  make: NonNullable<HostPeopleProps["makeSignInLink"]>;
  copyLink: HostPeopleProps["copyLink"];
  now: number;
}) {
  const [who, setWho] = useState("");
  const [asking, setAsking] = useState(false);
  const [made, setMade] = useState<MadeLink | null>(null);
  const save = useSave();
  const busy = save.phase.kind === "saving";
  const person = people.find((one) => one.id === who);
  const choices = [{ value: "", label: "Choose somebody" }, ...people.map((one) => ({ value: one.id, label: `${one.display_name} (@${one.username})` }))];
  const go = (chosen: User) => {
    const pending = make(chosen.id);
    void save.run(pending.then((answer) => ("problem" in answer ? answer.problem : null))).then(async (ok) => {
      setAsking(false);
      if (!ok) return;
      const answer = await pending;
      if ("link" in answer) setMade({ ...answer, name: chosen.display_name });
    });
  };
  return (
    <Block
      heading={HEADINGS.signInLinks}
      lead="For somebody who forgot their password: a link that lets them choose a new one and sign in, once, within a day. It signs them out everywhere else, and their Settings says you made it."
    >
      {people.length === 0 ? (
        <Note>Nobody here to make one for yet.</Note>
      ) : (
        <>
          <Fields>
            <Select
              label="For"
              value={who}
              options={choices}
              onChange={(value) => {
                setWho(value);
                setAsking(false);
                save.reset();
              }}
            />
          </Fields>
          {asking && person ? (
            <Question
              words={`Make a sign-in link for ${person.display_name}? Whoever opens it can choose a new password for @${person.username} and sign in as them. Send it only to ${person.display_name}.`}
              yes="Make and copy"
              no="Not now"
              busy={busy}
              onYes={() => go(person)}
              onNo={() => setAsking(false)}
            />
          ) : (
            <Actions start phase={save.phase.kind === "problem" ? save.phase : undefined}>
              <Button icon="link" disabled={!person || busy} onClick={() => setAsking(true)}>
                Make a sign-in link
              </Button>
            </Actions>
          )}
          {made ? (
            <div className="nx-set-signin-link" data-sign-in-link="">
              <div className="nx-set-bind">
                <code className="nx-set-bind-line">{made.link}</code>
                {copyLink ? (
                  <Button size="sm" icon={made.copied ? "check" : undefined} onClick={() => void copyLink(made.link).then((copied) => setMade({ ...made, copied }))}>
                    {made.copied ? "Copied" : "Copy"}
                  </Button>
                ) : null}
              </div>
              <p className="nx-set-item-meta">{signInLinkMadeWords(made.name, made.expiresAt, made.copied, now)}</p>
            </div>
          ) : null}
        </>
      )}
    </Block>
  );
}

/**
 * The host's open reports (T-1605): who sent each, about whom, the message's
 * words as they were, the note, and the three answers: delete the message,
 * remove the person (asking first, as the members list does), or let it go.
 * There's no count of them anywhere (AGENTS rule 3).
 */
function ReportsBlock({ reports, remove, meId, members }: { reports: HostReports; remove: HostPeopleProps["remove"]; meId: string; members: readonly User[] }) {
  const [asking, setAsking] = useState<string | null>(null);
  const save = useSave();
  const busy = save.phase.kind === "saving";
  const nameOf = (userId: string) => reports.personOf(userId)?.display_name ?? reports.nameless?.(userId) ?? "somebody";
  // Reports reach the host and every co-host (#424): said as it is.
  const shared = members.some((person) => person.id !== meId && (person.is_host || person.is_cohost === true));
  return (
    <Block heading={HEADINGS.reports} lead={shared ? "Sent to the host and the co-hosts, and nobody else. Whoever they're about isn't told, unless they're one of them." : "Sent to you and nobody else. Whoever they're about isn't told."}>
      <ul className="nx-set-list" aria-label="Reports">
        {reports.open.map((report) => {
          const about = reports.personOf(report.user_id);
          const who = nameOf(report.user_id);
          const removable = about !== undefined && about.id !== meId && !about.is_host;
          return (
            <li key={report.id} className="nx-set-item nx-set-report">
              <p className="nx-set-report-meta">
                <span className="nx-set-report-flag">
                  <Icon name="flag" size="sm" />
                </span>
                <span className="nx-set-report-what">
                  <span className="nx-set-report-who">
                    From {nameOf(report.reporter_id)}, about {report.message ? `a message by ${who} in ${reports.placeOf(report.message.room_id)}` : who}
                  </span>
                  <time className="nx-set-mono" dateTime={isoTime(report.created_at)}>
                    {fullTime(report.created_at)}
                  </time>
                </span>
              </p>
              {report.message ? <p className="nx-report-quote">{report.message.excerpt.trim() === "" ? "A file" : report.message.excerpt}</p> : null}
              {report.note ? <p className="nx-set-report-note">"{report.note}"</p> : null}
              {asking === report.id ? (
                <Question
                  words={`Remove ${who} from this server? They lose their sign-in and any invite links they made. What they wrote stays, and you can let them back in below.`}
                  yes="Yes, remove"
                  no="Keep them"
                  busy={busy}
                  onYes={() =>
                    void save
                      .run(remove(report.user_id).then((problem) => (problem === null ? reports.close(report.id) : problem)))
                      .then((ok) => ok && setAsking(null))
                  }
                  onNo={() => setAsking(null)}
                />
              ) : (
                <span className="nx-set-report-buttons">
                  {report.message ? (
                    <Button size="sm" variant="danger" disabled={busy} onClick={() => void save.run(reports.deleteMessage(report))}>
                      Delete message
                    </Button>
                  ) : null}
                  {removable ? (
                    <Button size="sm" disabled={busy} onClick={() => setAsking(report.id)}>
                      Remove {who}…
                    </Button>
                  ) : null}
                  <Button size="sm" variant="quiet" disabled={busy} onClick={() => void save.run(reports.close(report.id))}>
                    Let it go
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <SaveLine phase={save.phase.kind === "problem" ? save.phase : { kind: "idle" }} />
    </Block>
  );
}

// ---------------------------------------------------------------------------
// The server

export interface HostServerProps {
  /**
   * The release the server runs, in words, and whether a newer one is out
   * (#314): `serverVersionLine` in lib/updates.ts. Only the host sees it;
   * left out for a co-host, since who runs the machine updates it (#424).
   */
  version?: {
    words: string;
    behind: boolean;
    /** The newest release, when known: what "What's new" opens. */
    newest: string | null;
    openNotes: (version: string) => void;
    /** The host guide's "Updating the server". */
    openGuide: () => void;
  };
  /**
   * The nightly copies and the disk (#582), from `GET /server`'s `health`.
   * The server tells only the host, so a co-host has none.
   */
  health?: {
    health: ServerHealth;
    now: number;
    /** The host guide's "Backups". */
    openGuide: () => void;
  };
  name: string;
  /** A palette key, or null for none (HOST-9). */
  accent: string | null;
  save: (change: { name: string; accent: string | null }) => Promise<string | null>;
}

export function ServerSection({ version, health, name: savedName, accent: savedAccent, save: saveServer }: HostServerProps) {
  const [name, setName] = useState(savedName);
  const [accent, setAccent] = useState<string | null>(savedAccent);
  const save = useSave();
  const dirty = name.trim() !== savedName || accent !== savedAccent;
  // Follow what's saved, each only while you haven't changed it since: a
  // save that lands while you're choosing again must not undo your choice.
  useFollowSaved(savedName, setName, (held, saved) => held.trim() !== saved, (saved) => saved);
  useFollowSaved(savedAccent, setAccent, (held, saved) => held !== saved, (saved) => saved);
  const ready = dirty && name.trim() !== "" && save.phase.kind !== "saving";
  const submit = () => {
    if (ready) void save.run(saveServer({ name: name.trim(), accent }));
  };
  const change = (next: { name?: string; accent?: string | null }) => {
    if (next.name !== undefined) setName(next.name);
    if (next.accent !== undefined) setAccent(next.accent);
    save.reset();
  };
  const newest = version?.newest ?? null;
  return (
    <>
      {version ? (
        <Block heading={HEADINGS.serverVersion}>
          <Note tone="status">{version.words}</Note>
          {version.behind && newest !== null ? (
            <Actions start>
              <Button icon="go" onClick={version.openGuide}>
                How to update
              </Button>
              <Button variant="quiet" icon="go" onClick={() => version.openNotes(newest)}>
                What's new
              </Button>
            </Actions>
          ) : null}
        </Block>
      ) : null}
      {health ? <MachineBlocks {...health} /> : null}
      <Block heading={HEADINGS.serverName}>
        <TextField label="Server name" hideLabel value={name} hint="What the list says, and what an invite link tells a stranger." onChange={(value) => change({ name: value })} onEnter={submit} />
      </Block>
      <Block heading={HEADINGS.accent} lead="Its color in people's lists: the stripe beside its name, and along its tabs. Everyone keeps their own name colors.">
        <div className="nx-set-swatches" role="group" aria-label="Accent color">
          {PALETTE_KEYS.map((key) => (
            <Swatch key={key} colorKey={key} label={key} pressed={accent === key} onClick={() => change({ accent: accent === key ? null : key })} />
          ))}
        </div>
        <p className="nx-set-accent-name">{accent === null ? "No accent" : accent}</p>
        <Actions phase={save.phase satisfies SavePhase}>
          {accent !== null ? (
            <Button variant="quiet" onClick={() => change({ accent: null })}>
              No accent
            </Button>
          ) : null}
          <Button variant="primary" disabled={!ready} busy={save.phase.kind === "saving"} onClick={submit}>
            Save
          </Button>
        </Actions>
      </Block>
    </>
  );
}

/**
 * The host's machine (#582): when the server last copied its database, and
 * the disk, said only while it's nearly full.
 */
function MachineBlocks({ health, now, openGuide }: NonNullable<HostServerProps["health"]>) {
  const backup = backupLine(health, now);
  const bucket = bucketLine(health, now);
  return (
    <>
      <Block
        heading={HEADINGS.backups}
        lead={
          bucket
            ? "Every night the server copies its database into data/backups, keeps a week of nightly copies and a month of weekly ones, and sends them to your bucket too."
            : "Every night the server copies its database into data/backups, and keeps a week of nightly copies and a month of weekly ones. They're on the same disk, so they won't survive it dying: keep a copy somewhere else too."
        }
      >
        <Note tone={backup.problem ? "problem" : "status"}>{backup.words}</Note>
        {bucket ? <Note tone={bucket.problem ? "problem" : "status"}>{bucket.words}</Note> : null}
        <Actions start>
          <Button variant="quiet" icon="go" onClick={openGuide}>
            How to back up
          </Button>
        </Actions>
      </Block>
      {health.disk_nearly_full || health.file_space_nearly_full ? (
        <Block heading={HEADINGS.disk}>
          {health.disk_nearly_full ? (
            <Note tone="problem">The disk this server runs on has less than a tenth free. When it's full the server stops for everybody, so free some up or move it to a bigger disk.</Note>
          ) : null}
          {health.file_space_nearly_full ? (
            <Note tone="problem">Files take nearly all the room this server allows them (LINGER_POOL_BYTES). If the disk has room, raise it in .env.</Note>
          ) : null}
        </Block>
      ) : null}
    </>
  );
}
