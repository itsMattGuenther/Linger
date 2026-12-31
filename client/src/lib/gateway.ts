/**
 * The gateway store: the frontend's one piece of shared state.
 *
 * AGENTS allows local component state plus exactly one gateway store, and this
 * is it — subscribe-and-notify instead of a state library. React reads it
 * through `useSyncExternalStore`, so every component that cares re-renders on a
 * change and nothing else does.
 *
 * The connection itself is not here. It lives in the Tauri core
 * (ARCHITECTURE §1), which owns reconnecting, resume and sequence numbers and
 * sends two events up: a connection status, and each sequenced server frame.
 * This file folds those frames into a snapshot the UI can render, answers when
 * the core says it needs a fresh access token, and holds each open room's
 * history — because history arrives two ways, as pages over REST and as frames
 * over the socket, and the two have to be stitched together in one place.
 *
 * **One snapshot per server, keyed by base URL (T-412).** The client can be
 * signed into several servers at once, and each one has its own rooms, its own
 * people and its own read markers. Nothing is shared between them: a room id
 * only means anything next to the server it came from. The core tags every
 * event it sends up with the server it belongs to, and every function here
 * either takes that server's `AuthedApi` or the base URL itself.
 *
 * Running `pnpm dev` in a plain browser, with no Tauri underneath, leaves the
 * status on `offline` — the same honest degrading as session storage.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useRef, useSyncExternalStore } from "react";

import type { ClientFrame } from "../generated/ClientFrame";
import type { Attachment } from "../generated/Attachment";
import type { CreateMessageRequest } from "../generated/CreateMessageRequest";
import type { CustomEmoji } from "../generated/CustomEmoji";
import type { EditMessageRequest } from "../generated/EditMessageRequest";
import type { CreatePollRequest } from "../generated/CreatePollRequest";
import type { Message } from "../generated/Message";
import type { MessageId } from "../generated/MessageId";
import type { NotifyRule } from "../generated/NotifyRule";
import type { Report } from "../generated/Report";
import type { ReportRequest } from "../generated/ReportRequest";
import type { Post } from "../generated/Post";
import type { PresenceEntry } from "../generated/PresenceEntry";
import type { PresenceState } from "../generated/PresenceState";
import type { Room } from "../generated/Room";
import type { RoomId } from "../generated/RoomId";
import type { ServerFrame } from "../generated/ServerFrame";
import type { UpdateMeRequest } from "../generated/UpdateMeRequest";
import type { UpdateReadMarkerRequest } from "../generated/UpdateReadMarkerRequest";
import type { User } from "../generated/User";
import type { UserStatus } from "../generated/UserStatus";
import type { UserId } from "../generated/UserId";
import { considerFrame } from "./notify";
import {
  type VoiceDeviceChoice,
  listenVoice,
  voiceFrame,
  voiceJoin,
  voiceLeave,
  voiceControls,
  voicePushToTalk,
  voiceVolume,
} from "./ipc";
import type { IceServers } from "../generated/IceServers";
import type { VoicePeer } from "../generated/VoicePeer";
import { playKnock, playSound, type SoundCue } from "./sound";
import { controlCue, PeerCueLimit, ShareCues, voiceCueToPlay, WatchCues } from "./sound-events";
import { clampVolume, loadVoiceVolumes, type RefusedMicrophone, saveVoiceVolume } from "./voice";
import { ApiError, type AuthedApi, TransportError } from "./api";
import { freshList, laterPlace, postOf, type PostList, streamKeyOf, withoutPost, withPage, withPostFrame } from "./boards";
import { START, advance, type Position } from "./catchup";
import { hostsHere } from "./host";
import { reachLocal } from "./localNetwork";
import { isQuietLine } from "./quietLines";
import { toggled, withGroup } from "./reactions";

/**
 * Mirrors `Status` in `src-tauri/src/gateway.rs`. Allowed to be hand-written:
 * AGENTS rule 7 covers types that cross the *wire*, and this one never leaves
 * the machine. A Rust test pins the `kind` spellings so the halves can't drift.
 */
export type GatewayStatus =
  | { kind: "offline" }
  | { kind: "connecting" }
  | { kind: "connected"; tls: boolean }
  | { kind: "identifying" }
  | { kind: "resuming" }
  | { kind: "ready"; latency_ms: number }
  | { kind: "waiting"; retry_in_ms: number; reason: string }
  | { kind: "needs_token" };

/**
 * One room's loaded history.
 *
 * A room only appears in the store once it has been opened. Message frames for
 * a room nobody has opened are dropped rather than kept, because the page fetch
 * that opens it would fetch them anyway, and half a room's history is worse
 * than none: the gaps are invisible.
 */
export interface RoomStream {
  /** Oldest first. Ids are UUIDv7, so "in id order" is "in time order". */
  messages: Message[];
  /** True once the oldest message held is the oldest the server has. */
  atStart: boolean;
  /**
   * True when the newest message held is the newest the server has — which is
   * every room the ordinary way in, and *not* a room opened on a search hit
   * six months back (`openAround`).
   *
   * It is what makes a detached window safe. A live `message.create` folded
   * into a window that stops in February would sit next to a message from
   * eight months earlier with nothing between them and nothing to say so, and
   * an invisible gap is worse than a message that arrives when you scroll back
   * down to where it belongs. So frames are dropped while this is false, and
   * `loadNewer` reads forwards until the room is whole again.
   */
  atEnd: boolean;
  /**
   * A page is in flight, or an opening whose first page failed is waiting to
   * ask again (`openRoom`). Stops the same backfill firing twice.
   */
  loading: boolean;
  /**
   * True once a page has arrived. A room takes its place in the store before
   * its first page, so a first page that fails leaves it there holding
   * nothing, or only what was said since. That room is not loaded, and
   * `openRoom` opens it again rather than leaving it empty (#468).
   */
  loaded: boolean;
  /**
   * Which opening of the room this history belongs to. `openRoom` and
   * `openAround` each start a new one, and `leaveWindow` goes through
   * `openRoom`. A page asked for under one opening that comes back under
   * another is for history the room no longer holds: it is dropped whole,
   * `loading` included, because that flag now belongs to the new opening's
   * own page. Clearing it early is what let Back to the newest ask for the
   * newest page twice (#266).
   */
  opened: number;
  /**
   * Sends still waiting on the server, shown in the room the instant Enter is
   * pressed rather than after the round trip (issue #128). Never merged into
   * `messages` — that list stays exactly what the server has confirmed, which
   * is what every other reader of it (search, export, resume) depends on.
   */
  pending: PendingSend[];
  /**
   * Sends from here the server has confirmed, by the message's id, each with
   * the made-up id its stand-in had (#750). The conversation draws the
   * message in its stand-in's rows, so they keep the heights already
   * measured; drawn as new rows, they were guessed short for a frame and a
   * long message was left below the bottom. This device only, never sent.
   */
  sentAs?: Record<MessageId, MessageId>;
  /**
   * The message a jump asked for and couldn't reach, when this opening is
   * the newest page the jump fell back to (`openAround`, #1006). The
   * conversation says "Couldn't load that message." here until it's let go
   * of (`letGoOfMissed`: the person left, asked for another message or
   * said something here), or a page brings the message in after all (the
   * newest page had it, or reading back reached it, `reached`). It belongs
   * to the jump's landing: opening the room afresh (at your place, Back to
   * the newest, another jump) or a fresh `ready` starts one that has none.
   * The landing's own page asked for again after giving up (`openRoom`), or
   * joined back to the live end (`leaveWindow` with it), keeps it.
   */
  missed: MessageId | null;
}

/** One not-yet-confirmed send, kept next to its room. */
export interface PendingSend {
  /** Ties this entry to the `sendMessage` call that is still waiting on it. */
  key: number;
  /** A stand-in `Message`, built from what the composer already knows and
   *  given a made-up id so it can never collide with a real one. */
  message: Message;
}

export interface GatewayState {
  status: GatewayStatus;
  /** Who the server says we are. Null until the first `ready`. */
  me: User | null;
  users: User[];
  /**
   * Every account deleted on this server (#650, SPEC §4.19), from `ready` and
   * `user.remove`. None is in `users`: what they left behind is drawn as
   * "Deleted account" (`lib/people`) rather than the "someone" a removed
   * member's messages get. Empty on a server from before.
   */
  deletedUsers: UserId[];
  /**
   * Whether this server can delete an account (#650): false on one from
   * before (0.5.0 and older), whose `ready` doesn't list deleted accounts.
   * Settings says it needs an update rather than offering a delete it would
   * refuse.
   */
  accountDeletion: boolean;
  /** The server's rooms — the same list for everybody. */
  rooms: Room[];
  /**
   * The DMs you are in (SPEC §4.13), which is a different list for every
   * person on the server.
   *
   * Kept apart from `rooms` because the wire keeps them apart, and the wire
   * keeps them apart so that a surface drawing the server's rooms cannot draw
   * somebody's private conversation by forgetting a filter. Mixing them here
   * and filtering at each drawing site would hand that mistake straight back.
   */
  dms: Room[];
  /**
   * The server's boards (SPEC §4.21): rooms for keeping things, made of
   * posts. Kept apart from `rooms` as the wire keeps them (PROTOCOL §3.2),
   * so nothing that draws the server's rooms draws a board by forgetting to
   * look at its kind: a board has no voice, no message of the day and no
   * poll, and its messages are posts and replies.
   */
  boards: Room[];
  /**
   * This session was given boards: its `ready` had `boards`, which a server
   * sends only to an app that said it knows them (PROTOCOL §3.2), as this
   * one does on a computer and a phone (src-tauri `identify`, #992). A
   * server from before boards leaves it false. Every `boards=true` this app
   * sends follows it.
   */
  boardsOn: boolean;
  /**
   * Each board's posts as this window loaded them (`lib/boards.ts`), by the
   * board's id. Per window, like `streams`: never in a snapshot, and gone
   * with a fresh `ready`, when the board on screen asks again.
   */
  posts: Record<string, PostList>;
  /**
   * Posts this window has open or looked up, as they now are, by the post's
   * id: what a post's header shows (its title, who started it, its pin),
   * whether or not the board's list holds it. Kept up by `post.update`.
   */
  postHeld: Record<string, Post>;
  /**
   * Posts this window is looking up by id (`lookUpPost`), with no row held
   * yet: a `post.update` heard meanwhile is kept in `postHeld`, and the
   * answer, which can be older, doesn't replace it.
   */
  postAsking: Record<string, true>;
  /**
   * Your place in each post this window knows of, by the post's id: the
   * newest message in it you've read, or null for nothing yet (PROTOCOL §4).
   * A position, never a count. Seeded by each page of posts, moved forward
   * by `read.update` with a `post_id`, by your own posts and replies, and by
   * reading. Per window: each window's pages seed its own, and every window
   * hears the frames that move them.
   */
  postRead: Record<string, MessageId | null>;
  /** Posts the host or a co-host deleted whole while this window held them (`post.delete`): an open one says so. */
  postsGone: Record<string, true>;
  presence: PresenceEntry[];
  /** Who is in each room, keyed by room id. */
  occupancy: Record<string, UserId[]>;
  /**
   * Loaded history, keyed by room id, or on a board by the post's id
   * (`streamKeyOf` in lib/boards.ts): each post is its own history.
   */
  streams: Record<string, RoomStream>;
  /**
   * Who is typing where: room id, or a post's id on a board, → user id →
   * when they last said so. Kept as a
   * moment rather than a boolean because nobody sends a "stopped" — the signal
   * simply goes stale, and `typistsIn` is what decides when.
   */
  typing: Record<string, Record<string, number>>;
  /**
   * Room id → the newest message you have read, as far as the server knows.
   *
   * This is a *position*, never a quantity. Nothing in this file, and nothing
   * downstream of it, subtracts two of these to get a number — SPEC §4.2 is the
   * whole point of the app and a count is the thing it refuses to have.
   */
  read: Record<string, MessageId>;
  /** Initial marker fetch settled; opening a room must wait before marking it read. */
  readLoaded: boolean;
  /**
   * Room id → the newest message that exists. Seeded from `ready` and kept up
   * to date by `message.create`, because the server computes a room's
   * `last_message_id` when it is asked for and never pushes a new one. A
   * board is a room here: its newest post or reply, not yours or a blocked
   * person's, is what makes its row bold. A post's id holds the newest
   * message in that post, any author's, which reading a post forwards
   * checks against (`fetchWindow`).
   *
   * Compared against `read`, this is the whole of the label-weight change: a
   * room either has something in it you have not seen, or it does not.
   */
  newest: Record<string, MessageId>;
  /**
   * Room id, or a post's id, → the message the "you left off here" line sits after.
   *
   * Pinned the first time you open the room in this run of the app and then
   * left alone, even as you read past it. That is SPEC §4.2's "persists until
   * scrolled past and stays visible for the rest of the session": a line that
   * moved while you were reading would be a line you could never use to find
   * your way back to where you started.
   */
  leftOff: Record<string, MessageId>;
  /** "Always notify me when this person posts" (SPEC §4.2). */
  notifyRules: NotifyRule[];
  /**
   * Who you've blocked on this server (PROTOCOL §5, "Report and block"):
   * each of their messages is drawn as a grey line you can open, and none
   * chimes or lights a DM. Kept up by `block.update`, so a block made on
   * another of your devices holds here at once.
   */
  blocked: UserId[];
  /**
   * The open reports, for the host, newest first; null for anybody else, and
   * until they've loaded. The list is the reports themselves: nothing here
   * or anywhere counts them (AGENTS rule 3).
   */
  reports: Report[] | null;
  /**
   * User id → when this client watched their connection go away.
   *
   * The roster says how long somebody has been gone, and the server is no help
   * for the people who left while we were watching: it writes `last_seen_at` on
   * disconnect and never pushes the new value. Our own observation is the
   * fresher of the two, so it is kept. A fresh `ready` throws it away, because
   * the users it carries are freshly read from the database.
   */
  offlineAt: Record<string, number>;
  /**
   * Knocks that have not faded yet (SPEC §4.9, T-1102).
   *
   * The one piece of this snapshot that is *not* a copy of something the
   * server is holding: a knock is not stored at either end, so this list is
   * the only place it exists, and it is empty again a few seconds later.
   *
   * A second knock from the same person takes the first one's place as a
   * fresh card, with a new id, so it is seen again rather than stacked
   * (#512); at most `MAX_KNOCK_CARDS` are held, the newest. Nothing counts
   * them, nothing keeps them, and nothing shows them after they have gone —
   * SPEC §4.9 is emphatic that a knock which leaves something sitting there
   * has become a message.
   */
  knocks: Knock[];
  /**
   * This connection's session id, from `ready`. Voice is keyed by session
   * (PROTOCOL §8: a peer is a client, not a person), so joining needs it.
   */
  sessionId: string | null;
  /**
   * Who is in voice, per room: the server's whole list every time
   * (`voice.state` is a snapshot, never a delta). A room with nobody in
   * voice has no entry. Filtered by the server before it gets here, so a
   * DM's voice never reaches a non-member.
   */
  voice: Record<string, VoicePeer[]>;
  /**
   * The server's own emoji (#359): the whole set from `ready`, replaced whole
   * by every `emoji.update`. A message from this server draws a `:name:` in
   * it as the picture. Empty on a server from before custom emoji.
   */
  emoji: CustomEmoji[];
  /**
   * Whether this server can hold emoji of its own: false on one from before
   * them (0.4.8 and older), whose `ready` has no `emoji` (#359). Its host's
   * Settings say to update it rather than offering an add that would fail.
   */
  ownEmoji: boolean;
  /**
   * Whether this server takes any emoji as a reaction (#485): false on one
   * from before (0.4.10 and older), whose `ready` doesn't say so. The app
   * offers no reactions there, rather than buttons the server would refuse.
   */
  reactions: boolean;
  /**
   * Whether this server takes a DM with only you in it (#1129): false on one
   * from before, whose `ready` doesn't say so. Your own row in People opens
   * that DM, so without it you aren't there.
   */
  selfDm: boolean;
  /**
   * Our own seat, while we have one. Local state: the server knows we are
   * in voice and our self-reported controls. Device health, speaking levels
   * and per-person volume remain local (SPEC §4.14).
   */
  myVoice: MyVoice | null;
  /**
   * The last try at starting voice failed, where, and the shell's reason
   * (#261). Cleared by the next try. A failed start used to leave nothing
   * behind: the strip blinked "opening" and went back, and nobody could tell
   * why voice wouldn't start. `devices` is what that try asked for, `null`
   * being the system default, which says what fixes it (#273).
   */
  voiceFailed: { roomId: RoomId; problem: string; devices: VoiceDeviceChoice } | null;
  /**
   * Why we're out of this room's voice, so its strip, and the list, can say
   * so instead of just showing Join: the host took us out (#423), or iOS
   * let go of the phone's window, and the page and its voice with it (#851).
   * Cleared by the next try at joining, or waved off (`forgetVoiceOut`).
   */
  voiceOut: VoiceOut | null;
  /**
   * Messages somebody linked to (#993, SPEC §4.7), by id: what this window's
   * cards asked the server about (`lookUpLinked`), which a click opens
   * without asking. Kept fresh by the message frames, so an edit shows and
   * a delete takes the words away. Like loaded history, each window keeps its
   * own, and a fresh `ready` forgets them, so the cards ask again.
   */
  linked: Record<MessageId, Linked>;
  /**
   * A card's ask out for each linked message (#993), by its number. A frame
   * that could make the answer out of date (an edit or delete of it, leaving
   * or joining a DM), the connection going down or coming back, and a fresh
   * `ready` all take the number away, and an answer whose number isn't here
   * any more is dropped (`lookUpLinked`). An edit's frame is kept in its place;
   * a drop that leaves nothing in its place bumps `linkedEpoch`.
   */
  linkedAsking: Record<MessageId, number>;
  /**
   * Goes up whenever linked messages are forgotten (a fresh `ready`, being
   * added to a DM, which may make one you couldn't see one you can), or a
   * card's answer was dropped with nothing in its place, so the cards drawn
   * ask again.
   */
  linkedEpoch: number;
}

/**
 * A message a link points at (#993), as the server answered us: the message
 * as it is now, or `unseen`, its one answer for a message that isn't there
 * and for one we may not read, which are never told apart.
 */
export type Linked = { kind: "message"; message: Message } | { kind: "unseen" };

/** Why voice ended in a room without us leaving it (`GatewayState.voiceOut`). */
export interface VoiceOut {
  roomId: RoomId;
  why: "taken-out" | "away";
}

/** Everything about being in voice that is this client's alone. */
export interface MyVoice {
  roomId: RoomId;
  /**
   * You muted yourself: sending silence, and the room is told. Yours; nobody
   * else can set it. Push-to-talk's key never sets it (#232).
   */
  muted: boolean;
  deafened: boolean;
  /** Mic choice to restore after deafen. */
  mutedBeforeDeafen: boolean;
  /**
   * Push-to-talk is on for this call: the microphone is open only while
   * `talkHeld`. Settings can turn it on or off mid-call (#231).
   */
  pushToTalk: boolean;
  /**
   * The push-to-talk key is held down right now. Only means something with
   * `pushToTalk`; the room is never told (#232). See `closedByKey`.
   */
  talkHeld: boolean;
  moved: boolean;
  /**
   * What the core says the microphone is doing: `opening` until the
   * devices are open, `sending` while frames flow, `stopped` if the device
   * went away mid-call (T-1405 will make that recover).
   */
  audio: string;
  /**
   * The microphone picked in Settings, when it wouldn't open and the system
   * default is standing in for it (#398); null otherwise.
   */
  refused: RefusedMicrophone | null;
  /** Peer session id → its connection state, as the core reports it. */
  peers: Record<string, string>;
  /** Peer session id → whether they are talking right now. */
  speaking: Record<string, boolean>;
  /** Whether *we* are — what the microphone is sending, after mute. */
  talking: boolean;
  /** Peer session id → how loud they play for us. 1 is as sent. */
  volumes: Record<string, number>;
}

/** One knock, on its way to a card that fades. `id` is local to this client:
 *  the wire carries no id, because there is nothing to refer back to. */
export interface Knock {
  id: string;
  from: UserId;
  /** When it arrived, by this machine's clock. */
  at: number;
}

/**
 * How long a knock's card stays before it goes on its own.
 *
 * Long enough to look up and see who it was, short enough that it is gone
 * before it becomes something you have to deal with. There is no dismiss
 * button, so this number is the entire lifetime of the thing.
 */
export const KNOCK_TTL_MS = 8_000;

/**
 * The most knock cards over the list at once, the newest (#512). Forty
 * people knocking at once stacked forty cards over the whole list for eight
 * seconds; a card is a tap on the shoulder, not a queue to work through.
 */
export const MAX_KNOCK_CARDS = 3;

/** Ids for knock cards that arrive without a sequence number, which a
 *  knock never should: the ones that do are named by it (see `apply`). */
let knockSeq = 0;

/** Ids for pending sends, the same way — local only, never sent anywhere. */
let pendingSeq = 0;

const EMPTY: GatewayState = {
  status: { kind: "offline" },
  me: null,
  users: [],
  deletedUsers: [],
  accountDeletion: false,
  rooms: [],
  dms: [],
  boards: [],
  boardsOn: false,
  posts: {},
  postHeld: {},
  postAsking: {},
  postRead: {},
  postsGone: {},
  presence: [],
  occupancy: {},
  streams: {},
  typing: {},
  read: {},
  readLoaded: false,
  newest: {},
  leftOff: {},
  notifyRules: [],
  blocked: [],
  reports: null,
  offlineAt: {},
  knocks: [],
  sessionId: null,
  voice: {},
  emoji: [],
  ownEmoji: false,
  reactions: false,
  selfDm: false,
  myVoice: null,
  voiceFailed: null,
  voiceOut: null,
  linked: {},
  linkedAsking: {},
  linkedEpoch: 0,
};

/**
 * Every server's snapshot, keyed by base URL. Replaced rather than mutated, so
 * `useSyncExternalStore` sees a new object exactly when something changed.
 */
let states: Record<string, GatewayState> = {};
const listeners = new Set<() => void>();

function announce(): void {
  for (const notify of listeners) notify();
}

/** One server's snapshot. A server we have never connected to reads as empty,
 *  which is what lets a component render before its connection is up. */
function stateOf(server: string): GatewayState {
  return states[server] ?? EMPTY;
}

function publish(server: string, next: GatewayState): void {
  states = { ...states, [server]: next };
  announce();
}

function forget(server: string): void {
  if (!(server in states)) return;
  const next = { ...states };
  delete next[server];
  states = next;
  announce();
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/** Subscribe a component to one server's gateway. */
export function useGateway(server: string): GatewayState {
  return useSyncExternalStore(subscribe, () => stateOf(server));
}

/** One server's snapshot, outside React. The hook above is the door for
 *  components; this is the same read for anything that is not one. */
export function serverState(server: string): GatewayState {
  return stateOf(server);
}

/**
 * Subscribe to a few servers only, the ones a component shows: it's drawn
 * again when one of them changes, not when any server does (#533). The
 * same record comes back for as long as none of them has changed, and a
 * server not connected to yet isn't in it.
 */
export function useServersAmong(servers: readonly string[]): Readonly<Record<string, GatewayState>> {
  const held = useRef<Readonly<Record<string, GatewayState>>>({});
  const pick = useCallback(() => {
    const last = held.current;
    const wanted = servers.filter((server) => server in states);
    const same = wanted.length === Object.keys(last).length && wanted.every((server) => last[server] === states[server]);
    if (!same) held.current = Object.fromEntries(wanted.map((server) => [server, stateOf(server)]));
    return held.current;
  }, [servers]);
  return useSyncExternalStore(subscribe, pick);
}

/**
 * One value worked out from every server's state, for a component that needs
 * only that: drawn again when the value changes, not at every change on every
 * server (#533). React compares it with `Object.is`, so it's a string or a
 * number, or an object kept as it was.
 */
export function useServersPick<T>(pick: (servers: Readonly<Record<string, GatewayState>>) => T): T {
  return useSyncExternalStore(subscribe, () => pick(states));
}

/** Subscribe to every server at once, for a window that needs all of them,
 *  not one: the list, Settings, and Search and Media's servers. It hands back
 *  a new object at every change on any server, somebody typing included, so
 *  anything worked out from it that asks a server keys on what it really
 *  uses (#1007). */
export function useServers(): Record<string, GatewayState> {
  return useSyncExternalStore(subscribe, () => states);
}

// ---------------------------------------------------------------------------
// Folding frames into the snapshot
// ---------------------------------------------------------------------------

/** Replace an entry keyed by id, or append it if it's new. */
function upsert<T>(list: T[], item: T, sameAs: (candidate: T) => boolean): T[] {
  const at = list.findIndex(sameAs);
  if (at < 0) return [...list, item];
  const next = [...list];
  next[at] = item;
  return next;
}

/** The newest message in each room, as `ready` describes them. */
function newestFrom(rooms: Room[]): Record<string, MessageId> {
  const newest: Record<string, MessageId> = {};
  for (const room of rooms) {
    if (room.last_message_id !== null) newest[room.id] = room.last_message_id;
  }
  return newest;
}

function occupancyFrom(presence: PresenceEntry[]): Record<string, UserId[]> {
  const rooms: Record<string, UserId[]> = {};
  for (const entry of presence) {
    if (entry.room_id === null) continue;
    (rooms[entry.room_id] ??= []).push(entry.user_id);
  }
  return rooms;
}

/**
 * Move one person in the occupancy map to match their presence. Presence
 * and occupancy frames arrive a beat apart, so rebuilding the *whole* map
 * from presence would drop anyone whose occupancy we have already seen and
 * whose presence we have not.
 */
function occupancyWith(
  occupancy: Record<string, UserId[]>,
  entry: PresenceEntry,
): Record<string, UserId[]> {
  let changed = false;
  const next: Record<string, UserId[]> = {};
  for (const [roomId, ids] of Object.entries(occupancy)) {
    if (!ids.includes(entry.user_id)) {
      next[roomId] = ids;
      continue;
    }
    changed = true;
    const without = ids.filter((id) => id !== entry.user_id);
    if (without.length > 0) next[roomId] = without;
  }
  if (entry.room_id !== null) {
    const held = next[entry.room_id] ?? [];
    if (!held.includes(entry.user_id)) {
      next[entry.room_id] = [...held, entry.user_id];
      changed = true;
    }
  }
  return changed ? next : occupancy;
}

/**
 * Keep `offlineAt` in step with one presence change. Pure, and separate,
 * because "when did they go" is the only thing on a roster card the server
 * does not tell us outright.
 */
function markOffline(
  held: Record<string, number>,
  userId: UserId,
  was: PresenceState,
  now: PresenceState,
): Record<string, number> {
  if (now === "offline") {
    if (was === "offline") return held;
    return { ...held, [userId]: Date.now() };
  }
  if (held[userId] === undefined) return held;
  const next = { ...held };
  delete next[userId];
  return next;
}

/**
 * How many messages one page of history holds. The server clamps `limit` to
 * 100 (PROTOCOL §4), so this is as much as one round trip can ever bring.
 */
const PAGE_SIZE = 100;

function byId(a: Message, b: Message): number {
  if (a.id < b.id) return -1;
  return a.id > b.id ? 1 : 0;
}

/** Insert or replace one message, keeping the list in id order. */
function mergeMessage(list: Message[], message: Message): Message[] {
  const at = list.findIndex((held) => held.id === message.id);
  if (at >= 0) {
    const next = [...list];
    next[at] = message;
    return next;
  }
  const newest = list[list.length - 1];
  // Nearly always: something newer than everything we hold.
  if (newest === undefined || newest.id < message.id) return [...list, message];
  return [...list, message].sort(byId);
}

/**
 * Whether a confirmed message is the one a still-open send was waiting for.
 *
 * There is no id the two share — a stand-in's id is made up locally, and the
 * server never sees it — so this matches on what was actually said. That is
 * enough to catch the one race there is: the server's live announcement of a
 * new message reaching this client before that message's own send call gets
 * its answer back (`sendMessage` below). Whichever arrives first clears the
 * stand-in; the other is then a no-op.
 */
function matchesPending(pending: Message, confirmed: Message): boolean {
  return (
    pending.room_id === confirmed.room_id &&
    pending.author_id === confirmed.author_id &&
    pending.body === confirmed.body &&
    pending.reply_to === confirmed.reply_to &&
    pending.post_id === confirmed.post_id &&
    pending.attachments.length === confirmed.attachments.length &&
    pending.attachments.every((one, index) => one.id === confirmed.attachments[index]?.id)
  );
}

/** Fold a fetched page (the server sends newest-first) into what we hold. */
function mergePage(list: Message[], page: Message[]): Message[] {
  if (page.length === 0) return list;
  const older = [...page].sort(byId);
  const first = list[0];
  const last = older[older.length - 1];
  // Backfill asks for everything `before` the oldest message we hold, so the
  // ordinary case is a block that belongs entirely above the list. The slow
  // path is for the one race there is: a message arriving over the socket
  // while the first page of the same room is still on the wire.
  if (first === undefined || last === undefined || last.id < first.id) {
    return [...older, ...list];
  }
  const byKey = new Map(list.map((held) => [held.id, held]));
  for (const message of older) byKey.set(message.id, message);
  return [...byKey.values()].sort(byId);
}

/**
 * Rewrite one room's stream inside a snapshot. Returning the stream unchanged
 * returns the snapshot unchanged, so a frame that touches nothing re-renders
 * nothing.
 */
function withStream(
  current: GatewayState,
  roomId: RoomId,
  change: (stream: RoomStream) => RoomStream,
): GatewayState {
  const stream = current.streams[roomId];
  if (!stream) return current;
  const next = change(stream);
  if (next === stream) return current;
  return { ...current, streams: { ...current.streams, [roomId]: inStep(stream, next) } };
}

/**
 * A room's history as it's kept (#766): whatever changed it, the state kept
 * beside its messages stays in step with them. Every write of a room's
 * history goes through here (`putStream`, `withStream`, `releaseOtherRooms`),
 * so such state is kept in step in one place, not by each of the places that
 * change the history: two of them once forgot (#759).
 *
 * `sentAs` (#750), the stand-in id each send from here had: an entry goes
 * when its message is let go of, so the map doesn't grow for as long as the
 * connection lasts, and stays while its message is held, even through a
 * change that built the room afresh without it (a page read forwards).
 */
function inStep(previous: RoomStream | undefined, next: RoomStream): RoomStream {
  const sentAs = next.sentAs ?? previous?.sentAs;
  if (sentAs === undefined) return next;
  const kept: Record<MessageId, MessageId> = {};
  let count = 0;
  for (const message of next.messages) {
    const standIn = sentAs[message.id];
    if (standIn === undefined) continue;
    kept[message.id] = standIn;
    count += 1;
  }
  if (count === Object.keys(sentAs).length) return sentAs === next.sentAs ? next : { ...next, sentAs };
  return { ...next, sentAs: count === 0 ? undefined : kept };
}

/**
 * Rewrite one message's reactions wherever it's loaded. Unchanged reactions
 * return the snapshot unchanged, so nothing redraws.
 */
function withReactions(current: GatewayState, messageId: MessageId, change: (groups: Message["reactions"]) => Message["reactions"]): GatewayState {
  for (const [roomId, stream] of Object.entries(current.streams)) {
    const held = stream.messages.find((one) => one.id === messageId);
    if (!held) continue;
    const reactions = change(held.reactions);
    if (reactions === held.reactions) return current;
    return withStream(current, roomId, (room) => ({
      ...room,
      messages: room.messages.map((one) => (one.id === messageId ? { ...one, reactions } : one)),
    }));
  }
  return current;
}

/** Forget that somebody was typing in a room. */
function stoppedTyping(current: GatewayState, roomId: RoomId, userId: UserId): GatewayState {
  const room = current.typing[roomId];
  if (!room || room[userId] === undefined) return current;
  const next = { ...room };
  delete next[userId];
  return { ...current, typing: { ...current.typing, [roomId]: next } };
}

/** A record without one key, or the same record when it never had it. */
function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * You left a group DM (#565), here or on another device: everything this
 * copy holds about it goes, so nothing can draw it, light it or find it. The
 * list's row, a tab beside it and a conversation's own window all go with it,
 * since each asks the store whether its conversation still exists.
 *
 * Your seat in its voice isn't touched here: the server ended it first, with
 * `voice.removed`, which is how the voice core is told to let go.
 */
function leftDm(current: GatewayState, roomId: RoomId): GatewayState {
  if (!current.dms.some((dm) => dm.id === roomId)) return current;
  return {
    ...current,
    dms: current.dms.filter((dm) => dm.id !== roomId),
    streams: withoutKey(current.streams, roomId),
    typing: withoutKey(current.typing, roomId),
    newest: withoutKey(current.newest, roomId),
    read: withoutKey(current.read, roomId),
    leftOff: withoutKey(current.leftOff, roomId),
    voice: withoutKey(current.voice, roomId),
    // The server dropped your rules naming it; so does this copy.
    notifyRules: current.notifyRules.some((rule) => rule.room_id === roomId) ? current.notifyRules.filter((rule) => rule.room_id !== roomId) : current.notifyRules,
    voiceFailed: current.voiceFailed?.roomId === roomId ? null : current.voiceFailed,
    voiceOut: current.voiceOut?.roomId === roomId ? null : current.voiceOut,
    // Out of it, a link into it is one we can't see any more (#993), and
    // an answer out may be from before: none of them counts now.
    linked: linkedOutOf(current.linked, roomId),
    linkedAsking: {},
  };
}

/** A conversation's linked messages as ones we can't see: we've left it (#993). */
function linkedOutOf(linked: Record<MessageId, Linked>, roomId: RoomId): Record<MessageId, Linked> {
  let next: Record<MessageId, Linked> | null = null;
  for (const [id, one] of Object.entries(linked)) {
    if (one.kind !== "message" || one.message.room_id !== roomId) continue;
    next ??= { ...linked };
    next[id] = { kind: "unseen" };
  }
  return next ?? linked;
}

/**
 * Added to a DM (#993): a linked message we couldn't see may be one we can
 * now, so every "can't see" is forgotten, an answer out may be from before,
 * and the cards ask again.
 */
function linkedIntoDm(current: GatewayState): GatewayState {
  const linked = Object.fromEntries(Object.entries(current.linked).filter(([, one]) => one.kind !== "unseen"));
  return { ...current, linked, linkedAsking: {}, linkedEpoch: current.linkedEpoch + 1 };
}

/** A linked message as a frame left it, if it's one we hold (#993). */
function linkedNow(linked: Record<MessageId, Linked>, id: MessageId, change: (message: Message) => Message): Record<MessageId, Linked> {
  const held = linked[id];
  if (held?.kind !== "message") return linked;
  return { ...linked, [id]: { kind: "message", message: change(held.message) } };
}

/**
 * Which history holds a message: its room's, or on a board, the post's that
 * has it. Null when none does.
 */
function holderOf(current: GatewayState, roomId: RoomId, id: MessageId): string | null {
  if (current.streams[roomId]?.messages.some((held) => held.id === id)) return roomId;
  for (const [key, stream] of Object.entries(current.streams)) {
    if (stream.messages.some((held) => held.id === id)) return key;
  }
  return null;
}

/** A message of a post deleted whole, as it's shown from then on: no words, no files, no title. */
function goneWithPost(held: Message): Message {
  // Already so: the same message, so a gone post's rows aren't drawn again on every write.
  if (held.deleted_at !== null && held.body === "" && held.attachments.length === 0 && (held.title ?? "") === "") return held;
  return { ...held, body: "", attachments: [], deleted_at: held.deleted_at ?? Date.now(), ...(held.title === undefined ? {} : { title: "" }) };
}

/**
 * A post deleted whole (`post.delete`, PROTOCOL §4): out of its board's
 * list and every page to come, each of its messages held shown as deleted,
 * an open one saying so, and your place in it gone. An answer about a
 * linked message still out may hold its words, so none counts now.
 */
function postDeleted(current: GatewayState, id: MessageId, roomId: RoomId): GatewayState {
  const next = withStream(current, id, (stream) => ({ ...stream, messages: stream.messages.map(goneWithPost), pending: [] }));
  const list = next.posts[roomId];
  let linked: Record<MessageId, Linked> | null = null;
  for (const [key, one] of Object.entries(next.linked)) {
    if (one.kind !== "message" || postOf(one.message) !== id) continue;
    linked ??= { ...next.linked };
    linked[key] = { kind: "message", message: goneWithPost(one.message) };
  }
  return {
    ...next,
    posts: list === undefined ? next.posts : { ...next.posts, [roomId]: withoutPost(list, id) },
    postHeld: withoutKey(next.postHeld, id),
    postRead: withoutKey(next.postRead, id),
    postsGone: { ...next.postsGone, [id]: true },
    typing: withoutKey(next.typing, id),
    linked: linked ?? next.linked,
    linkedAsking: {},
  };
}

/**
 * Apply one server frame. Pure, and exported because every window of the
 * Buddy list client folds the same frames with it (docs/design/architecture.md).
 */
export function apply(current: GatewayState, frame: ServerFrame): GatewayState {
  switch (frame.op) {
    case "ready":
      // A fresh `ready` replaces everything. It arrives after a re-identify,
      // which is exactly when our copy is the thing that can't be trusted.
      // Loaded history goes with it: re-identifying means the resume window
      // lapsed, so there may be messages we never saw, and a hole in the middle
      // of a room is invisible in a way an empty room is not. The open room
      // refetches, which costs one request and a scroll position.
      return {
        ...current,
        me: frame.d.user,
        users: frame.d.users,
        deletedUsers: frame.d.deleted_users ?? [],
        accountDeletion: Array.isArray(frame.d.deleted_users),
        rooms: frame.d.rooms,
        dms: frame.d.dms,
        // Only for a session that said it knows boards (PROTOCOL §3.2).
        boards: frame.d.boards ?? [],
        boardsOn: Array.isArray(frame.d.boards),
        // A board's posts and your places in them go with loaded history:
        // a frame missed while the session was gone could have moved any of
        // them. The board on screen asks again.
        posts: {},
        postHeld: {},
        postAsking: {},
        postRead: {},
        postsGone: {},
        presence: frame.d.presence,
        occupancy: occupancyFrom(frame.d.presence),
        streams: {},
        typing: {},
        offlineAt: {},
        // A knock is a tap on the shoulder. One that was on screen before the
        // connection dropped has stopped meaning anything by the time we are
        // back, so it goes with the rest of the transient state.
        knocks: [],
        // A fresh `ready` is a fresh session, and a voice seat belongs to a
        // session (PROTOCOL §8): the old one is gone at the server, so it
        // goes here too, and the listener that folds this frame tells the
        // core to let go of the devices (#589). Seed visible rooms without
        // opening our microphone.
        sessionId: frame.d.session_id,
        voice: Object.fromEntries((frame.d.voice ?? []).map((room) => [room.room_id, room.peers])),
        emoji: frame.d.emoji ?? [],
        ownEmoji: Array.isArray(frame.d.emoji),
        reactions: frame.d.reactions === true,
        selfDm: frame.d.self_dm === true,
        myVoice: null,
        // Linked messages go with loaded history, for the same reason: the
        // cards ask again (#993). An answer still out was asked for in the
        // last session, and isn't kept when it comes.
        linked: {},
        linkedAsking: {},
        linkedEpoch: current.linkedEpoch + 1,
        // `read` and `leftOff` survive: one is a copy of something the server
        // is holding for us, and the other is where this session started, which
        // a reconnect does not change.
        newest: newestFrom([...frame.d.rooms, ...frame.d.dms, ...(frame.d.boards ?? [])]),
      };
    case "voice.state": {
      // The whole list, every time (PROTOCOL §8). An empty one is nobody,
      // and nobody is no entry rather than an empty entry, so "is anybody in
      // voice here" is one lookup.
      const { room_id, peers } = frame.d;
      const voice = { ...current.voice };
      if (peers.length === 0) delete voice[room_id];
      else voice[room_id] = peers;
      // If we thought we had a seat in this room and the server's list does
      // not have our session in it, we do not. The server ends a seat when a
      // session does (a lapsed resume window, say), and the core is told to
      // let go by the listener that folds this frame.
      const mine = current.myVoice;
      const seated =
        mine === null ||
        mine.roomId !== room_id ||
        peers.some((peer) => peer.session_id === current.sessionId);
      return { ...current, voice, myVoice: seated ? mine : null };
    }
    case "voice.removed": {
      // The host took this session out of the room's voice (#423). The
      // room's `voice.state` without us follows, and would end the seat on
      // its own; this says why, and ends it now.
      const { room_id } = frame.d;
      const mine = current.myVoice;
      return { ...current, myVoice: mine !== null && mine.roomId === room_id ? null : mine, voiceOut: { roomId: room_id, why: "taken-out" } };
    }
    case "presence.update": {
      const entry = frame.d;
      const was = current.presence.find((p) => p.user_id === entry.user_id)?.state ?? "offline";
      const presence = upsert(current.presence, entry, (p) => p.user_id === entry.user_id);
      return {
        ...current,
        presence,
        // Occupancy frames arrive a beat earlier. Fold this person into
        // the map without rebuilding it, so someone whose occupancy we
        // already have is not dropped while theirs is still on the wire.
        occupancy: occupancyWith(current.occupancy, entry),
        // Note the moment somebody drops off, and forget it when they come
        // back. Only the *transition* sets it: a second offline frame for
        // somebody already gone must not restart their clock.
        offlineAt: markOffline(current.offlineAt, entry.user_id, was, entry.state),
      };
    }
    case "user.update": {
      const user = frame.d;
      // `upsert` appends when the id is unknown, which is what makes this frame
      // do double duty: it is "their name changed" and "here is somebody you
      // did not have" — a person who just registered, or a member the host let
      // back in (PROTOCOL §8).
      const mine = current.me?.id === user.id;
      return {
        ...current,
        me: mine ? user : current.me,
        users: upsert(current.users, user, (u) => u.id === user.id),
        // No longer a co-host (#424): the reports aren't yours to hold. The
        // listener asks for them when you become one.
        reports: mine && !hostsHere(user) ? null : current.reports,
      };
    }
    case "user.remove": {
      // The host removed them (T-413), or the account was deleted (#650).
      // The roster is built by mapping over `users`, so dropping them here is
      // the whole of the card going away. Their presence goes too: an entry
      // for somebody nobody can draw is a row of state that outlives the
      // person it describes.
      const { user_id, deleted } = frame.d;
      // Somebody the host had removed can be deleted too, and isn't listed:
      // only the label changes.
      const deletedUsers =
        deleted === true && !current.deletedUsers.includes(user_id) ? [...current.deletedUsers, user_id] : current.deletedUsers;
      if (!current.users.some((u) => u.id === user_id)) {
        return deletedUsers === current.deletedUsers ? current : { ...current, deletedUsers };
      }
      const offlineAt = { ...current.offlineAt };
      delete offlineAt[user_id];
      return {
        ...current,
        users: current.users.filter((u) => u.id !== user_id),
        deletedUsers,
        presence: current.presence.filter((p) => p.user_id !== user_id),
        offlineAt,
      };
    }
    case "room.create":
    case "room.update": {
      const room = frame.d;
      // Which list it belongs in is the room's own answer, not the frame's.
      // A DM's `room.create` only ever reaches its members (PROTOCOL §8), so
      // arriving here at all means this one is ours — but it still goes in the
      // list for its kind, because `rooms` is what the rail draws as the
      // server's rooms and a DM is not one of them.
      const same = (r: Room): boolean => r.id === room.id;
      // A board has a list of its own, as on the wire (PROTOCOL §3.2).
      if (room.kind === "board") return { ...current, boards: upsert(current.boards, room, same) };
      if (room.kind !== "dm") return { ...current, rooms: upsert(current.rooms, room, same) };
      const added = { ...current, dms: upsert(current.dms, room, same) };
      // A DM we weren't in: linked messages in it may be ours to see now (#993).
      return current.dms.some(same) ? added : linkedIntoDm(added);
    }
    case "dm.remove":
      // You left this group DM (#565), from this window or anywhere else
      // you're signed in. The server sends nothing more about it.
      return leftDm(current, frame.d.room_id);
    case "room.occupancy":
      return {
        ...current,
        occupancy: { ...current.occupancy, [frame.d.room_id]: frame.d.user_ids },
      };
    case "message.create":
    case "message.update": {
      const message = frame.d;
      // On a board, a post's opening and its replies are the post's own
      // history, kept under its id (lib/boards.ts).
      const key = streamKeyOf(message);
      const post = postOf(message);
      // In a post deleted whole: a reply or an edit made just before the
      // delete can come after it, and would bring words back. Dropped.
      if (post !== null && current.postsGone[post] === true) return current;
      let next = withStream(current, key, (stream) => {
        // A room showing a historical window (a search hit, `openAround`) is
        // not at the newest message, so a new one does not join onto what it
        // holds — folding it in would put August next to February with nothing
        // between them and nothing to say so. It is dropped, the same way a
        // frame for a room nobody has opened is, and reading forwards
        // (`loadNewer`) picks it up in its place. An *update* to a message
        // already in the window is a different thing and still lands: it
        // changes a message that is there rather than adding one that is not.
        //
        // An update to a message this room does not hold is dropped too, even
        // at the end: it is somewhere above the loaded history (never loaded,
        // or let go of, #173), and inserting it would float one old message
        // above everything else with a gap nobody can see.
        const holds = stream.messages.some((held) => held.id === message.id);
        const merged =
          holds || (frame.op === "message.create" && stream.atEnd)
            ? { ...stream, messages: mergeMessage(stream.messages, message) }
            : stream;
        // This announcement can beat the sender's own answer back
        // (`sendMessage` below); either way should clear the stand-in.
        if (frame.op !== "message.create") return merged;
        const at = merged.pending.findIndex((one) => matchesPending(one.message, message));
        const standIn = merged.pending[at];
        if (standIn === undefined) return merged;
        const pending = [...merged.pending];
        pending.splice(at, 1);
        return { ...merged, pending, sentAs: { ...merged.sentAs, [message.id]: standIn.message.id } };
      });
      // Rooms nobody has opened have no stream to fold this into, and they are
      // exactly the rooms whose label has to change weight. So the newest id is
      // tracked separately from the history.
      // Somebody you blocked saying something isn't something new for you,
      // and neither is a new message of the day or somebody joining voice:
      // they're in the room for whoever comes in, and call nobody over
      // (#464, #473).
      // A linked message edited, or its reactions or poll changed: its card
      // shows it as it is now (#993).
      if (frame.op === "message.update") {
        // One being asked about is answered by the frame, which is the whole
        // message as it is now: the answer on its way is dropped.
        const asking = next.linkedAsking[message.id] !== undefined;
        const linked = asking ? { ...next.linked, [message.id]: { kind: "message" as const, message } } : linkedNow(next.linked, message.id, () => message);
        const linkedAsking = asking ? withoutKey(next.linkedAsking, message.id) : next.linkedAsking;
        if (linked !== next.linked || linkedAsking !== next.linkedAsking) next = { ...next, linked, linkedAsking };
      }
      const held = next.newest[message.room_id];
      // On a board, your own post or reply isn't news to you either (SPEC
      // §4.21): the board's place stays where it was, so its row doesn't
      // light up for what you said (PROTOCOL §4).
      const yours = post !== null && message.author_id === next.me?.id;
      if (frame.op === "message.create" && !isQuietLine(message) && !yours && !next.blocked.includes(message.author_id) && (held === undefined || held < message.id)) {
        next = { ...next, newest: { ...next.newest, [message.room_id]: message.id } };
      }
      // A post's newest message, whoever wrote it: reading the post forwards
      // checks a page against it (`fetchWindow`).
      const inPost = post === null ? undefined : next.newest[post];
      if (frame.op === "message.create" && post !== null && (inPost === undefined || inPost < message.id)) {
        next = { ...next, newest: { ...next.newest, [post]: message.id } };
      }
      // Something you said, from this device or another one, is something
      // you've seen, and so is everything before it: saying it is catching
      // up. Without this, a phone lit a DM for what its owner had just sent
      // from their computer (Matt, 2026-10-03). Only this device's copy
      // moves; the device that sent it tells the server.
      // On a board, it moves your place in that post and never the board's
      // (PROTOCOL §4).
      const read = next.read[message.room_id];
      if (frame.op === "message.create" && message.author_id === next.me?.id && post !== null) {
        const place = laterPlace(next.postRead[post], message.id);
        if (place !== undefined && place !== next.postRead[post]) next = { ...next, postRead: { ...next.postRead, [post]: place } };
      } else if (frame.op === "message.create" && message.author_id === next.me?.id && (read === undefined || read < message.id)) {
        next = { ...next, read: { ...next.read, [message.room_id]: message.id } };
      }
      // Somebody else just started a post: you haven't read it, so its row
      // is bold, whatever comes between this and its post.update (which never
      // carries a place). A place already known stays.
      if (frame.op === "message.create" && post === message.id && message.author_id !== next.me?.id && next.postRead[post] === undefined) {
        next = { ...next, postRead: { ...next.postRead, [post]: null } };
      }
      // Saying the thing is how you stop typing it. Without this the line
      // hangs around for a few seconds after the message it was announcing has
      // already arrived, which reads as a second message that never comes.
      return frame.op === "message.create"
        ? stoppedTyping(next, key, message.author_id)
        : next;
    }
    case "message.delete": {
      const { id, room_id } = frame.d;
      // A delete is a tombstone, not a removal, so reply chains survive
      // (PROTOCOL §4). The frame carries no timestamp and nothing reads the
      // value — only whether there is one.
      const tombstone = (held: Message): Message => ({ ...held, body: "", deleted_at: held.deleted_at ?? Date.now(), ...(held.title === undefined ? {} : { title: "" }) });
      // The frame names the room, not the post, so a board's message is
      // found in whichever post holds it.
      const holder = holderOf(current, room_id, id);
      const next = holder === null ? current : withStream(current, holder, (stream) => ({
        ...stream,
        messages: stream.messages.map((held) => (held.id === id ? tombstone(held) : held)),
      }));
      // A linked message's card says it was deleted, and nothing it said
      // (#993). An answer on its way may hold its words: it's dropped, and
      // the card asks again (`lookUpLinked`).
      const linked = linkedNow(next.linked, id, tombstone);
      const linkedAsking = next.linkedAsking[id] === undefined ? next.linkedAsking : withoutKey(next.linkedAsking, id);
      return linked === next.linked && linkedAsking === next.linkedAsking ? next : { ...next, linked, linkedAsking };
    }
    case "knock": {
      // A knock is a moment, not a record (SPEC §4.9). It goes in so a card
      // can be drawn, the card takes itself off, and the list is empty again.
      //
      // Stale entries are dropped on the way in as well, because a card whose
      // timer was lost — a window backgrounded so long the timers were
      // throttled, a card unmounted by a re-render — must not come back later
      // as a knock from the past.
      //
      // The same person again replaces their card rather than adding one
      // (#512), and only the newest few are held.
      const fresh = current.knocks.filter((held) => Date.now() - held.at < KNOCK_TTL_MS && held.from !== frame.d.from_user_id);
      // Named by the frame's sequence number, which is unique within a
      // connection (a fresh `ready` clears knocks anyway), so every window
      // that folds this frame names it the same: the Buddy list client's
      // windows must reach the same state from the same frames
      // (docs/design/architecture.md). The counter covers an unsequenced frame.
      knockSeq += 1;
      const id = frame.s === undefined ? `knock-local-${knockSeq}` : `knock-${frame.s}`;
      return {
        ...current,
        knocks: [...fresh, { id, from: frame.d.from_user_id, at: Date.now() }].slice(-MAX_KNOCK_CARDS),
      };
    }
    case "typing": {
      // On a board, somebody is writing a reply in one post (#987).
      const { room_id, user_id, post_id } = frame.d;
      const key = post_id ?? room_id;
      return {
        ...current,
        typing: {
          ...current.typing,
          [key]: { ...current.typing[key], [user_id]: Date.now() },
        },
      };
    }
    case "block.update": {
      // A block or unblock made on another of your devices (PROTOCOL §5).
      const { user_id, blocked } = frame.d;
      const without = current.blocked.filter((id) => id !== user_id);
      return { ...current, blocked: blocked ? [...without, user_id] : without };
    }
    case "read.update": {
      // You read this far on another of your devices, or in another window
      // here (#647). Forward only, like every read position: one behind what
      // this copy holds changes nothing. "You left off here" stays where
      // this visit pinned it.
      const { room_id, last_read_id, post_id } = frame.d;
      // Your place in one post (PROTOCOL §4): the board's own place, which
      // its row in the list follows, is another thing and stays.
      if (post_id !== undefined) {
        const place = laterPlace(current.postRead[post_id], last_read_id);
        return place === undefined || place === current.postRead[post_id] ? current : { ...current, postRead: { ...current.postRead, [post_id]: place } };
      }
      const held = current.read[room_id];
      if (held !== undefined && held >= last_read_id) return current;
      return { ...current, read: { ...current.read, [room_id]: last_read_id } };
    }
    case "post.update": {
      // A post as it now is (PROTOCOL §8): its row goes where it goes now,
      // keeping the place this window holds, which the frame never carries.
      // A post being looked up keeps it too: the answer may be older.
      // One deleted whole stays gone: the server reads a post back before it
      // says so, so a change to it can come after its delete.
      const post = frame.d;
      if (current.postsGone[post.id] === true) return current;
      const list = current.posts[post.room_id];
      const keep = current.postHeld[post.id] !== undefined || current.postAsking[post.id] === true;
      return {
        ...current,
        posts: list === undefined ? current.posts : { ...current.posts, [post.room_id]: withPostFrame(list, post) },
        postHeld: keep ? { ...current.postHeld, [post.id]: { ...post, read_id: undefined } } : current.postHeld,
        newest: current.newest[post.id] === post.newest_id ? current.newest : { ...current.newest, [post.id]: post.newest_id },
      };
    }
    case "post.delete":
      // The host or a co-host deleted a post and every reply in it at once
      // (PROTOCOL §4). No `message.delete` comes for its messages.
      return postDeleted(current, frame.d.id, frame.d.room_id);
    case "emoji.update":
      // The whole set, every time (#359), from a server that has them.
      return { ...current, emoji: frame.d.emoji, ownEmoji: true };
    // `reports.changed` only says to ask again, which isn't the fold's to do:
    // the listener below asks.
    case "reaction.update": {
      // One emoji's reactions on a message, as they now are (#485). The frame
      // names the message, not its room, so it goes to whichever loaded room
      // holds it. It changes the message and nothing else: no newest, no
      // read marker, no notification. A reaction never calls anybody over.
      const { message_id, key, count, user_ids } = frame.d;
      return withReactions(current, message_id, (groups) => withGroup(groups, { key, count, user_ids }));
    }
    default:
      return current;
  }
}

// ---------------------------------------------------------------------------
// Talking to the Tauri core
// ---------------------------------------------------------------------------

/**
 * The per-server bookkeeping that is not part of any snapshot: which sign-in we
 * are following, the token we last handed down, and the small timers the read
 * marker and the typing throttle keep. All of it dies with the connection.
 */
interface Link {
  api: AuthedApi;
  /**
   * The token we last handed down. Cleared once the handshake works, so a
   * second request for a token means the last one was refused rather than
   * expired — the case where only forcing a refresh gets us back on.
   */
  givenToken: string | null;
  supplying: Promise<void> | null;
  /** Room id → when we last wrote its read marker. */
  readSentAt: Record<string, number>;
  /** Room id → a pending read-marker write. */
  readTimers: Record<string, number>;
  /** A post's id → when we last wrote your place in it, and a write waiting, with its board (PROTOCOL §4). */
  placeSentAt: Record<string, number>;
  /**
   * A post's id → the place last written to the server. Reading moves this
   * window's place first (`notePostRead`), so whether there's anything to
   * tell is asked of this, never of the window's copy.
   */
  placeSent: Record<string, MessageId>;
  placeTimers: Record<string, { timer: number; board: RoomId }>;
  /** Room id, or a post's id, → when we last said we were typing in it. */
  typingSentAt: Record<string, number>;
}

/** The connections this store is following, keyed by base URL. */
const links = new Map<string, Link>();

/**
 * Where each server's snapshot stands: the session it was built from and the
 * last sequence number applied (`catchup.ts`). Updated in the same handler
 * that applies the frame, so a snapshot and its position can never disagree.
 * The Buddy list client's owner window hands both to a window that opens late.
 */
const positions = new Map<string, Position>();

/** Each server's limit on other people's voice cues (#473): ids only mean something on their own server. */
const peerCueLimits = new Map<string, PeerCueLimit>();
function peerCueLimit(server: string): PeerCueLimit {
  let limit = peerCueLimits.get(server);
  if (limit === undefined) {
    limit = new PeerCueLimit();
    peerCueLimits.set(server, limit);
  }
  return limit;
}

/**
 * Each server's chime for somebody starting to watch your share (#735), and
 * the voice cues beside it. Only the window that connects (the list window)
 * plays them: a viewer window folds frames without any of these side
 * effects, so a share run from a conversation's own window rings once, here.
 */
const watchCueSets = new Map<string, WatchCues>();
function watchCues(server: string): WatchCues {
  let cues = watchCueSets.get(server);
  if (cues === undefined) {
    cues = new WatchCues(
      (cue) => void playSound(cue),
      // A voice join held back while you share plays only if you're still connected and in voice there.
      () => links.has(server) && stateOf(server).myVoice !== null,
    );
    watchCueSets.set(server, cues);
  }
  return cues;
}

/**
 * Each server's chords for a screen share starting or stopping in the voice
 * you're in (#746), played, like the cues above, only by the window that
 * connects.
 */
const shareCueSets = new Map<string, ShareCues>();
function shareCues(server: string): ShareCues {
  let cues = shareCueSets.get(server);
  if (cues === undefined) {
    cues = new ShareCues((cue) => void playSound(cue));
    shareCueSets.set(server, cues);
  }
  return cues;
}

// ---------------------------------------------------------------------------
// Following without connecting: the viewer windows
// (docs/design/architecture.md, "How windows share state").
//
// The owner window connects. A viewer window never calls `connect`: the
// core already delivers every frame to every window, so a viewer only needs
// a link (for the REST helpers below, with a borrowed sign-in), the owner's
// snapshot to start from, and the same pure `apply`.
// None of the owner's side effects run here: no chimes, no notifications, no
// voice frames handed to the core, no token supplied to the gateway.
// ---------------------------------------------------------------------------

/**
 * Start following a server in a viewer window. History loads, sends, read
 * markers and typing go through `api`, which borrows the owner's sign-in.
 */
export function follow(api: AuthedApi): void {
  links.set(api.baseUrl, {
    api,
    givenToken: null,
    supplying: null,
    readSentAt: {},
    readTimers: {},
    placeSentAt: {},
    placeSent: {},
    placeTimers: {},
    typingSentAt: {},
  });
}

/** Stop following a server in a viewer window and forget what it said. */
export function unfollow(server: string): void {
  const link = links.get(server);
  links.delete(server);
  positions.delete(server);
  if (link) clearTimers(link);
  forget(server);
}

/**
 * Take the owner's snapshot as this window's copy. This window's own loaded
 * history, linked messages and boards' posts are kept: the snapshot never
 * carries any.
 */
export function adopt(server: string, snapshot: { state: GatewayState; position: Position }): void {
  positions.set(server, snapshot.position);
  const own = stateOf(server);
  // A fresh session in the snapshot means frames this window's linked
  // messages and boards' posts relied on may be missed: they're forgotten,
  // as a `ready` does, and the new session is itself what makes the cards
  // and the board on screen ask again.
  const same = own.sessionId === snapshot.state.sessionId;
  const posts = same
    ? { posts: own.posts, postHeld: own.postHeld, postAsking: own.postAsking, postRead: own.postRead, postsGone: own.postsGone }
    : { posts: {}, postHeld: {}, postAsking: {}, postRead: {}, postsGone: {} };
  const mine = { ...posts, ...(same ? { streams: own.streams, linked: own.linked, linkedAsking: own.linkedAsking, linkedEpoch: own.linkedEpoch } : { streams: own.streams, linked: {}, linkedAsking: {} }) };
  publish(server, withStatus({ ...snapshot.state, ...mine, status: own.status }, snapshot.state.status));
}

/** Apply one frame in a viewer window: the fold, and nothing else. */
export function applyFollowed(server: string, frame: ServerFrame): void {
  if (!links.has(server)) return;
  positions.set(server, advance(positions.get(server) ?? START, frame));
  publish(server, apply(stateOf(server), frame));
}

/** A viewer's copy of the connection's status, as the core reports it. */
export function followStatus(server: string, status: GatewayStatus): void {
  if (!links.has(server)) return;
  publish(server, withStatus(stateOf(server), status));
}

/**
 * A server's state with its connection's new status. Going down or coming
 * back up, the linked messages being asked about stop counting (#993): a
 * request that hung on the old connection is never waited on, and the cards
 * ask afresh.
 */
function withStatus(current: GatewayState, status: GatewayStatus): GatewayState {
  if ((current.status.kind === "ready") === (status.kind === "ready")) return { ...current, status };
  return { ...current, status, linkedAsking: {} };
}

/** Where this window's copy of a server stands (`catchup.ts`). */
export function positionOf(server: string): Position {
  return positions.get(server) ?? START;
}

/**
 * The fields that change without a frame, which the owner keeps and shares
 * (docs/design/architecture.md, the table under "How windows share state").
 */
export type SharedLocal = Pick<GatewayState, "myVoice" | "voiceFailed" | "read" | "readLoaded" | "notifyRules" | "blocked" | "reports">;

/** Every field of `SharedLocal`, for going through them one at a time. */
export const SHARED_FIELDS = ["myVoice", "voiceFailed", "read", "readLoaded", "notifyRules", "blocked", "reports"] as const satisfies readonly (keyof SharedLocal)[];

export function sharedLocalOf(server: string): SharedLocal {
  const { myVoice, voiceFailed, read, readLoaded, notifyRules, blocked, reports } = stateOf(server);
  return { myVoice, voiceFailed, read, readLoaded, notifyRules, blocked, reports };
}

/**
 * A viewer takes the owner's copy of those fields: the ones the owner says
 * changed, each kept as it was otherwise, so what didn't change isn't drawn
 * again (#533).
 */
export function adoptShared(server: string, shared: Partial<SharedLocal>): void {
  if (!links.has(server)) return;
  publish(server, { ...stateOf(server), ...shared });
}

/** Be told whenever any server's state changes, outside React. */
export function onStateChange(notify: () => void): () => void {
  return subscribe(notify);
}

/**
 * One server's state as another window should adopt it, and the position it
 * is at. Loaded history is left out: every window loads what it shows.
 */
export function snapshotOf(server: string): { state: GatewayState; position: Position } {
  return {
    state: { ...stateOf(server), streams: {}, linked: {}, linkedAsking: {}, posts: {}, postHeld: {}, postAsking: {}, postRead: {}, postsGone: {} },
    position: positions.get(server) ?? START,
  };
}

/**
 * The link for this exact sign-in, or null if it has been replaced.
 *
 * Every async path checks this before publishing. Comparing the `AuthedApi`
 * itself rather than the URL is what makes signing out and back into the same
 * server discard the first session's late answers.
 */
function linkFor(api: AuthedApi): Link | null {
  const link = links.get(api.baseUrl);
  return link !== undefined && link.api === api ? link : null;
}

async function supplyToken(server: string): Promise<void> {
  const link = links.get(server);
  if (!link) return;
  if (link.supplying) return link.supplying;
  const { api } = link;
  link.supplying = (async () => {
    try {
      const fresh = await api.accessToken(link.givenToken !== null);
      link.givenToken = fresh.token;
      await invoke("gateway_token", {
        baseUrl: server,
        token: fresh.token,
        expiresAtMs: fresh.expiresAt,
      });
    } catch {
      // A refused refresh already ends the session through `AuthedApi`; a
      // network failure is temporary and the core will ask again.
    } finally {
      link.supplying = null;
    }
  })();
  return link.supplying;
}

/**
 * Connects and disconnects for one server, one at a time.
 *
 * This queue is load-bearing, not tidiness. Both calls are async and both touch
 * the same module state, so two of them overlapping could leave a live socket
 * in the core with nothing in the WebView listening to it — the app looks
 * connected, says `ready`, and never applies another frame. React's StrictMode
 * double-invoke in development runs connect → disconnect → connect on every
 * mount, which is exactly that overlap, and it is the cause of the "one client
 * instance held a live socket that delivered no frames" sighting recorded
 * under T-410 and reproduced under T-412.
 */
const queues = new Map<string, Promise<void>>();

function inTurn(server: string, work: () => Promise<void>): Promise<void> {
  const held = queues.get(server) ?? Promise.resolve();
  // Both arms, so one failure does not wedge every later call for this server.
  const next = held.then(work, work);
  queues.set(server, next);
  return next;
}

/**
 * Wait until whatever is queued for this server, connecting or disconnecting,
 * has run, a turn queued meanwhile included. Opening starts the server's
 * state afresh, so an answer fetched alongside it waits for that before it is
 * kept: a server on the same machine answers first, and its answer was wiped.
 */
async function settled(server: string): Promise<void> {
  let held = queues.get(server);
  while (held !== undefined) {
    await held.catch(() => undefined);
    const now = queues.get(server);
    if (now === held) return;
    held = now;
  }
}

/**
 * The two event listeners, attached once for every server rather than once per
 * connection. The core tags each event with the server it came from, so one
 * pair routes for all of them — and attaching a second pair would deliver every
 * frame twice.
 *
 * They are never taken down. There is one WebView and they cost nothing when
 * nobody is connected — every event for a server with no link is dropped by the
 * guard below. Detaching them was the other half of the bug above: a teardown
 * that landed after the next connect left the app deaf for the rest of its run.
 */
let listening: Promise<UnlistenFn[]> | null = null;

async function attachListeners(): Promise<void> {
  listening ??= Promise.all([
    listen<{ server: string; status: GatewayStatus }>("gateway:status", (event) => {
      const { server, status } = event.payload;
      const link = links.get(server);
      if (!link) return;
      // Nothing else knows the token was accepted, so this is where we learn
      // it, and where a later request means "refused", not "expired".
      if (status.kind === "ready") link.givenToken = null;
      if (status.kind === "needs_token") void supplyToken(server);
      publish(server, withStatus(stateOf(server), status));
    }),
    listen<{ server: string; frame: ServerFrame; replayed?: boolean }>("gateway:frame", (event) => {
      const { server, frame, replayed = false } = event.payload;
      if (!links.has(server)) return;
      const before = stateOf(server);
      const seated = before.myVoice !== null;
      const next = apply(before, frame);
      positions.set(server, advance(positions.get(server) ?? START, frame));
      publish(server, next);
      // After the fold, never before: whether a message is worth interrupting
      // somebody for depends on who they are and what rules they have, and
      // the snapshot is where both of those live.
      considerFrame(server, frame, next, replayed);
      ownBoardPost(server, frame, before);
      // The card is drawn by the fold above; the noise is a side effect and
      // belongs out here with the other one. `playKnock` applies the mute and
      // the quiet hours itself, so a knock at 3am is a card and nothing more.
      // The host's open reports (PROTOCOL §5): asked for once the server has
      // said who you are, since only the host or a co-host may ask, again
      // whenever they change, and when the host makes you a co-host (#424).
      // Asking any earlier finds nobody yet and gives up.
      const madeCohost = frame.op === "user.update" && frame.d.id === next.me?.id && hostsHere(next.me) && !hostsHere(before.me);
      if (frame.op === "ready" || frame.op === "reports.changed" || madeCohost) void loadReports(links.get(server)?.api ?? null).catch(() => undefined);
      if (!replayed && frame.op === "knock") void playKnock();
      // Voice cues, somebody starting to watch your share (#735), and a
      // share starting or stopping in your voice (#746). A replay plays
      // none of them; the watching cue notes what it changed.
      const now = Date.now();
      const cue = replayed ? null : voiceCueToPlay(frame, before, next, peerCueLimit(server), now);
      watchCues(server).hear(frame, before, next, cue, !replayed, now);
      shareCues(server).hear(frame, before, next, !replayed, now);
      // The forwarding server's offer is the core's business, not this
      // page's (ARCHITECTURE §2, #197): it is handed straight over, and the
      // core answers it. Not one from a resume's replay: the core starts a
      // call afresh whenever the gateway resumes (#656), so a replayed offer
      // is for the connection being replaced, and answering it would cross
      // with the new one's.
      if (frame.op === "voice.offer" && !replayed) void voiceFrame(server, frame);
      if (seated && next.myVoice === null) {
        // The fold above ended our seat: the host took us out (#423), the
        // room's list no longer has us, or a fresh `ready` means the server
        // ended the old session, its seat with it (the resume window lapsed
        // or the server restarted, #589). The core still holds the devices,
        // so tell it to let go — a microphone left open after the server has
        // said you are gone is exactly the thing SPEC §4.14 is careful about.
        // Once: the next frame finds no seat to end.
        void letGoOfVoice(server);
      }
      if (frame.op === "voice.state") {
        applySavedVoiceVolumes(server);
        if (next.myVoice !== null && onTheOldWay(frame.d.room_id, frame.d.peers, next)) {
          // A server from before the mesh was taken out (#306) sends a room
          // the old way when it doesn't forward, or when an older app is in
          // it. This app has no old way, so there's nothing to hear: leave,
          // and say why rather than sit in a silent call.
          const roomId = next.myVoice.roomId;
          void leaveVoice(server, false).then(() => {
            publish(server, { ...stateOf(server), voiceFailed: { roomId, problem: OLD_WAY, devices: { input: null, output: null } } });
          });
        }
      }
    }),
    // The core's own voice events (T-1402, T-1404), or the page's on the
    // phone (#429): nothing on the wire, everything about this machine's seat. Folded into `myVoice` and
    // ignored when we are not in voice, which is where a late event from a
    // call that just ended lands.
    listenVoice<{ server: string; peer: string; state: string }>("voice:peer", (event) => {
      const { server, peer, state } = event.payload;
      const current = stateOf(server);
      if (current.myVoice === null) return;
      publish(server, {
        ...current,
        myVoice: { ...current.myVoice, peers: { ...current.myVoice.peers, [peer]: state } },
      });
    }),
    listenVoice<{ server: string; state: string }>("voice:audio", (event) => {
      const { server, state } = event.payload;
      const current = stateOf(server);
      if (current.myVoice === null) return;
      publish(server, { ...current, myVoice: { ...current.myVoice, audio: state } });
    }),
    listenVoice<{ server: string; refused: RefusedMicrophone | null }>("voice:microphone", (event) => {
      const { server, refused } = event.payload;
      const current = stateOf(server);
      if (current.myVoice === null) return;
      publish(server, { ...current, myVoice: { ...current.myVoice, refused } });
    }),
    listenVoice<{ server: string; peer: string | null; speaking: boolean }>(
      "voice:speaking",
      (event) => {
        const { server, peer, speaking } = event.payload;
        const current = stateOf(server);
        if (current.myVoice === null) return;
        const mine = current.myVoice;
        publish(server, {
          ...current,
          myVoice:
            peer === null
              ? { ...mine, talking: speaking }
              : { ...mine, speaking: { ...mine.speaking, [peer]: speaking } },
        });
      },
    ),
  ]);
  await listening;
}

/** Stop a link's pending writes. Its timers outlive it otherwise, and would
 *  fire against a sign-in that is gone. */
function clearTimers(link: Link): void {
  if (typeof window === "undefined") return;
  for (const timer of Object.values(link.readTimers)) window.clearTimeout(timer);
  for (const { timer } of Object.values(link.placeTimers)) window.clearTimeout(timer);
}

/**
 * Open a connection to one server and start following it. Replaces any previous
 * connection to the *same* server and leaves every other one alone.
 */
export function connect(api: AuthedApi): Promise<void> {
  return inTurn(api.baseUrl, () => open(api));
}

async function open(api: AuthedApi): Promise<void> {
  const server = api.baseUrl;
  await close(server);
  const link: Link = {
    api,
    givenToken: null,
    supplying: null,
    readSentAt: {},
    readTimers: {},
    placeSentAt: {},
    placeSent: {},
    placeTimers: {},
    typingSentAt: {},
  };
  links.set(server, link);
  publish(server, EMPTY);
  if (!isTauri()) return;
  // Voice that ended here while iOS had let go of the phone's window (#851):
  // said by each connection this page opens to the server, since opening
  // starts its state afresh, until a join there or the line is waved off.
  const away = await endedAwayOn(server);
  if (away !== null) publish(server, { ...stateOf(server), voiceOut: { roomId: away, why: "away" } });

  await attachListeners();
  // No guard on the way out. Nothing can have disconnected this server while we
  // were on the network — the queue holds it until this returns — and a sign-out
  // that arrived meanwhile runs next and closes what we just opened.
  const token = await api.accessToken();
  link.givenToken = token.token;
  // The connection is the shell's, and Android 17 would hold it back from a
  // server on the phone's own network without saying so: the same answer
  // the page's requests wait for comes first (#842, localNetwork.ts).
  const reaching = reachLocal(server);
  if (typeof reaching !== "string") await reaching;
  await invoke("gateway_connect", {
    baseUrl: server,
    token: token.token,
    expiresAtMs: token.expiresAt,
  });
}

/**
 * Where voice ended because iOS let go of the phone's window (#851), as the
 * shell kept it (src-tauri/src/voice_away.rs): asked once, as the page
 * starts, and handed to each server's state as its connection opens, until
 * a join there, or the line waved off, lets it go.
 */
let endedAway: Promise<Map<string, RoomId>> | null = null;

/**
 * The phone app, starting: ask the shell where voice ended while the window
 * was gone (`phone_voice_ended`, which hands it over once). Anything it
 * can't read is nothing ended.
 */
export function voiceEndedAwayFrom(ask: () => Promise<unknown>): void {
  endedAway = ask().then(endedAwayFrom, () => new Map());
}

/** The shell's answer, read strictly: a list of a server and a room each. */
export function endedAwayFrom(value: unknown): Map<string, RoomId> {
  const ended = new Map<string, RoomId>();
  if (!Array.isArray(value)) return ended;
  const entries: unknown[] = value;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null || !("server" in entry) || !("room_id" in entry)) continue;
    const { server, room_id: roomId } = entry;
    if (typeof server === "string" && server !== "" && typeof roomId === "string" && roomId !== "") ended.set(server, roomId);
  }
  return ended;
}

async function endedAwayOn(server: string): Promise<RoomId | null> {
  return endedAway === null ? null : ((await endedAway).get(server) ?? null);
}

/** It was said, and answered: joined there, or waved off. */
function letEndedAwayGo(server: string): void {
  void endedAway?.then((ended) => ended.delete(server));
}

/** Wave off a line saying why voice ended here (`voiceOut`): the list's ×. */
export function forgetVoiceOut(server: string): void {
  letEndedAwayGo(server);
  if (stateOf(server).voiceOut === null) return;
  publish(server, { ...stateOf(server), voiceOut: null });
}

/**
 * Ask every connection waiting between tries to try again now: the phone app
 * back on the screen (`gateway_retry`, which only the phone has). A live one
 * ignores it.
 */
export async function retryAllNow(): Promise<void> {
  if (!isTauri()) return;
  await Promise.all([...links.keys()].map((server) => invoke("gateway_retry", { baseUrl: server }).catch(() => undefined)));
}

/** Close one server's connection and forget everything it told us. */
export function disconnect(server: string): Promise<void> {
  return inTurn(server, () => close(server));
}

async function close(server: string): Promise<void> {
  const link = links.get(server);
  const seated = stateOf(server).myVoice !== null;
  links.delete(server);
  positions.delete(server);
  if (link) clearTimers(link);
  forget(server);
  // Signed out of, or removed, while in voice there (#589): forgetting the
  // seat isn't letting go of the devices, so the core is told. Before the
  // connection closes, which carries its leave, so the room stops showing
  // us now rather than when the server gives up on the session.
  if (seated) await voiceLeave(server).catch(() => undefined);
  if (isTauri()) await invoke("gateway_disconnect", { baseUrl: server });
}

/**
 * Send one frame upstream. `false` means there was no live connection, which
 * callers treat as "say it again after the next `ready`" rather than an error.
 */
export async function send(server: string, frame: ClientFrame): Promise<boolean> {
  if (!isTauri()) return false;
  const sent: boolean = await invoke("gateway_send", { baseUrl: server, frame });
  return sent;
}

// ---------------------------------------------------------------------------
// Room history
// ---------------------------------------------------------------------------

/**
 * Where a history is: a room, or one post on a board (SPEC §4.21). A post's
 * history is a room's in every way but where its pages come from: it's kept
 * under the post's id (`keyOfWhere`), and asked for with `post` (PROTOCOL §4).
 */
export type Where = RoomId | { board: RoomId; post: MessageId };

/** The key a history is kept under in `streams`. */
export function keyOfWhere(where: Where): string {
  return typeof where === "string" ? where : where.post;
}

/** The start of the address a history's pages are asked for at, ending in `?`, ready for its range. */
function messagesPath(where: Where): string {
  if (typeof where === "string") return `/rooms/${encodeURIComponent(where)}/messages?`;
  return `/rooms/${encodeURIComponent(where.board)}/messages?post=${encodeURIComponent(where.post)}&`;
}

/** Put one room's stream into the snapshot, creating it if it is new. */
function putStream(server: string, roomId: RoomId, stream: RoomStream): void {
  const current = stateOf(server);
  // A post deleted whole while a page of it was on the wire: the page's
  // words stay gone, as `postDeleted` left the ones held.
  const shown = current.postsGone[roomId] === true ? { ...stream, messages: stream.messages.map(goneWithPost), pending: [] } : stream;
  publish(server, { ...current, streams: { ...current.streams, [roomId]: inStep(current.streams[roomId], shown) } });
}

/** Numbers each opening of a room (`RoomStream.opened`). */
let openings = 0;

/**
 * The room's history as the opening that asked for a page left it, or null if
 * the room has been opened again or dropped since. Either way the page is an
 * answer to a question nobody is asking any more.
 */
function stillOpen(server: string, roomId: RoomId, opened: number): RoomStream | null {
  const stream = stateOf(server).streams[roomId];
  return stream !== undefined && stream.opened === opened ? stream : null;
}

/**
 * Fetch the page before `from` and fold it in.
 *
 * A short answer is the start of the room: the range scan ran out before the
 * limit did. `retrying` is an opening that will ask again if this fails, so a
 * failure leaves the room `loading` rather than looking finished in between.
 */
async function fetchPage(
  api: AuthedApi,
  where: Where,
  before: MessageId | null,
  opened: number,
  retrying = false,
): Promise<void> {
  const server = api.baseUrl;
  const roomId = keyOfWhere(where);
  const range = before === null ? "" : `&before=${encodeURIComponent(before)}`;
  let page: Message[];
  try {
    page = await api.get<Message[]>(`${messagesPath(where)}limit=${PAGE_SIZE}${range}`);
  } catch {
    // A page that didn't arrive doesn't need a state of its own. An older
    // page is asked for again by the next scroll. A first page has nothing to
    // scroll, so its opening asks again (`openRoom`, #468).
    const stream = stillOpen(server, roomId, opened);
    if (linkFor(api) !== null && stream && !retrying) putStream(server, roomId, { ...stream, loading: false });
    return;
  }
  // A room opened again while this page was on the wire (Back to the newest,
  // a search hit, a reconnect) has a page of its own on the way.
  const stream = stillOpen(server, roomId, opened);
  if (linkFor(api) === null || !stream) return;
  // History let go of while this page was on the wire (#173) means it no
  // longer joins onto what is held. Folding it in would leave a gap, so it is
  // dropped and the next scroll asks again.
  if (before !== null && stream.messages[0]?.id !== before) {
    putStream(server, roomId, { ...stream, loading: false });
    return;
  }
  putStream(server, roomId, {
    ...stream,
    messages: mergePage(stream.messages, page),
    // A short page means the range scan ran out of room: this is the beginning.
    atStart: page.length < PAGE_SIZE,
    loading: false,
    loaded: true,
    missed: reached(stream.missed, page),
  });
}

/**
 * What a history says a jump missed, once a page has come (#1006): nothing,
 * when the page brings that message in after all. Let go of then, not
 * worked out from what's held, so letting go of history later (#173) can't
 * bring the words back.
 */
function reached(missed: MessageId | null, page: readonly Message[]): MessageId | null {
  return missed !== null && page.some((held) => held.id === missed) ? null : missed;
}

/** How the halves of an `around` window are split, mirroring the server. */
const WINDOW_OLDER = Math.ceil(PAGE_SIZE / 2);
const WINDOW_NEWER = Math.floor(PAGE_SIZE / 2);

/**
 * Fetch the window centred on `around` (PROTOCOL §4) and fold it in.
 *
 * `replace` is the difference between landing on a search hit and reading
 * forwards out of one. Landing throws the loaded history away, because a
 * February window merged into an August one leaves a hole in the middle with
 * nothing to show that it is there. Reading forwards keeps it, because the two
 * overlap by construction: the window is centred on a message already held, so
 * its older half is history we have and its newer half is the next stretch,
 * with no room for a gap between them.
 *
 * Reading forwards this way costs half a page of messages already held. That is
 * the price of never producing a gap, and it is worth paying: `after` on this
 * endpoint answers newest-first, so it hands back the *newest* hundred messages
 * after a point rather than the next hundred — which is exactly the gap.
 *
 * `"stale"` means the room was opened again, or dropped, while the window was
 * on the wire. Whoever did that is in charge of the room now, so the answer is
 * dropped and the caller does nothing more.
 */
async function fetchWindow(
  api: AuthedApi,
  where: Where,
  around: MessageId,
  replace: boolean,
  opened: number,
): Promise<"failed" | "stale" | "window" | "end"> {
  const server = api.baseUrl;
  const roomId = keyOfWhere(where);
  let page: Message[];
  try {
    page = await api.get<Message[]>(`${messagesPath(where)}around=${encodeURIComponent(around)}&limit=${PAGE_SIZE}`);
  } catch {
    if (linkFor(api) === null) return "failed";
    const stream = stillOpen(server, roomId, opened);
    if (!stream) return "stale";
    putStream(server, roomId, { ...stream, loading: false });
    return "failed";
  }
  const current = stateOf(server);
  if (linkFor(api) === null) return "failed";
  const stream = stillOpen(server, roomId, opened);
  if (!stream) return "stale";
  // Reading forwards overlaps what is held by construction — unless the
  // message it was centred on was let go of in the meantime (#173).
  if (!replace && !stream.messages.some((held) => held.id === around)) {
    putStream(server, roomId, { ...stream, loading: false });
    return "failed";
  }

  // Each half is capped on its own and neither borrows from the other, so a
  // short half is a real edge rather than an artefact of the limit.
  const older = page.filter((held) => held.id <= around).length;
  const newer = page.filter((held) => held.id > around).length;
  const messages = replace ? [...page].sort(byId) : mergePage(stream.messages, page);
  const pageEnds = newer < WINDOW_NEWER;
  // A message posted while this page was on the wire was dropped (the room
  // was not at its end yet) and is not in the page either. The newest id is
  // tracked from every frame, so it says whether that happened; if it did,
  // the room is not whole yet and `loadNewer` reads once more.
  const known = current.newest[roomId];
  const last = messages[messages.length - 1]?.id;
  const missedOne = known !== undefined && last !== undefined && known > last;
  putStream(server, roomId, {
    messages,
    atStart: replace ? older < WINDOW_OLDER : stream.atStart || older < WINDOW_OLDER,
    atEnd: pageEnds && !missedOne,
    loading: false,
    loaded: true,
    pending: stream.pending,
    opened,
    missed: reached(stream.missed, page),
  });
  return pageEnds ? "end" : "window";
}

/**
 * How long an opening waits before asking again for a first page that didn't
 * come, once per wait. After the last it gives up until the room is opened
 * again, or a fresh `ready` opens it.
 */
const FIRST_PAGE_RETRY_MS = [2_000, 5_000, 15_000, 30_000];

/**
 * Open a room: take a place in the store first, then fetch the newest page.
 *
 * That order is the point. From the moment the room is in `streams`, live
 * frames for it are kept, so a message posted while the first page is still on
 * the wire is not lost — the two get folded together whichever way they land.
 *
 * Opening a room that is already loaded does nothing, which is what keeps its
 * newest page when you switch away and come back (the rest is let go of on
 * the way out, `releaseOtherRooms`).
 *
 * A first page that fails is asked for again, a few times, before giving up
 * (#468). The commonest first page is the one a fresh `ready` sets off, and
 * after a long sleep that arrives while the network is still coming back.
 * A room that gave up holds nothing and is not `loaded`, so opening it again
 * starts over rather than doing nothing.
 *
 * `missed` is the message a jump couldn't reach, when this opening is the
 * newest page it fell back to (`RoomStream.missed`, #1006). Starting again
 * after giving up, the room keeps what it said of that, as it's still the
 * same landing.
 */
export async function openRoom(api: AuthedApi, where: Where, missed: MessageId | null = null): Promise<void> {
  if (linkFor(api) === null) return;
  const roomId = keyOfWhere(where);
  const held = stateOf(api.baseUrl).streams[roomId];
  if (held && (held.loaded || held.loading)) return;
  const server = api.baseUrl;
  const opened = ++openings;
  // A send made into the empty room is still on its way; it stays in sight.
  putStream(server, roomId, { messages: [], atStart: false, atEnd: true, loading: true, loaded: false, pending: held?.pending ?? [], opened, missed: missed ?? held?.missed ?? null });
  // `loading` stays set between tries, so nothing else asks for a page meanwhile.
  for (const wait of [...FIRST_PAGE_RETRY_MS, null]) {
    await fetchPage(api, where, null, opened, wait !== null);
    const stream = stillOpen(server, roomId, opened);
    if (wait === null || linkFor(api) === null || !stream || stream.loaded) return;
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (linkFor(api) === null || !stillOpen(server, roomId, opened)) return;
  }
}

/**
 * Open a room *at* one message rather than at its newest (SPEC §4.12).
 *
 * This is how a search hit is landed on, and paging backwards cannot do it: a
 * hit six months back in a busy room is thousands of messages behind the newest
 * one, which is dozens of round trips for history nobody asked to read.
 *
 * While the window is behind the newest message the room is *detached*:
 * `atEnd` is false, live frames for it are dropped rather than folded into a
 * history they do not join onto, and `loadNewer` reads forwards until the room
 * is whole again. `openRoom` after that does nothing, because the room is
 * already loaded — going back to the newest means dropping the room first,
 * which is what `leaveWindow` is for.
 *
 * A jump somebody asked for passes `asked`, which says whether they still
 * want it (the tab hasn't moved since). When the history around the message
 * can't be had and they do, the newest page it falls back to is marked with
 * the message (`RoomStream.missed`), so the conversation says so where it
 * lands (#1006). The mark is there from the moment the fallback opens,
 * before its page, whose own tries take most of a minute while the server
 * is out of reach. An opening that went stale (the room opened again, or a
 * fresh `ready`, meanwhile) or a sign-in that's gone marks nothing: what's
 * there now isn't this jump's.
 */
export async function openAround(
  api: AuthedApi,
  where: Where,
  around: MessageId,
  asked?: () => boolean,
): Promise<void> {
  if (linkFor(api) === null) return;
  const roomId = keyOfWhere(where);
  const opened = ++openings;
  putStream(api.baseUrl, roomId, {
    messages: [],
    atStart: false,
    atEnd: false,
    loading: true,
    loaded: false,
    pending: [],
    opened,
    missed: null,
  });
  const landed = await fetchWindow(api, where, around, true, opened);
  // The message is gone, or the server is. Either way the room is better off
  // showing its newest page than an empty window nobody can get out of. A
  // "stale" landing is left alone: the room was opened again meanwhile, and
  // that opening is the one on screen.
  if (landed !== "failed") return;
  await leaveWindow(api, where, asked?.() === true ? around : null);
}

/**
 * Whether a history says a jump couldn't reach its message there (#1006):
 * a room's or a post's (`RoomStream.missed`), or a board's list
 * (`PostList.missed`). `key` is the history's, as `streams` and `posts`
 * keep it: the room's, the post's, or the board's for its list.
 */
export function missedIn(state: GatewayState, key: string): boolean {
  return (state.streams[key]?.missed ?? state.posts[key]?.missed ?? null) !== null;
}

/**
 * Let go of what a history says about a jump that missed (#1006): the
 * person left it, asked for another message, or said something there.
 * `key` is as `missedIn`'s. Nothing changes when there's nothing to say.
 */
export function letGoOfMissed(server: string, key: string): void {
  const current = stateOf(server);
  const stream = current.streams[key];
  const list = current.posts[key];
  const streamSays = stream !== undefined && stream.missed !== null;
  const listSays = list !== undefined && list.missed !== null;
  if (!streamSays && !listSays) return;
  publish(server, {
    ...current,
    ...(streamSays ? { streams: { ...current.streams, [key]: { ...stream, missed: null } } } : {}),
    ...(listSays ? { posts: { ...current.posts, [key]: { ...list, missed: null } } } : {}),
  });
}

/** The last card's ask's number: each one's own, so only an answer whose number still counts is kept. */
let asks = 0;

/**
 * Ask the server about a message somebody linked to, for its card (#993,
 * PROTOCOL §4), unless it's held in `linked` or a card's ask is out already.
 * The answer is kept in `linked`, and the message frames keep it fresh there.
 *
 * Each ask is numbered (`linkedAsking`), and anything that could make its
 * answer out of date takes the number away: an edit or a delete of that
 * message, leaving or joining a DM, the connection going down or coming back,
 * a fresh `ready`. An answer whose number doesn't count any more is dropped,
 * so what's kept was never read before the last thing that could change it.
 * An edit's frame is the message as it is now, and is kept in its place.
 * When nothing is (a delete, leaving a DM, the connection) and no newer ask
 * is out, `linkedEpoch` goes up so the cards ask once more. Only a frame or
 * the connection takes a number away, so that can't go round by itself.
 *
 * The server's 404 is kept as `unseen`: it says the same for a message that
 * never was and one we may not read. Any other failure keeps nothing, and
 * starts no timer: a card the server didn't answer for asks again when it's
 * drawn again, when the connection comes back, or when `linkedEpoch` goes
 * up. A click asks for itself (`openLinked`).
 *
 * A reply on a board brings its post's opening along (#991): its card names
 * the post, whose title only the opening has. It's asked for once the reply
 * is held, the same way, and the same frames keep it fresh. One step only:
 * the opening's own `post_id` isn't followed, and one naming the message
 * itself is no post to ask for, so a server answering wrongly (a reply
 * naming itself as its post, or two naming each other) can't make this
 * call itself without end.
 */
export function lookUpLinked(api: AuthedApi, id: MessageId): Promise<void> {
  return lookUp(api, id, true);
}

/** `lookUpLinked`, and for a reply, its post's opening too when `withOpening`. */
async function lookUp(api: AuthedApi, id: MessageId, withOpening: boolean): Promise<void> {
  const opening = (linked: Linked | undefined) => (withOpening ? lookUpOpening(api, id, linked) : Promise.resolve());
  const before = stateOf(api.baseUrl);
  if (linkFor(api) === null) return;
  if (before.linked[id] !== undefined) return opening(before.linked[id]);
  if (before.linkedAsking[id] !== undefined) return;
  asks += 1;
  const ask = asks;
  publish(api.baseUrl, { ...before, linkedAsking: { ...before.linkedAsking, [id]: ask } });
  const found = await api.message(id, before.boardsOn).then(
    (message): Linked => ({ kind: "message", message }),
    (error: unknown): Linked | null => (error instanceof ApiError && error.status === 404 ? { kind: "unseen" } : null),
  );
  // Signed out, or back in as somebody else, meanwhile: theirs to ask.
  if (linkFor(api) === null) return;
  const current = stateOf(api.baseUrl);
  // Something since may have changed it: dropped. If that left the card
  // with nothing, and no newer ask is out, the cards ask once more.
  if (current.linkedAsking[id] !== ask) {
    if (current.linked[id] === undefined && current.linkedAsking[id] === undefined) publish(api.baseUrl, { ...current, linkedEpoch: current.linkedEpoch + 1 });
    // An edit's frame answered it meanwhile: that's the message now.
    return opening(current.linked[id]);
  }
  const linkedAsking = withoutKey(current.linkedAsking, id);
  publish(api.baseUrl, found === null ? { ...current, linkedAsking } : { ...current, linkedAsking, linked: { ...current.linked, [id]: found } });
  return opening(found ?? undefined);
}

/** A linked reply's post's opening, for the reply's card (#991), asked about as any linked message is, without following it further. Nothing for anything else. */
function lookUpOpening(api: AuthedApi, id: MessageId, linked: Linked | undefined): Promise<void> {
  const post = linked?.kind === "message" ? linked.message.post_id : undefined;
  return post === undefined || post === id ? Promise.resolve() : lookUp(api, post, false);
}

/**
 * A linked message, for a click on its link (#993): the one held in `linked`,
 * without asking, or else one plain ask now, whose answer is used whatever
 * happened meanwhile. It has nothing to do with the cards' asks, and keeps
 * nothing: only a card's numbered ask can be sure an answer is still true.
 * If its ask fails and a card's ask, or a frame answering one, has found the
 * message meanwhile, that's used.
 *
 * `null` is no answer, and what a signed-out sign-in gets without asking.
 * `"old"` is a server from before message links, which has other methods on
 * `/messages/:id` but no GET, so it answers `405` (PROTOCOL §9). Only a
 * click made before the server said what it answers (`message_links`) can
 * ask one, and each such click asks once.
 */
export async function openLinked(api: AuthedApi, id: MessageId): Promise<Linked | "old" | null> {
  if (linkFor(api) === null) return null;
  const held = stateOf(api.baseUrl).linked[id];
  if (held !== undefined) return held;
  try {
    return { kind: "message", message: await api.message(id, stateOf(api.baseUrl).boardsOn) };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { kind: "unseen" };
    if (error instanceof TransportError && error.status === 405) return "old";
    return stateOf(api.baseUrl).linked[id] ?? null;
  }
}

/**
 * Give up a historical window and open the room at its newest message again.
 *
 * Dropping the stream first is the whole of it: `openRoom` returns early for a
 * room that is already loaded, which is what keeps a room's newest page when
 * you switch rooms, and is exactly wrong here.
 *
 * `missed` is the message a jump couldn't reach, when that's why (`openAround`).
 */
export async function leaveWindow(api: AuthedApi, where: Where, missed: MessageId | null = null): Promise<void> {
  if (linkFor(api) === null) return;
  const current = stateOf(api.baseUrl);
  const streams = { ...current.streams };
  delete streams[keyOfWhere(where)];
  publish(api.baseUrl, { ...current, streams });
  await openRoom(api, where, missed);
}

/**
 * Letting go of history nobody is looking at (#173).
 *
 * Paging brings history in a hundred messages at a time, and the virtualizer
 * only draws what is on screen, but nothing used to leave: scroll back through
 * ten thousand messages and all ten thousand stayed in memory, in every room
 * you visited. So a room holds what is on screen plus `KEPT_BEYOND_VIEW`
 * either side, and only once it holds more than `TRIM_OVER` — a margin wide
 * enough that ordinary scrolling never notices, and a gap between the two so
 * it is not trimming on every page.
 *
 * Letting go of the newer end makes the room a historical window: `atEnd`
 * goes false, live messages wait on the server, and reading forwards brings
 * them back exactly as it does after a search hit (SPEC §4.12). Letting go of
 * the older end just means the next scroll up fetches it again.
 */
const KEPT_BEYOND_VIEW = 3 * PAGE_SIZE;
const TRIM_OVER = 8 * PAGE_SIZE;

/**
 * Trim the room on screen to what is shown plus a margin either side.
 *
 * `first` and `last` are the oldest and newest messages on screen. Does
 * nothing while a page is in flight, because the page would then land on
 * history that is no longer there to join onto.
 */
export function trimHistory(
  server: string,
  roomId: RoomId,
  first: MessageId,
  last: MessageId,
): void {
  const stream = stateOf(server).streams[roomId];
  if (!stream || stream.loading || stream.messages.length <= TRIM_OVER) return;
  const from = stream.messages.findIndex((held) => held.id === first);
  const to = stream.messages.findIndex((held) => held.id === last);
  if (from < 0 || to < from) return;
  const start = Math.max(0, from - KEPT_BEYOND_VIEW);
  const end = Math.min(stream.messages.length, to + 1 + KEPT_BEYOND_VIEW);
  if (start === 0 && end === stream.messages.length) return;
  const messages = stream.messages.slice(start, end);
  putStream(server, roomId, {
    ...stream,
    messages,
    atStart: start === 0 && stream.atStart,
    atEnd: end === stream.messages.length && stream.atEnd,
  });
}

/**
 * Let go of the history of every room except the one being opened.
 *
 * A room you walk back into lands on its newest message or on where you left
 * off, never on where you had scrolled to, so its scrollback is not what you
 * come back to. What is kept is its newest page, so it opens with something on
 * screen. A room showing a historical window is dropped whole: walking back in
 * leaves that window anyway.
 */
export function releaseOtherRooms(server: string, openRoomId: RoomId): void {
  const current = stateOf(server);
  let changed = false;
  const streams: Record<string, RoomStream> = {};
  for (const [roomId, stream] of Object.entries(current.streams)) {
    if (roomId === openRoomId || stream.loading || stream.pending.length > 0) {
      streams[roomId] = stream;
    } else if (!stream.atEnd) {
      changed = true;
    } else if (stream.messages.length > PAGE_SIZE) {
      changed = true;
      const messages = stream.messages.slice(-PAGE_SIZE);
      streams[roomId] = inStep(stream, { ...stream, messages, atStart: false });
    } else {
      streams[roomId] = stream;
    }
  }
  if (changed) publish(server, { ...current, streams });
}

/**
 * Fold a DM the server just handed back into the snapshot (SPEC §4.13).
 *
 * `POST /dms` answers with the room *and* the server publishes `room.create`
 * to its members, so this arrives twice by two routes. Merging by id makes
 * that harmless, and doing both means the DM is on screen the instant the
 * button was pressed rather than one round trip later — the same belt and
 * braces `sendMessage` uses, for the same reason.
 */
export function noteDm(server: string, dm: Room): void {
  const current = stateOf(server);
  publish(server, {
    ...current,
    dms: upsert(current.dms, dm, (held) => held.id === dm.id),
  });
}

/** Fetch the page before the oldest message held. Safe to call repeatedly. */
export async function loadOlder(api: AuthedApi, where: Where): Promise<void> {
  const roomId = keyOfWhere(where);
  const stream = stateOf(api.baseUrl).streams[roomId];
  if (linkFor(api) === null || !stream || stream.loading || stream.atStart) return;
  const oldest = stream.messages[0];
  putStream(api.baseUrl, roomId, { ...stream, loading: true });
  await fetchPage(api, where, oldest?.id ?? null, stream.opened);
}

/**
 * Read forwards out of a historical window. Safe to call repeatedly.
 *
 * A room is behind its newest message when it was opened on a search hit, or
 * when the newer end of its history was let go of while reading far back
 * (#173). In the ordinary case this does nothing: `atEnd` is true from the
 * moment a room is opened the usual way.
 */
export async function loadNewer(api: AuthedApi, where: Where): Promise<void> {
  const roomId = keyOfWhere(where);
  // Twice at most: the second read is only for a message that was posted
  // while the first was on the wire (see `fetchWindow`).
  for (let read = 0; read < 2; read += 1) {
    const stream = stateOf(api.baseUrl).streams[roomId];
    if (linkFor(api) === null || !stream || stream.loading || stream.atEnd) return;
    const newest = stream.messages[stream.messages.length - 1];
    if (newest === undefined) return;
    putStream(api.baseUrl, roomId, { ...stream, loading: true });
    if ((await fetchWindow(api, where, newest.id, false, stream.opened)) !== "end") return;
  }
}

/**
 * Post a message.
 *
 * The gateway sends the same message back as a frame, and merging is by id, so
 * folding the POST's own answer in here can't double it up. Doing both means
 * the message appears even when the socket is down and REST is fine.
 *
 * Failures are thrown, not swallowed: the composer is the only thing that knows
 * what the person was typing, so it is the only thing that can tell them.
 *
 * The message appears the instant this is called, not once the server answers
 * (issue #128) — see the stand-in built below and `PendingSend` on
 * `RoomStream`. Sending never waits on the round trip, and several of these
 * can be in flight at once; the composer no longer has to refuse a second
 * Enter while one is still open.
 *
 * `nonce` is the send's one-time key (PROTOCOL §4, #524). A retry passes the
 * key its first try had, so a post the server saved, whose answer was lost on
 * the way back, is answered with that message instead of posted twice. Left
 * out, the send gets a fresh one and is a new message.
 *
 * On a board, `where` is the post, and this is a reply in it (PROTOCOL §4,
 * "Posts and replies"). Starting a post is `startPost`.
 */
export async function sendMessage(
  api: AuthedApi,
  where: Where,
  body: string,
  replyTo: MessageId | null = null,
  attachments: Attachment[] = [],
  nonce: string = crypto.randomUUID(),
): Promise<void> {
  const server = api.baseUrl;
  const roomId = keyOfWhere(where);
  const board = typeof where === "string" ? null : where;
  const request: CreateMessageRequest = {
    body,
    reply_to: replyTo,
    // The files went up first and are already stored, checked and re-encoded;
    // this is the moment they become part of the conversation (PROTOCOL §6).
    attachment_ids: attachments.length === 0 ? null : attachments.map((one) => one.id),
    nonce,
    ...(board === null ? {} : { post_id: board.post }),
  };

  const key = ++pendingSeq;
  const opening = stateOf(server).streams[roomId];
  const me = stateOf(server).me;
  // Only in the ordinary case — a room open at its newest message. A detached
  // search window (`openAround`) is not where a message you are sending now
  // belongs until the send actually lands there; `leaveWindow` below handles
  // getting back to "now" the way it already does.
  if (me !== null && opening && opening.atEnd && linkFor(api) !== null) {
    const standIn: Message = {
      id: `pending:${key}`,
      room_id: board === null ? roomId : board.board,
      ...(board === null ? {} : { post_id: board.post }),
      author_id: me.id,
      body,
      reply_to: replyTo,
      attachments,
      reactions: [],
      pinned_at: null,
      edited_at: null,
      deleted_at: null,
      created_at: Date.now(),
    };
    putStream(server, roomId, { ...opening, pending: [...opening.pending, { key, message: standIn }] });
  }

  const clearStandIn = (): void => {
    const stream = stateOf(server).streams[roomId];
    if (!stream) return;
    const pending = stream.pending.filter((one) => one.key !== key);
    if (pending.length !== stream.pending.length) putStream(server, roomId, { ...stream, pending });
  };

  const path = `/rooms/${encodeURIComponent(board === null ? roomId : board.board)}/messages`;
  let message: Message;
  try {
    message = await api.post<Message>(path, request);
  } catch (error) {
    clearStandIn();
    throw error;
  }

  // Whichever confirms the send first — this answer, or the room's own
  // announcement of it arriving first over the socket — swaps the stand-in
  // for the message; the other then finds no stand-in (see `matchesPending`).
  const stream = stateOf(server).streams[roomId];
  if (linkFor(api) === null || !stream) {
    clearStandIn();
    return;
  }
  // Saying something out of a historical window puts you back at the newest
  // message. It cannot be folded into a February window — that is the gap this
  // store must never produce — and the alternative is a message you just sent
  // that does not appear anywhere.
  if (!stream.atEnd) {
    clearStandIn();
    await leaveWindow(api, where);
    return;
  }
  // In one change, so no render has neither, and the message takes over
  // its stand-in's rows (`sentAs`, #750).
  const standIn = stream.pending.find((one) => one.key === key);
  putStream(server, roomId, {
    ...stream,
    messages: mergeMessage(stream.messages, message),
    pending: standIn === undefined ? stream.pending : stream.pending.filter((one) => one !== standIn),
    sentAs: standIn === undefined ? stream.sentAs : { ...stream.sentAs, [message.id]: standIn.message.id },
  });
}

/**
 * Change what a message says. Author only; the server enforces that and
 * refuses anyone else (PROTOCOL §4).
 *
 * Like sending, the answer is folded in directly as well as arriving as a
 * frame, so an edit lands even with the socket down. Failures are thrown for
 * the same reason: the edit box is holding the new text.
 */
export async function editMessage(
  api: AuthedApi,
  message: Message,
  body: string,
): Promise<void> {
  const request: EditMessageRequest = { body };
  putChanged(api, await api.patch<Message>(`/messages/${encodeURIComponent(message.id)}`, request));
}

/**
 * Change a post's title (PROTOCOL §4, "Posts and replies"): its author only,
 * on the message that opens it. Folded in at once, as an edit is, and the
 * post's row hears it as a `post.update`.
 */
export async function editTitle(api: AuthedApi, post: MessageId, title: string): Promise<void> {
  const request: EditMessageRequest = { title };
  putChanged(api, await api.patch<Message>(`/messages/${encodeURIComponent(post)}`, request));
}

/**
 * Pin a post or take its pin off (SPEC §4.21): its opening's pin, by
 * anybody. Folded in at once; its row hears it as a `post.update`.
 */
export async function pinPost(api: AuthedApi, post: MessageId, pinned: boolean): Promise<void> {
  putChanged(api, await api.pinMessage(post, pinned));
}

/**
 * Pin a message, or take its pin off (T-908): any member, no hierarchy
 * (PROTOCOL §4). Folded in at once; everybody else hears it as a
 * `message.update`.
 */
export async function pinMessage(api: AuthedApi, message: Message, pinned: boolean): Promise<void> {
  putChanged(api, await api.pinMessage(message.id, pinned));
}

/**
 * Leave a reaction, or take yours back (#485). It shows at once; the
 * server's `reaction.update` then says how it really is, and a refusal puts
 * the message's reactions back as they were and rejects with the server's
 * words.
 */
export async function reactTo(api: AuthedApi, message: Message, key: string, on: boolean): Promise<void> {
  const meId = stateOf(api.baseUrl).me?.id;
  const before = message.reactions.find((one) => one.key === key) ?? { key, count: 0, user_ids: [] };
  const put = (change: (groups: Message["reactions"]) => Message["reactions"]) => {
    if (linkFor(api) === null) return;
    const next = withReactions(stateOf(api.baseUrl), message.id, change);
    const held = streamKeyOf(message);
    const stream = next.streams[held];
    if (stream && stream !== stateOf(api.baseUrl).streams[held]) putStream(api.baseUrl, held, stream);
  };
  if (meId !== undefined) put((groups) => withGroup(groups, toggled(groups, key, meId, on)));
  try {
    await api.react(message.id, key, on);
  } catch (error) {
    put((groups) => withGroup(groups, before));
    throw error;
  }
}

/**
 * Ask a room a question (#474): the host or a co-host. The poll arrives as a
 * frame like anything said, so nothing is put in place here.
 */
export async function askPoll(api: AuthedApi, roomId: RoomId, request: CreatePollRequest): Promise<void> {
  await api.createPoll(roomId, request);
}

/** Vote in a poll, change a vote, or take it back with none (#474): the poll as it is now, here at once. */
export async function votePoll(api: AuthedApi, message: Message, choices: number[]): Promise<void> {
  putChanged(api, await api.vote(message.id, { choices }));
}

/** Close a poll you asked (#474): the poll as it ended, here at once; its line arrives as a frame. */
export async function closePoll(api: AuthedApi, message: Message): Promise<void> {
  putChanged(api, await api.closePoll(message.id));
}

/**
 * A message the server just answered with, in place of the copy held, as a
 * pin's is: in its room's history, or on a board its post's.
 */
function putChanged(api: AuthedApi, changed: Message): void {
  const held = streamKeyOf(changed);
  const stream = stateOf(api.baseUrl).streams[held];
  if (linkFor(api) === null || !stream) return;
  putStream(api.baseUrl, held, { ...stream, messages: mergeMessage(stream.messages, changed) });
}

/**
 * Delete a message. Author or host (PROTOCOL §4).
 *
 * The row stays: a delete is a tombstone, so reply chains still point at
 * something. The server answers 204 and tells us nothing, so the local copy is
 * marked the same way the `message.delete` frame marks it.
 */
export async function deleteMessage(api: AuthedApi, message: Message): Promise<void> {
  await api.delete(`/messages/${encodeURIComponent(message.id)}`);
  if (linkFor(api) === null) return;
  publish(
    api.baseUrl,
    apply(stateOf(api.baseUrl), {
      op: "message.delete",
      d: { id: message.id, room_id: message.room_id },
    }),
  );
}

// ---------------------------------------------------------------------------
// Read markers, and where you left off
// ---------------------------------------------------------------------------

/**
 * You walked into a room: pin the "you left off here" line where you were.
 *
 * Call this once per entry and never per render. Inside a visit the line has to
 * hold still while you read past it, or it is not a mark you can find your way
 * back to. Walking out and back in is a different matter — that is a new visit,
 * and pinning it again is the only way the line means anything the second time.
 */
export function enterRoom(server: string, roomId: RoomId): void {
  const current = stateOf(server);
  const marker = current.read[roomId];
  if (marker === undefined || current.leftOff[roomId] === marker) return;
  publish(server, { ...current, leftOff: { ...current.leftOff, [roomId]: marker } });
}

/**
 * How long to wait before asking again for read positions that didn't come,
 * once per entry. After the last, the next fresh `ready` asks again.
 */
const READ_RETRY_MS = [2_000, 5_000, 15_000];

/**
 * Fetch where you had got to in every room.
 *
 * `GET /read` answers with positions, not counts, and there is no endpoint that
 * would answer with a count (PROTOCOL §4). Asked again whenever a session
 * starts over (`ServerLink`): a fresh `ready` brings each room's newest
 * message, and without asking, anything read on another device meanwhile
 * looks new here (#453).
 *
 * A failure is asked again a few times rather than left. With no read
 * positions, every room that has ever had a message looks new, and a phone
 * coming back from the background can ask before Android lets its network
 * back in (#453). Opening a room doesn't wait for that: `readLoaded` is set
 * either way.
 */
export async function loadReadMarkers(api: AuthedApi): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    let map: Record<string, MessageId> | null = null;
    try {
      map = await api.get<Record<string, MessageId>>("/read");
    } catch {
      // An unavailable bookmark must not prevent opening the conversation.
    }
    await settled(api.baseUrl);
    if (linkFor(api) === null) return;
    keepReadMarkers(api.baseUrl, map ?? {});
    const wait = READ_RETRY_MS[attempt];
    if (map !== null || wait === undefined) return;
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (linkFor(api) === null) return;
  }
}

function keepReadMarkers(server: string, map: Record<string, MessageId>): void {
  const current = stateOf(server);
  // Pin from the server's copy rather than the merged one. By the time this
  // answer lands, a room may already have moved here (something you said, or
  // a room open on screen), and the whole point of the line is where you were
  // *before* this session began.
  const leftOff = { ...current.leftOff };
  // The later of the two positions, room by room: they only move forward. The
  // server's is later when you read on another device; this device's, when
  // it marked something read while the answer was on its way.
  const read = { ...current.read };
  for (const [roomId, id] of Object.entries(map)) {
    leftOff[roomId] ??= id;
    const held = read[roomId];
    if (held === undefined || held < id) read[roomId] = id;
  }
  publish(server, { ...current, read, leftOff, readLoaded: true });
}

/** PROTOCOL §4: at most one read-marker write per five seconds per room. */
const READ_DEBOUNCE_MS = 5_000;

function flushRead(api: AuthedApi, roomId: RoomId): void {
  const link = linkFor(api);
  const last_read_id = stateOf(api.baseUrl).read[roomId];
  if (link === null || last_read_id === undefined) return;
  link.readSentAt[roomId] = Date.now();
  const body: UpdateReadMarkerRequest = { last_read_id };
  // Nothing shows a failure and nothing retries. The marker is a convenience,
  // the next `GET /read` is the truth, and a red line in the UI because a
  // bookmark did not save would be worse than the bookmark not saving.
  void api.put(`/rooms/${encodeURIComponent(roomId)}/read`, body).catch(() => undefined);
}

/**
 * Say you have read up to here.
 *
 * Moves only forward, and never moves the "you left off here" line — that one
 * was pinned when you walked in and stays where it is for the session.
 */
export function markRead(api: AuthedApi, roomId: RoomId, messageId: MessageId): void {
  const link = linkFor(api);
  if (link === null) return;
  const current = stateOf(api.baseUrl);
  const held = current.read[roomId];
  if (held !== undefined && held >= messageId) return;
  publish(api.baseUrl, { ...current, read: { ...current.read, [roomId]: messageId } });

  if (link.readTimers[roomId] !== undefined) return;
  const since = Date.now() - (link.readSentAt[roomId] ?? 0);
  if (since >= READ_DEBOUNCE_MS) {
    flushRead(api, roomId);
    return;
  }
  link.readTimers[roomId] = window.setTimeout(() => {
    delete link.readTimers[roomId];
    flushRead(api, roomId);
  }, READ_DEBOUNCE_MS - since);
}

/**
 * Send every read position still waiting out its five seconds, now.
 *
 * For the phone app leaving the screen: Android stops its timers and blocks
 * its network soon after, and a position still waiting is lost, so your
 * other devices go on showing what you read here as new (#454). One write
 * sooner than PROTOCOL §4's five seconds, once, as the app goes.
 */
export function flushReadMarkers(): void {
  for (const link of links.values()) {
    for (const [roomId, timer] of Object.entries(link.readTimers)) {
      window.clearTimeout(timer);
      delete link.readTimers[roomId];
      flushRead(link.api, roomId);
    }
    for (const [post, { timer, board }] of Object.entries(link.placeTimers)) {
      window.clearTimeout(timer);
      delete link.placeTimers[post];
      flushPlace(link.api, board, post);
    }
  }
}

/** True when a room holds something you have not seen (SPEC §4.2: weight, not a number). */
export function hasNewActivity(current: GatewayState, roomId: RoomId): boolean {
  const newest = current.newest[roomId];
  if (newest === undefined) return false;
  const read = current.read[roomId];
  if (read !== undefined && read >= newest) return false;
  // A DM with nobody in it but people you blocked has nothing new for you,
  // whatever arrived before you blocked them (PROTOCOL §5).
  const dm = current.dms.find((room) => room.id === roomId);
  // You wrote everything in your DM with yourself (#1129), here or on another
  // device, so nothing in it is news.
  if (dm?.yourself === true) return false;
  const others = dm?.member_ids?.filter((id) => id !== current.me?.id) ?? [];
  return !(others.length > 0 && others.every((id) => current.blocked.includes(id)));
}

// ---------------------------------------------------------------------------
// Boards (SPEC §4.21, PROTOCOL §4, "Posts and replies")
// ---------------------------------------------------------------------------

/**
 * Something you post or reply on a board is something you've seen (SPEC
 * §4.21). The server moves your place in the post, never the board's, so
 * the board's row would light up for it after the next fresh `ready`, when
 * its `last_message_id` is your own reply. So, when a post or reply of yours
 * arrives (from this device or another) and the board had nothing new for
 * you, its place moves to it too. With news on the board still unseen, it's
 * left: the row stays bold for that (PROTOCOL §4, "Read markers").
 */
function ownBoardPost(server: string, frame: ServerFrame, before: GatewayState): void {
  if (frame.op !== "message.create") return;
  const message = frame.d;
  if (postOf(message) === null || message.author_id !== before.me?.id) return;
  if (!before.boards.some((board) => board.id === message.room_id) || hasNewActivity(before, message.room_id)) return;
  const api = links.get(server)?.api;
  if (api) markRead(api, message.room_id, message.id);
}

/** How many posts a page of a board's list asks for. */
export const POSTS_PAGE = 50;

/** Numbers each opening of a board's list (`PostList.opened`). */
let listOpenings = 0;

/** A board's list as the opening that asked for a page left it, or null when it was opened again or dropped since. */
function listStillOpen(server: string, board: RoomId, opened: number): PostList | null {
  const list = stateOf(server).posts[board];
  return list !== undefined && list.opened === opened ? list : null;
}

/** Your places in each post of a page, kept forward only: the answer can be older than a place moved meanwhile. */
function withPlaces(places: Record<string, MessageId | null>, posts: readonly Post[]): Record<string, MessageId | null> {
  let next: Record<string, MessageId | null> | null = null;
  for (const post of posts) {
    const held = (next ?? places)[post.id];
    const place = laterPlace(held, post.read_id);
    if (place === undefined || place === held) continue;
    next ??= { ...places };
    next[post.id] = place;
  }
  return next ?? places;
}

/** Ask for the next page of a board's posts and fold it in, frames heard meanwhile winning. */
async function fetchPosts(api: AuthedApi, board: RoomId, opened: number, before: string | null): Promise<void> {
  const server = api.baseUrl;
  const asked = stateOf(server).posts[board];
  if (asked === undefined) return;
  const askedAt = asked.frames;
  const range = before === null ? "" : `&before=${encodeURIComponent(before)}`;
  let page: Post[];
  try {
    page = await api.get<Post[]>(`/rooms/${encodeURIComponent(board)}/posts?limit=${POSTS_PAGE}${range}`);
  } catch {
    const list = listStillOpen(server, board, opened);
    if (linkFor(api) === null || list === null) return;
    const current = stateOf(server);
    publish(server, { ...current, posts: { ...current.posts, [board]: { ...list, loading: false, failed: true } } });
    return;
  }
  const list = listStillOpen(server, board, opened);
  if (linkFor(api) === null || list === null) return;
  // A page asked for after another page's cursor that a reconnect let go
  // of doesn't join onto what's held: dropped, and the next scroll asks again.
  if (before !== null && list.next !== before) {
    const current = stateOf(server);
    publish(server, { ...current, posts: { ...current.posts, [board]: { ...list, loading: false } } });
    return;
  }
  const current = stateOf(server);
  publish(server, {
    ...current,
    posts: { ...current.posts, [board]: withPage(list, page, askedAt, POSTS_PAGE) },
    postRead: withPlaces(current.postRead, page.filter((post) => list.heard[post.id]?.post !== null)),
  });
}

/**
 * Show a board's list of posts: its first page, unless this window holds
 * it already, which frames have kept up. A list whose first page failed,
 * or that a fresh `ready` let go of, starts again; one whose later page
 * failed asks for that page again (Try again).
 *
 * `missed` is a message a jump on this board couldn't find, so it landed on
 * the list, which says so (`PostList.missed`, #1006), held or not yet.
 */
export async function openPosts(api: AuthedApi, board: RoomId, missed: MessageId | null = null): Promise<void> {
  if (linkFor(api) === null) return;
  if (missed !== null) {
    const before = stateOf(api.baseUrl);
    const list = before.posts[board];
    if (list !== undefined) publish(api.baseUrl, { ...before, posts: { ...before.posts, [board]: { ...list, missed } } });
  }
  const held = stateOf(api.baseUrl).posts[board];
  if (held !== undefined && (held.loaded || held.loading) && !held.failed) return;
  // A later page that failed is asked for again; the pages held stay.
  if (held !== undefined && held.failed && held.loaded && !held.end && held.next !== null) return loadMorePosts(api, board);
  const opened = ++listOpenings;
  const current = stateOf(api.baseUrl);
  // Starting again, a list keeps what it says about a jump that missed.
  publish(api.baseUrl, { ...current, posts: { ...current.posts, [board]: freshList(opened, missed ?? held?.missed ?? null) } });
  await fetchPosts(api, board, opened, null);
}

/** The next page of a board's posts, as the list nears its end. Safe to call repeatedly. */
export async function loadMorePosts(api: AuthedApi, board: RoomId): Promise<void> {
  const list = stateOf(api.baseUrl).posts[board];
  if (linkFor(api) === null || list === undefined || list.loading || list.end || !list.loaded || list.next === null) return;
  const current = stateOf(api.baseUrl);
  publish(api.baseUrl, { ...current, posts: { ...current.posts, [board]: { ...list, loading: true, failed: false } } });
  await fetchPosts(api, board, list.opened, list.next);
}

/**
 * One post as it is now (`GET /rooms/:id/posts/:post_id`), for opening it:
 * its title, who started it and your place in it. Kept in `postHeld` for
 * as long as the window shows it, and `post.update` keeps it fresh. The
 * server's 404 is a post that's gone, or was never there: kept as gone.
 * Any other failure keeps nothing, and answers null.
 */
export async function lookUpPost(api: AuthedApi, board: RoomId, id: MessageId): Promise<Post | null> {
  if (linkFor(api) === null) return null;
  const asking = stateOf(api.baseUrl);
  if (asking.postHeld[id] === undefined) publish(api.baseUrl, { ...asking, postAsking: { ...asking.postAsking, [id]: true } });
  const done = (current: GatewayState): GatewayState => ({ ...current, postAsking: withoutKey(current.postAsking, id) });
  let post: Post;
  try {
    post = await api.get<Post>(`/rooms/${encodeURIComponent(board)}/posts/${encodeURIComponent(id)}`);
  } catch (error) {
    if (linkFor(api) === null) return null;
    const current = done(stateOf(api.baseUrl));
    const gone = error instanceof ApiError && error.status === 404;
    publish(api.baseUrl, gone ? { ...current, postsGone: { ...current.postsGone, [id]: true } } : current);
    return null;
  }
  if (linkFor(api) === null) return null;
  const current = done(stateOf(api.baseUrl));
  // Deleted whole while the answer was on its way.
  if (current.postsGone[id]) {
    publish(api.baseUrl, current);
    return null;
  }
  // A `post.update` heard while this was asked is newer than the answer, and stays.
  const { read_id: _place, ...row } = post;
  publish(api.baseUrl, {
    ...current,
    postHeld: { ...current.postHeld, [id]: current.postHeld[id] === undefined ? row : current.postHeld[id] },
    postRead: withPlaces(current.postRead, [post]),
  });
  return post;
}

/**
 * Pin the "you left off here" line in a post where your place in it is
 * now, once per visit to the post, as `enterRoom` does for a room.
 */
export function enterPost(server: string, id: MessageId): void {
  const current = stateOf(server);
  const place = current.postRead[id];
  if (place === undefined || place === null || current.leftOff[id] === place) return;
  publish(server, { ...current, leftOff: { ...current.leftOff, [id]: place } });
}

/**
 * Your place in a post moved here: read on this screen. Forward only, and
 * only this window's copy; `markPostRead` tells the server.
 */
export function notePostRead(server: string, id: MessageId, messageId: MessageId): void {
  const current = stateOf(server);
  const place = laterPlace(current.postRead[id], messageId);
  if (place === undefined || place === current.postRead[id]) return;
  publish(server, { ...current, postRead: { ...current.postRead, [id]: place } });
}

function flushPlace(api: AuthedApi, board: RoomId, id: MessageId): void {
  const link = linkFor(api);
  const last_read_id = stateOf(api.baseUrl).postRead[id];
  if (link === null || last_read_id === undefined || last_read_id === null) return;
  link.placeSentAt[id] = Date.now();
  link.placeSent[id] = last_read_id;
  const body: UpdateReadMarkerRequest = { last_read_id };
  // As a room's marker: nothing shows a failure, and the next page of posts is the truth.
  void api.put(`/rooms/${encodeURIComponent(board)}/posts/${encodeURIComponent(id)}/read`, body).catch(() => undefined);
}

/**
 * Say you've read a post up to here (PROTOCOL §4): forward only, at most
 * once per five seconds per post, as a room's marker. Your other screens
 * hear it as `read.update` with the post's id.
 */
export function markPostRead(api: AuthedApi, board: RoomId, id: MessageId, messageId: MessageId): void {
  const link = linkFor(api);
  if (link === null) return;
  notePostRead(api.baseUrl, id, messageId);
  const place = stateOf(api.baseUrl).postRead[id];
  // The server has this place already. Compared with what was sent, not
  // with this window's copy: the window reading the post moved that first.
  const sent = link.placeSent[id];
  if (place === undefined || place === null || (sent !== undefined && sent >= place)) return;
  if (link.placeTimers[id] !== undefined) return;
  const since = Date.now() - (link.placeSentAt[id] ?? 0);
  if (since >= READ_DEBOUNCE_MS) {
    flushPlace(api, board, id);
    return;
  }
  link.placeTimers[id] = {
    board,
    timer: window.setTimeout(() => {
      delete link.placeTimers[id];
      flushPlace(api, board, id);
    }, READ_DEBOUNCE_MS - since),
  };
}

/**
 * Start a post (PROTOCOL §4): its title and opening message, files and all,
 * as one. The answer is the opening, whose id is the post's; the board's
 * list hears it as a `post.update`. Thrown failures keep what was typed,
 * and `nonce` makes sending again after a lost answer start one post, not
 * two.
 */
export async function startPost(
  api: AuthedApi,
  board: RoomId,
  title: string,
  body: string,
  attachments: Attachment[] = [],
  nonce: string = crypto.randomUUID(),
): Promise<Message> {
  const request: CreateMessageRequest = {
    title,
    body,
    reply_to: null,
    attachment_ids: attachments.length === 0 ? null : attachments.map((one) => one.id),
    nonce,
  };
  const opening = await api.post<Message>(`/rooms/${encodeURIComponent(board)}/messages`, request);
  if (linkFor(api) !== null) notePostRead(api.baseUrl, opening.id, opening.id);
  return opening;
}

/**
 * Delete a post and every reply in it (PROTOCOL §4), the host's or a
 * co-host's. Folded in as the `post.delete` frame is, which arrives too.
 */
export async function deletePost(api: AuthedApi, board: RoomId, id: MessageId): Promise<void> {
  await api.delete(`/rooms/${encodeURIComponent(board)}/posts/${encodeURIComponent(id)}`);
  if (linkFor(api) === null) return;
  publish(api.baseUrl, apply(stateOf(api.baseUrl), { op: "post.delete", d: { id, room_id: board } }));
}

// ---------------------------------------------------------------------------
// Notify rules
// ---------------------------------------------------------------------------

function sameRule(a: NotifyRule, b: NotifyRule): boolean {
  return a.target_user_id === b.target_user_id && a.room_id === b.room_id;
}

// ---------------------------------------------------------------------------
// Report and block (SPEC §4.15, PROTOCOL §5, T-1605)
// ---------------------------------------------------------------------------

/** A server from before report and block answers 404 for them: nobody blocked, nothing to report. */
function missing(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/** Who you've blocked on this server. */
export async function loadBlocks(api: AuthedApi): Promise<void> {
  const blocked = await api.get<UserId[]>("/me/blocks").catch((error: unknown) => {
    if (missing(error)) return [];
    throw error;
  });
  await settled(api.baseUrl);
  if (linkFor(api) === null) return;
  publish(api.baseUrl, { ...stateOf(api.baseUrl), blocked });
}

/**
 * Block or unblock somebody. The local copy moves first, so their messages
 * fold away at once; a refusal puts it back and is thrown for the card to say.
 */
export async function setBlocked(api: AuthedApi, userId: UserId, on: boolean): Promise<void> {
  const server = api.baseUrl;
  const before = stateOf(server).blocked;
  const without = before.filter((id) => id !== userId);
  publish(server, { ...stateOf(server), blocked: on ? [...without, userId] : without });
  try {
    if (on) await api.put(`/me/blocks/${userId}`);
    else await api.delete(`/me/blocks/${userId}`);
  } catch (error) {
    if (linkFor(api) !== null) publish(server, { ...stateOf(server), blocked: before });
    throw error;
  }
}

/** The open reports, if you're this server's host or a co-host; nothing to ask otherwise. */
export async function loadReports(api: AuthedApi | null): Promise<void> {
  if (api === null) return;
  await settled(api.baseUrl);
  if (!hostsHere(stateOf(api.baseUrl).me)) return;
  // Reports about a board's messages come only to an app that knows boards (PROTOCOL §5).
  const reports = await api.get<Report[]>(stateOf(api.baseUrl).boardsOn ? "/reports?boards=true" : "/reports").catch((error: unknown) => {
    if (missing(error)) return [];
    throw error;
  });
  if (linkFor(api) === null) return;
  publish(api.baseUrl, { ...stateOf(api.baseUrl), reports });
}

/**
 * The host makes somebody a co-host, or they stop being one (#424). The
 * person as the server answers goes in at once, so their card says so under
 * the finger; `user.update` brings the same to every other window.
 */
export async function setCohost(api: AuthedApi, userId: UserId, on: boolean): Promise<void> {
  const user = await api.setCohost(userId, on);
  if (linkFor(api) === null) return;
  const held = stateOf(api.baseUrl);
  publish(api.baseUrl, { ...held, users: upsert(held.users, user, (u) => u.id === user.id) });
}

/** Send the host a message, or a person, to look at (PROTOCOL §5). */
export function sendReport(api: AuthedApi, request: ReportRequest): Promise<Report> {
  return api.post<Report>("/reports", request);
}

/** The host dealt with a report: off the list, here at once and everywhere with `reports.changed`. */
export async function closeReport(api: AuthedApi, id: Report["id"]): Promise<void> {
  const server = api.baseUrl;
  const before = stateOf(server).reports;
  if (before !== null) publish(server, { ...stateOf(server), reports: before.filter((report) => report.id !== id) });
  try {
    await api.delete(`/reports/${id}`);
  } catch (error) {
    if (linkFor(api) !== null) publish(server, { ...stateOf(server), reports: before });
    throw error;
  }
}

/** "Always notify me when this person posts" — the whole list (SPEC §4.2). */
export async function loadNotifyRules(api: AuthedApi): Promise<void> {
  const rules = await api.get<NotifyRule[]>("/me/notify-rules");
  await settled(api.baseUrl);
  if (linkFor(api) === null) return;
  publish(api.baseUrl, { ...stateOf(api.baseUrl), notifyRules: rules });
}

/**
 * Turn one rule on or off. The local copy moves first so the switch answers
 * under the finger; a refusal puts it back and is thrown for the panel to show.
 */
export async function setNotifyRule(
  api: AuthedApi,
  rule: NotifyRule,
  on: boolean,
): Promise<void> {
  const server = api.baseUrl;
  const before = stateOf(server).notifyRules;
  const without = before.filter((held) => !sameRule(held, rule));
  publish(server, { ...stateOf(server), notifyRules: on ? [...without, rule] : without });
  try {
    if (on) await api.put("/me/notify-rules", rule);
    else await api.delete("/me/notify-rules", rule);
  } catch (error) {
    if (linkFor(api) !== null) publish(server, { ...stateOf(server), notifyRules: before });
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Typing
// ---------------------------------------------------------------------------

/**
 * How long a `typing.start` counts for. The server lets a client send one per
 * four seconds per room (`RATE_TYPING_PER_ROOM`), so this is that window plus
 * enough slack for a slow frame — long enough that someone typing steadily
 * never flickers, short enough that someone who walked away disappears.
 */
const TYPING_TTL_MS = 6_000;

/** Who is typing in a room right now, excluding you. Ids, oldest first. */
export function typistsIn(current: GatewayState, roomId: RoomId, now: number): UserId[] {
  const room = current.typing[roomId];
  if (!room) return [];
  return Object.entries(room)
    .filter(([userId, at]) => now - at < TYPING_TTL_MS && userId !== current.me?.id)
    .sort(([, a], [, b]) => a - b)
    .map(([userId]) => userId);
}

/**
 * When the next of a room's typists stops counting (`typistsIn`), or null
 * when nobody is typing: the moment the "is typing" line next changes by
 * itself. The line is drawn again then, rather than on a clock (#511).
 */
export function typingRunsOut(current: GatewayState, roomId: RoomId, now: number): number | null {
  const room = current.typing[roomId];
  if (!room) return null;
  const ends = Object.entries(room)
    .filter(([userId, at]) => now - at < TYPING_TTL_MS && userId !== current.me?.id)
    .map(([, at]) => at + TYPING_TTL_MS);
  return ends.length === 0 ? null : Math.min(...ends);
}

/**
 * Take one knock's card off the screen (T-1102).
 *
 * Called by the card itself when its time is up — there is no dismiss control,
 * because a knock you have to dismiss is a knock that wanted something from
 * you (SPEC §4.9). The store is the only place a knock exists, so this is also
 * the end of it: nothing is written down and nothing is left to find.
 */
export function dismissKnock(server: string, id: string): void {
  const current = stateOf(server);
  if (!current.knocks.some((knock) => knock.id === id)) return;
  publish(server, { ...current, knocks: current.knocks.filter((knock) => knock.id !== id) });
}

// --- voice (SPEC §4.14, T-1404) ---------------------------------------------

/** Who is in voice in a room, per the server's last word. Empty for nobody. */
export function voicePeersIn(current: GatewayState, roomId: RoomId): VoicePeer[] {
  return current.voice[roomId] ?? [];
}

/**
 * Turn the microphone on in a room (SPEC §4.14: joining voice is turning your
 * microphone on where you already are).
 *
 * You are in voice in at most one room, on one server, at a time — so any
 * seat held anywhere else is given up first, and the server sees a leave
 * before it sees the join. With `pushToTalk` the microphone starts closed
 * and opens on the key: it is closed before the devices open, so not one
 * frame of the room goes out before the key was held. Closed that way is
 * not muted, and the room is never told it is (#232).
 *
 * Rejects with a sentence when the core cannot open the devices; nothing
 * was joined in that case and the store says so.
 */
export async function joinVoice(
  api: AuthedApi,
  roomId: RoomId,
  devices: VoiceDeviceChoice,
  pushToTalk: boolean,
): Promise<void> {
  const server = api.baseUrl;
  // A queued deafen must take effect before its choice is carried to another
  // room, and a seat that just ended must be let go of before the core is
  // given a new one, or the leave could land after the join and end it (#589).
  await Promise.all([...controlQueues.values(), ...lettingGo.values()].map((pending) => pending.catch(() => undefined)));
  const current = stateOf(server);
  if (current.sessionId === null) throw new Error("Not connected yet.");
  const previous = Object.values(states).find((state) => state.myVoice !== null)?.myVoice;
  if (current.myVoice?.roomId === roomId) return;
  for (const [other, state] of Object.entries(states)) {
    if (state.myVoice !== null && (other !== server || state.myVoice.roomId !== roomId)) {
      await leaveVoice(other, false);
    }
  }
  letEndedAwayGo(server);
  publish(server, {
    ...stateOf(server),
    voiceFailed: null,
    voiceOut: null,
    myVoice: {
      roomId,
      muted: previous?.deafened || previous?.muted || false,
      deafened: previous?.deafened ?? false,
      mutedBeforeDeafen: previous?.mutedBeforeDeafen ?? false,
      pushToTalk,
      talkHeld: false,
      moved: previous !== undefined && previous !== null,
      audio: "opening",
      refused: null,
      peers: {},
      speaking: {},
      talking: false,
      volumes: {},
    },
  });
  try {
    const mine = stateOf(server).myVoice;
    if (mine === null) return;
    await voiceControls(server, { muted: mine.muted, deafened: mine.deafened });
    await voicePushToTalk(server, closedByKey(mine));
    // The host's relay, if there is one (T-1403): STUN and TURN with a
    // password made for us just now. Asked on every join because the password
    // expires, and asked *before* the peer connections exist because ICE has
    // to know its servers when it starts. A server that cannot answer is a
    // join on one network only, not a refusal — that is a real deployment.
    const ice = await api
      .get<IceServers>("/voice/ice")
      .then((answer) => answer.servers)
      .catch(() => []);
    await voiceJoin(server, current.sessionId, roomId, devices, ice);
    // The seat can end while the join is on its way to the core: Leave
    // pressed, voice moved to another server, or the connection starting
    // over, which takes the seat with it (#589). The core joined all the
    // same, and holds the devices, so it lets go now. Not when another join
    // here has taken a seat meanwhile: the core is about to be given that one.
    if (stateOf(server).myVoice === null) {
      await letGoOfVoice(server);
      return;
    }
    applySavedVoiceVolumes(server);
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    publish(server, { ...stateOf(server), myVoice: null, voiceFailed: { roomId, problem, devices } });
    throw error;
  }
}

/**
 * What a join says when the server put the room the old way (#306). The
 * strip's words for it are `voiceStartProblem`'s.
 */
/**
 * Take somebody out of a room's voice (#423), as the host: somebody who
 * walked away with their microphone on, say. Null when it's done, or why
 * not in words. Not a ban: they can join again.
 */
export async function takeOutOfVoice(server: string, roomId: RoomId, userId: UserId): Promise<string | null> {
  const api = links.get(server)?.api;
  if (!api) return "Not connected to this server.";
  return takeOutWith(api, roomId, userId);
}

/**
 * `takeOutOfVoice` with a server's API in hand: a conversation in a window
 * of its own has the API but no connection (#747). Null when it's done, or
 * why not, in words.
 */
export async function takeOutWith(api: AuthedApi, roomId: RoomId, userId: UserId): Promise<string | null> {
  try {
    await api.takeOutOfVoice(roomId, userId);
    return null;
  } catch (error: unknown) {
    return error instanceof Error && error.message !== "" ? error.message : "Couldn't take them out of voice.";
  }
}

/**
 * Whether you can take people out of voice here: the host or a co-host
 * (#423, #424). A co-host still can't take the host out: ask `mayActOn`
 * for the person.
 */
export function canTakeOut(state: GatewayState): boolean {
  return hostsHere(state.me);
}

export const OLD_WAY = "the server sent this call the old way";

/**
 * Whether the server has our seat in `roomId` without forwarding it (#306):
 * the old way, which this app no longer has. Only a server from before the
 * mesh was taken out does this; every newer one forwards every seat.
 */
function onTheOldWay(roomId: RoomId, peers: readonly VoicePeer[], current: GatewayState): boolean {
  if (current.myVoice?.roomId !== roomId) return false;
  const mine = peers.find((peer) => peer.session_id === current.sessionId);
  return mine !== undefined && mine.forwarded !== true;
}

/**
 * Turn the microphone off and let every peer go. Safe to call when not in voice.
 *
 * Resolves to the sound that confirms leaving, once voice has really stopped
 * (null when you weren't in voice), and plays it here unless `chime` is
 * false: moving voice says so on arrival instead, and a Leave pressed in
 * another window is confirmed in that window (#241).
 */
export async function leaveVoice(server: string, chime = true): Promise<SoundCue | null> {
  const current = stateOf(server);
  if (current.myVoice !== null) publish(server, { ...current, myVoice: null });
  await controlQueues.get(server)?.catch(() => undefined);
  await voiceLeave(server);
  if (current.myVoice === null) return null;
  if (chime) void playSound("voice-leave");
  return "voice-leave";
}

const controlQueues = new Map<string, Promise<unknown>>();

/**
 * The core letting go of a seat that ended without Leave being pressed, by
 * server (#589). A join waits for it, so it can't land after the join.
 */
const lettingGo = new Map<string, Promise<void>>();

/**
 * Tell the core to let go of the devices for a seat the store has already
 * ended: no chime, since nobody pressed anything, and no error, since there
 * is nobody to show one to. Resolves once the core has.
 */
function letGoOfVoice(server: string): Promise<void> {
  const leaving = voiceLeave(server).catch(() => undefined);
  lettingGo.set(server, leaving);
  void leaving.then(() => {
    if (lettingGo.get(server) === leaving) lettingGo.delete(server);
  });
  return leaving;
}

/**
 * Whether push-to-talk has the microphone closed: it's on and its key isn't
 * held. The engine sends silence for it, as for mute, but it isn't a mute:
 * the room is never told, so nobody sees "muted" for it (#232).
 */
export function closedByKey(mine: Pick<MyVoice, "pushToTalk" | "talkHeld">): boolean {
  return mine.pushToTalk && !mine.talkHeld;
}

/**
 * Whether the voice bar should say to hold the key: the microphone is
 * closed by the key alone, so holding it would open it. Not while you're
 * muted or deafened, where holding it does nothing.
 */
export function waitingForKey(mine: Pick<MyVoice, "pushToTalk" | "talkHeld" | "muted" | "deafened">): boolean {
  return closedByKey(mine) && !mine.muted && !mine.deafened;
}

/**
 * Serialize rapid clicks and push-to-talk edges; never announce an unapplied
 * mute. Mute and deafen go to the engine as controls, which the room is told
 * about; push-to-talk's key goes as its own gate, which it isn't (#232).
 *
 * Resolves to the sound that confirms the change once the core has applied
 * it (null when nothing changed, or the change makes no sound), and plays it
 * here unless `chime` is false: a control pressed in another window is
 * confirmed in that window, whose audio the click has just woken (#241).
 */
function changeVoiceControls(server: string, change: (mine: MyVoice) => MyVoice, chime: boolean): Promise<SoundCue | null> {
  const task = (controlQueues.get(server) ?? Promise.resolve()).catch(() => undefined).then(async (): Promise<SoundCue | null> => {
    const mine = stateOf(server).myVoice;
    if (mine === null) return null;
    const next = change(mine);
    if (next === mine) return null;
    const controls = next.muted !== mine.muted || next.deafened !== mine.deafened;
    const closing = closedByKey(next) && !closedByKey(mine);
    const opening = !closedByKey(next) && closedByKey(mine);
    try {
      // Whatever closes the microphone goes first, whatever opens it last,
      // so a change never lets a moment of sound out in between.
      if (closing) await voicePushToTalk(server, true);
      if (controls) await voiceControls(server, { muted: next.muted, deafened: next.deafened });
      if (opening) await voicePushToTalk(server, false);
    } catch {
      publish(server, { ...stateOf(server), myVoice: null });
      try { await voiceLeave(server); } catch {
        throw new Error("Couldn't change voice controls or confirm voice stopped. Close the app to stop audio.");
      }
      throw new Error("Couldn't change voice controls. Voice was disconnected; join again to retry.");
    }
    const current = stateOf(server);
    if (current.myVoice === null) return null;
    publish(server, { ...current, myVoice: {
      ...current.myVoice, muted: next.muted, deafened: next.deafened,
      mutedBeforeDeafen: next.mutedBeforeDeafen, pushToTalk: next.pushToTalk, talkHeld: next.talkHeld,
    } });
    // Only deliberate choices chime: the push-to-talk key never changes
    // `muted`, so it never makes a sound (SPEC §4.2; controlCue).
    const cue = controlCue(mine, next);
    if (chime && cue !== null) void playSound(cue);
    return cue;
  });
  controlQueues.set(server, task);
  void task.finally(() => {
    if (controlQueues.get(server) === task) controlQueues.delete(server);
  }).catch(() => undefined);
  return task;
}

/**
 * Mute belongs to this session. While deafened, clicks can't reopen it, and
 * neither can the push-to-talk key. Resolves to the confirming sound, played
 * here unless `chime` is false (see {@link changeVoiceControls}).
 */
export function setVoiceMuted(server: string, muted: boolean, chime = true): Promise<SoundCue | null> {
  return changeVoiceControls(server, (mine) => mine.deafened || mine.muted === muted
    ? mine : { ...mine, muted }, chime);
}

/**
 * The push-to-talk key went down or up. It opens and closes the microphone
 * without muting you, so the room sees nothing (#232), and makes no sound.
 * It means nothing with push-to-talk off, and can't open a deafened
 * microphone: after undeafening, the key has to be pressed again.
 */
export async function setVoiceTalking(server: string, held: boolean): Promise<void> {
  await changeVoiceControls(server, (mine) => !mine.pushToTalk || mine.talkHeld === held || (held && mine.deafened)
    ? mine : { ...mine, talkHeld: held }, true);
}

/**
 * Push-to-talk turned on or off in Settings, for the call you're in (#231):
 * joining only reads the choice, so without this a change would wait for
 * the next call. Off opens the microphone, unless you muted yourself, which
 * stays yours to undo; on closes it until the key is next pressed.
 */
export async function setVoicePushToTalk(server: string, on: boolean): Promise<void> {
  await changeVoiceControls(server, (mine) => mine.pushToTalk === on ? mine : { ...mine, pushToTalk: on, talkHeld: false }, true);
}

/**
 * Silence both directions, preserving the prior mic choice and every peer's
 * volume. Resolves to the confirming sound, played here unless `chime` is
 * false (see {@link changeVoiceControls}).
 */
export function setVoiceDeafened(server: string, deafened: boolean, chime = true): Promise<SoundCue | null> {
  return changeVoiceControls(server, (mine) => mine.deafened === deafened ? mine : {
    ...mine, deafened,
    mutedBeforeDeafen: deafened ? mine.muted : mine.mutedBeforeDeafen,
    muted: deafened || mine.mutedBeforeDeafen,
    // Deafening lets go of the push-to-talk key, so undeafening leaves the
    // microphone closed until it is pressed again (SPEC §4.14).
    talkHeld: false,
  }, chime);
}

/** Apply saved levels after devices open and whenever a person's sessions change. */
function applySavedVoiceVolumes(server: string): void {
  const current = stateOf(server);
  const mine = current.myVoice;
  if (mine === null) return;
  const saved = loadVoiceVolumes(server);
  const volumes = { ...mine.volumes };
  for (const peer of current.voice[mine.roomId] ?? []) {
    if (peer.session_id === current.sessionId) continue;
    const volume = saved[peer.user_id] ?? volumes[peer.session_id] ?? 1;
    volumes[peer.session_id] = volume;
    void voiceVolume(server, peer.session_id, volume);
  }
  publish(server, { ...current, myVoice: { ...mine, volumes } });
}

/** How loud this person plays for you, across their sessions and future visits. */
export function setVoiceVolume(server: string, peer: string, volume: number): void {
  const current = stateOf(server);
  const mine = current.myVoice;
  if (mine === null) return;
  const peers = current.voice[mine.roomId] ?? [];
  const person = peers.find((seat) => seat.session_id === peer);
  if (!person || peer === current.sessionId) return;
  const level = clampVolume(volume);
  saveVoiceVolume(server, person.user_id, level);
  const volumes = { ...mine.volumes };
  for (const seat of peers) {
    if (seat.user_id !== person.user_id || seat.session_id === current.sessionId) continue;
    volumes[seat.session_id] = level;
    void voiceVolume(server, seat.session_id, level);
  }
  publish(server, { ...current, myVoice: { ...mine, volumes } });
}

/**
 * `setVoiceVolume` for a person rather than one of their seats: a
 * conversation's voice line names people (#747), and asks the list window,
 * which runs voice, by who they are. Nothing happens for somebody who isn't
 * in your voice on that server, or for you.
 */
export function setVoiceVolumeOf(server: string, userId: string, volume: number): void {
  const current = stateOf(server);
  const mine = current.myVoice;
  if (mine === null || userId === current.me?.id) return;
  const seat = (current.voice[mine.roomId] ?? []).find((one) => one.user_id === userId);
  if (seat) setVoiceVolume(server, seat.session_id, volume);
}

/**
 * Tell the room you are writing something. Throttled here as well as on the
 * server, because being rate-limited is a refusal and there is no reason to
 * collect one on every keystroke. The server's window is four seconds
 * (`RATE_TYPING_PER_ROOM`), so this stays just inside it.
 */
export function startedTyping(api: AuthedApi, where: Where): void {
  const link = linkFor(api);
  if (link === null) return;
  const key = keyOfWhere(where);
  const now = Date.now();
  if (now - (link.typingSentAt[key] ?? 0) < TYPING_TTL_MS - 2_000) return;
  link.typingSentAt[key] = now;
  // On a board, writing a reply names its post (PROTOCOL §8).
  const d = typeof where === "string" ? { room_id: where } : { room_id: where.board, post_id: where.post };
  void send(api.baseUrl, { op: "typing.start", d });
}

/**
 * Save your status (SPEC §4.6, PROTOCOL §5).
 *
 * `PATCH /me` replaces the whole status object when it is present, so the
 * caller has to send a complete one — half a status is a status with the other
 * half deleted. `status.ts::statusOf` is what builds it, and it carries over
 * the fields the editor does not own.
 *
 * `away_since` comes back server-stamped: it is set when an away message
 * appears or changes and cleared with it, and nothing the client sends for it
 * is read. That is why the answer is folded in rather than the local guess
 * kept — the roster's "away 20m" counts off the server's clock, not ours.
 *
 * Failures are thrown. The editor is holding the text and is the only thing
 * that can tell the person it did not save.
 */
function foldUser(api: AuthedApi, user: User): void {
  if (linkFor(api) === null) return;
  const current = stateOf(api.baseUrl);
  publish(api.baseUrl, {
    ...current,
    me: current.me?.id === user.id ? user : current.me,
    users: upsert(current.users, user, (u) => u.id === user.id),
  });
}

export async function saveStatus(api: AuthedApi, status: UserStatus): Promise<User> {
  const request: UpdateMeRequest = {
    display_name: null,
    style: null,
    status,
    entrance_sound: null,
  };
  const user = await api.updateMe(request);
  // The server also fans this out as `user.update`, which usually beats the
  // HTTP answer back. Folding it in anyway means the editor is never left
  // showing the old text because one frame went missing.
  foldUser(api, user);
  return user;
}

/**
 * Save a display name (T-411). Same fold as `saveStatus`: the HTTP answer is
 * the name you just typed, and waiting for the fan-out would leave the roster
 * and the status bar a round trip behind your own save.
 */
export async function saveDisplayName(api: AuthedApi, request: UpdateMeRequest): Promise<User> {
  const user = await api.updateMe(request);
  foldUser(api, user);
  return user;
}

/**
 * "Show my local time" (#604, PROTOCOL §5): a zone name turns it on or moves
 * it, "" turns it off. Folded in like the rest, so your own card and the
 * switch change the moment the server says so.
 */
export async function saveTimeZone(api: AuthedApi, zone: string): Promise<User> {
  const user = await api.updateMe({ display_name: null, style: null, status: null, entrance_sound: null, time_zone: zone });
  foldUser(api, user);
  return user;
}

/**
 * Save how your name is drawn (T-602). Same fold again, and it matters more
 * here than anywhere: the picker's preview and every name in the stream read
 * the same store, so folding the answer in is what makes your own name change
 * under you the moment it is saved.
 */
export async function saveStyle(api: AuthedApi, request: UpdateMeRequest): Promise<User> {
  const user = await api.updateMe(request);
  foldUser(api, user);
  return user;
}
