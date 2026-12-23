/**
 * The owner window's half of sharing one connection between windows
 * (docs/design/architecture.md, "How windows share state", "Tokens across
 * windows", "Viewer → owner: intents").
 *
 * The owner already connects, folds every frame and runs the side effects,
 * as it always has. This adds what the other windows need from
 * it: a snapshot to start from, access tokens to borrow, the fields that
 * change without a frame, and someone to carry out what only the owner may do.
 */
import type { MessageId } from "../../generated/MessageId";
import type { RoomId } from "../../generated/RoomId";
import type { AuthResponse } from "../../generated/AuthResponse";
import type { NotifyRule } from "../../generated/NotifyRule";
import { ApiError, type AuthedApi, type Lent, PublicApi, TransportError } from "../../lib/api";
import { passwordRequest } from "../../lib/account";
import type { Position } from "../../lib/catchup";
import {
  type GatewayState,
  joinVoice,
  leaveVoice,
  markPostRead,
  markRead,
  onStateChange,
  serverState,
  setVoiceDeafened,
  setVoiceMuted,
  setVoicePushToTalk,
  setVoiceTalking,
  setVoiceVolumeOf,
  type SharedLocal,
  setNotifyRule,
  sharedLocalOf,
  SHARED_FIELDS,
  snapshotOf,
} from "../../lib/gateway";
import { voiceChooseDevices, voiceCleanUp } from "../../lib/ipc";
import { loadVoicePrefs } from "../../lib/voice";
import { setViewing } from "../../lib/notify";
import type { SoundCue } from "../../lib/sound";
import { forgetWindow, reportWindow, setAway, setPresenceRoom } from "../../lib/watchPresence";
import { answer, type Bus, type Envelope, OWNER, PROTOCOL } from "./bus";
import { type ConversationsMode, isMode, loadMode, type ModeStore, saveMode } from "./conversations";
import { prefsFrom, type ServerPrefs } from "./serverPrefs";
import { blur, close, focus, NOTHING_SHOWN, presenceRoom, show, type Showing, viewing } from "./showing";
import { heard, held, NOBODY, type TalkEdge, type TalkFrom, type TalkHolders } from "./talkHold";

/**
 * What the conversations beside the list report as, to presence and the
 * notifier (core/showing.ts): not a window of its own, but a place that
 * shows a conversation, inside the list window (#337).
 */
export const SIDE = "side";

/**
 * How long a window that's opening waits for a server's token to be renewed
 * before it's lent the one held. Well inside the 5 seconds it waits for the
 * whole answer (bus.ts `ask`).
 */
export const LEND_WAIT_MS = 1_500;

/** A late window asks for the owner's state. */
export const SNAPSHOT = "next:snapshot";
/** A window whose borrowed token stopped working asks for another. */
export const TOKEN = "next:token";
/** A window asks the owner to do something only the owner may do. */
export const INTENT = "next:intent";
/** The owner tells every window about fields that change without a frame. */
export const SHARED = "next:shared";
/** The desktop shell tells the owner a window has gone, however it went (src-tauri/src/window.rs). */
export const CLOSED = "next:closed";
/** The owner tells every window how conversations open now (core/conversations.ts). */
export const MODE = "next:mode";
/** A server was signed out of, however it happened: every window lets it go. */
export const SIGNED_OUT = "next:signedout";
/** A server was signed in to (added, or back after a sign-out): every open window takes it up. */
export const SIGNED_IN = "next:signedin";
/** Your servers' order and Quiet changed, wherever it was changed: Settings shows it. */
export const SERVER_PREFS = "next:serverprefs";

export interface ServerPrefsMessage {
  v: number;
  prefs: ServerPrefs;
}

/** The saved servers the owner hasn't reached yet changed (#1040): Settings lists them, to sign out of. */
export const WAITING = "next:waiting";

/**
 * The saved servers the owner hasn't reached since Linger started, by
 * address (#1040). `n` counts one owner's changes, so a window that hears a
 * message and a snapshot cross keeps whichever is newer; `owner` says whose
 * count it is, so a list window started afresh is never taken for an old one.
 */
export interface WaitingList {
  owner: string;
  n: number;
  servers: string[];
}

export interface WaitingMessage extends WaitingList {
  v: number;
}
/** Settings asks the owner to turn a notification rule on or off (the owner keeps them). */
export const NOTIFY = "next:notify";
/** Settings asks the owner to change your password and sign back in with the new one. */
export const PASSWORD = "next:password";
/**
 * Settings asks the owner to let a device in, or not (#1086): it takes the
 * refresh token, which no other window holds.
 */
export const LET_IN = "next:letin";
/** A chat window's Mute, Deafen or Leave: the owner makes the change and answers with its sound. */
export const VOICE_CONTROL = "next:voicecontrol";

/** Your voice controls on a chat window's voice line (#216). */
export type VoiceControlQuestion = { control: "mute" | "deafen"; on: boolean } | { control: "leave" };

/**
 * The sound that confirms the change, sent once the change has really
 * happened, for the window that was pressed to play (#241). Null when
 * nothing changed, or the change makes no sound.
 */
export interface VoiceControlAnswer {
  cue: SoundCue | null;
}

export interface NotifyQuestion {
  server: string;
  rule: NotifyRule;
  on: boolean;
}

export interface PasswordQuestion {
  server: string;
  current: string;
  next: string;
}

/** The yes or no to the device that used this code. */
export interface LetInQuestion {
  server: string;
  code: string;
  allow: boolean;
}

/** How a request to the owner went: the problem in words, or null. */
export interface Outcome {
  problem: string | null;
}

export interface SignedOutMessage {
  v: number;
  server: string;
}

export type SignedInMessage = SignedOutMessage;

/** The servers in `before` that aren't in `after`: signed out of since (and, turned round, signed in to). */
export function leftOut(before: readonly string[], after: readonly string[]): string[] {
  const still = new Set(after);
  return before.filter((server) => !still.has(server));
}

/** A window's question for the owner's state: every server, or only one it has just heard was signed in to. */
export interface SnapshotQuestion {
  only?: string;
}

export interface ModeMessage {
  v: number;
  mode: ConversationsMode;
}

export interface ServerShare {
  server: string;
  /** The owner's copy, without loaded history. */
  state: GatewayState;
  /** Where that copy stands, for catching up (`lib/catchup.ts`). */
  position: Position;
  /** An access token to borrow; never the refresh token. */
  lent: Lent;
}

export interface SnapshotAnswer {
  servers: ServerShare[];
  /** The saved servers not reached yet (#1040). */
  waiting: WaitingList;
}

export interface TokenQuestion {
  server: string;
  /** The token that stopped working, so an owner that already renewed can simply lend the newer one. */
  stale: string;
}

/** What a window may ask the owner to do. Kept small on purpose. */
export type Intent =
  /**
   * Mark a conversation read up to a message (the owner keeps read
   * positions), or with `postId`, your place in one post on a board
   * (`roomId`), which the owner tells the server (SPEC §4.21).
   */
  | { kind: "read"; server: string; roomId: RoomId; messageId: MessageId; postId?: MessageId }
  /** The window gained or lost focus, or the person typed or moved in it (presence). */
  | { kind: "window"; focused: boolean; input: boolean }
  /** The conversation this window shows (a room or DM; null for none). */
  | { kind: "room"; server: string; roomId: RoomId | null; post?: MessageId }
  /** The window is closing: it no longer counts towards being here. */
  | { kind: "closing" }
  /**
   * Join voice in a room, or move it there: you are in voice in one room at
   * a time (SPEC §4.14). Mute, Deafen and Leave are questions instead
   * (VOICE_CONTROL), so the window pressed can play their sound.
   */
  | { kind: "voice.join"; server: string; roomId: RoomId }
  /**
   * The push-to-talk key went down or up in this window, or (`away`) the
   * window lost focus and stopped hearing it: that lets go of only this
   * window's press, not one heard with another app in front (core/talkHold.ts).
   */
  | { kind: "voice.talk"; down: boolean; away?: boolean }
  /**
   * Settings turned push-to-talk on or off, or picked its key (`KeyboardEvent.code`):
   * it applies to the call you're in at once (#231), and the voice bar names the key.
   */
  | { kind: "voice.pushtotalk"; on: boolean; key: string }
  /**
   * Settings picked another microphone or speakers (`null` is the system
   * default): the call you're in carries on through them at once (#249).
   */
  | { kind: "voice.devices"; input: string | null; output: string | null }
  /**
   * Settings switched part of the microphone's clean-up on or off (#904,
   * #906): levelling, noise suppression or echo cancelling. The list window
   * tells the shell, and any microphone that's open follows from its next
   * frame.
   */
  | { kind: "voice.cleanup"; level: boolean; noise: boolean; echo: boolean }
  /**
   * How loud somebody in your voice plays for you, 0 to 2, from their chip
   * on a conversation's voice line (#747). Kept on this computer, never sent
   * to the server (SPEC §4.14); the list window runs voice, so it plays it.
   */
  | { kind: "voice.volume"; server: string; user: string; volume: number }
  /** Pop a tab out into a window of its own. On a board, the post open in it goes with its draft (`core/handoff.ts`). */
  | { kind: "popout"; server: string; roomId: RoomId }
  /** A conversation in its own window goes back beside the list, as a tab. */
  | { kind: "tabs"; server: string; roomId: RoomId }
  /** Show a conversation where conversations open (beside the list, or its own window), as the list would, at a message if one is named. */
  | { kind: "open"; server: string; roomId: RoomId; conversation: "room" | "dm"; messageId?: MessageId }
  /** Open Search or Media (their own windows, decision 15). */
  | { kind: "tool"; which: "search" | "media" }
  /** Settings changed what closing the list does: keep Linger in the tray, or quit. */
  | { kind: "tray"; on: boolean }
  /** Settings changed how conversations open: every window rearranges itself. */
  | { kind: "conversations"; mode: ConversationsMode }
  /** Open Settings (Ctrl+, in any window), on a section if one is named, and on one of your servers if one is (#719). */
  | { kind: "settings"; section?: string; server?: string }
  /** Sign out of a server on this computer. */
  | { kind: "signout"; server: string }
  /** You went away (with the message) or came back (null), from Settings: presence is the owner's. */
  | { kind: "away"; server: string; message: string | null }
  /** Add a server, from Settings: the list window shows its sign-in. */
  | { kind: "addserver" }
  /** Settings changed your servers' order or which are Quiet (Settings → Servers). */
  | { kind: "serverprefs"; order: string[]; quiet: string[] }
  /**
   * Settings saved a server's name or color: the list asks the server for
   * them now, rather than at its next hourly ask (#536).
   */
  | { kind: "serverinfo"; server: string }
  /**
   * Restart now (or Update, for a copy that needs a password) in Settings
   * (#772): the list installs it, since only it knows whether you're in voice
   * or sharing a screen; pressed then, it waits until you've left.
   */
  | { kind: "update" }
  /** Settings has just opened, and asks where a pressed update is (#1097): it may have been pressed before. */
  | { kind: "updatestep" };

/** The list window's own choices another window may ask it to make. */
export interface ListControls {
  /** Show the sign-in for another server, keeping the rest connected. */
  addServer(): void;
  /** Your servers' order and which are Quiet, as Settings last left them. */
  setPrefs(prefs: ServerPrefs): void;
  /** Ask a server for its name and color again: Settings has just saved them (#536). */
  serverInfo?(server: string): void;
  /** Whether closing the list keeps Linger in the tray (true) or quits it. */
  closeToTray?(on: boolean): void;
  /** The push-to-talk key picked in Settings, as a `KeyboardEvent.code`: the voice bar says to hold it. */
  talkKey?(code: string): void;
  /** Settings changed how conversations open: the tabs beside the list move into windows of their own. */
  conversations?(mode: ConversationsMode): void;
  /** Restart now or Update in Settings (#772): install the update, once nobody's in voice. */
  updateNow?(): void;
  /** Settings has just opened (#1097): say again where a pressed update is, or why it didn't happen. */
  updateWhere?(): void;
}

/**
 * How the owner opens windows: the desktop shell's commands in the app
 * (src-tauri/src/window.rs; only the owner may call them), fakes in tests.
 */
export interface WindowOpener {
  /**
   * Beside the list, in the list window: a tab for this conversation, or it
   * showing, at a message if one is named (#337); a preview, when a person
   * was opened from the list (#351); watching a share in its voice, by its
   * session, when Watch was pressed somewhere else (#746).
   */
  side(server: string, roomId: RoomId, messageId?: MessageId, preview?: boolean, watch?: string): void;
  /**
   * This conversation in a window of its own, or that window brought
   * forward, at a message if one is named, or watching a share in its voice
   * (#746).
   */
  conversation(server: string, roomId: RoomId, kind: "room" | "dm", messageId?: MessageId, watch?: string): void;
  /** The Settings window, on a section and one of your servers if they are named (#719). */
  settings(section?: string, server?: string): void;
  /** Search's or Media's window, or that window brought forward (decision 15). */
  tool(which: "search" | "media"): void;
}

/** The sign-ins, which only the owner holds (lib/session.ts). */
export interface Accounts {
  /** A fresh sign-in for a server, after a password change ended the old one. */
  reauthenticate(server: string, auth: AuthResponse): Promise<void>;
  signOut(server: string): Promise<void>;
}

/** What the owner can do once it is sharing. */
export interface Sharing {
  stop(): void;
  /**
   * Show a conversation: in the window it was popped out into, if it has one,
   * otherwise where conversations open (beside the list, or a window of its own).
   * `preview`: a person opened from the list, whose tab beside the list the
   * next person takes over until it's kept (#351). `watch`: a share in its
   * voice, by session, to watch there once it's showing (#746).
   */
  open(server: string, roomId: RoomId, messageId?: MessageId, how?: { preview?: boolean; watch?: string }): void;
  /**
   * An intent from the conversations beside the list: the same as any
   * window's, from the list window itself, without a trip through the shell.
   */
  local(intent: Intent): void;
  /**
   * Settings' questions, from Settings drawn in the list window itself
   * (the phone's one window, SPEC §4.15), without a trip through the shell:
   * the same answers a window of its own gets (NOTIFY, PASSWORD, LET_IN).
   */
  localNotify(question: NotifyQuestion): Promise<Outcome>;
  localPassword(question: PasswordQuestion): Promise<Outcome>;
  localLetIn(question: LetInQuestion): Promise<Outcome>;
  /**
   * The sign-ins changed (a server added, or signed back into after a
   * password change, which starts its presence afresh): put you back in the
   * room you're in.
   */
  signInsChanged(): void;
  /** The saved servers not reached yet changed (`ShareOptions.waiting`): every window hears the new list (#1040). */
  waitingChanged(): void;
  /**
   * The push-to-talk key, heard by the list window itself (`OWNER`) or by
   * the desktop shell with any app in front (`ANYWHERE`, #500): counted with
   * every other window's, so one press opens the microphone once.
   */
  talk(from: TalkFrom, edge: TalkEdge): void;
}

/** One field of the shared state into a message about it. */
function copyField<K extends keyof SharedLocal>(into: Partial<SharedLocal>, from: SharedLocal, key: K): void {
  into[key] = from[key];
}

/**
 * Where your voice seat is, if anywhere: at most one server has one. Voice
 * controls act on that server.
 */
function voiceServer(servers: Iterable<string>): string | null {
  for (const server of servers) if (serverState(server).myVoice !== null) return server;
  return null;
}

export interface SharedMessage {
  v: number;
  server: string;
  /** The fields that changed since the last message for this server; the rest are as they were. */
  shared: Partial<SharedLocal>;
}

/**
 * Start sharing. `sessions` is read on every question, so servers signed into
 * or out of later are handled without restarting.
 */
export interface ShareOptions {
  /** How windows open. Without one, nothing opens (tests that don't care). */
  opener?: WindowOpener;
  /** Where this computer keeps how conversations open. */
  store?: ModeStore | null;
  /** The sign-ins, for a password change and signing out. */
  accounts?: Accounts;
  /** Adding a server and your servers' order, which the list window shows. */
  list?: ListControls;
  /**
   * The saved servers not reached since Linger started (`lib/session.ts`),
   * read on every question: Settings lists them, and may sign out of them
   * (#1040).
   */
  waiting?: () => readonly string[];
}

/** An error from a request, as a sentence for the person. */
function inWords(error: unknown, fallback: string): string {
  return error instanceof ApiError || error instanceof TransportError ? error.message : fallback;
}

export async function shareAsOwner(
  bus: Bus,
  sessions: () => ReadonlyMap<string, AuthedApi>,
  { opener, store = null, accounts, list, waiting }: ShareOptions = {},
): Promise<Sharing> {
  // The servers not reached yet, numbered at each change (WAITING), under
  // this owner's own name.
  const waitingOwner = crypto.randomUUID();
  let waitingChanges = 0;
  const waitingNow = (): WaitingList => ({ owner: waitingOwner, n: waitingChanges, servers: [...(waiting?.() ?? [])] });
  // What Settings last chose for the microphone's clean-up (#904), told to
  // the shell as the owner starts: the shell begins with everything on, and
  // somebody who turned a part off must not be levelled until they open
  // Settings again.
  void voiceCleanUp(loadVoicePrefs().cleanUp).catch(() => undefined);
  const lend = async (api: AuthedApi, stale?: string): Promise<Lent> => {
    const current = await api.accessToken();
    if (stale === undefined || current.token !== stale) return current;
    return api.accessToken(true);
  };
  // A window that's opening gets each server's token on its own: renewed if
  // it's about to run out, but a server that isn't answering never holds up
  // the others, or the window. What it's lent then may be out of date, and it
  // asks for a new one (TOKEN) once it finds out.
  const lendOnOpen = async (api: AuthedApi): Promise<Lent> => {
    const held = api.heldToken();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<Lent>((settle) => {
      timer = setTimeout(() => settle(held), LEND_WAIT_MS);
    });
    try {
      return await Promise.race([lend(api).catch(() => held), waited]);
    } finally {
      clearTimeout(timer);
    }
  };

  // What each window shows, so presence puts you in the room of the window
  // you were last in (core/showing.ts), and nowhere once they have all gone.
  // Presence skips a room it already holds (lib/watchPresence.ts), so this
  // keeps no copy of its own: a copy went stale when a server's presence was
  // started afresh (signing back in after a password change).
  let showing: Showing = NOTHING_SHOWN;
  const place = () => {
    const room = presenceRoom(showing, new Set(sessions().keys()));
    if (room) setPresenceRoom(room.server, room.roomId);
    else for (const server of sessions().keys()) setPresenceRoom(server, null);
  };
  // The conversation you're looking at right now, so a message arriving in
  // it doesn't chime or pop a banner (lib/notify.ts). Only the owner notifies.
  let looked: string | null = null;
  const look = () => {
    const now = viewing(showing, new Set(sessions().keys()));
    const key = now ? `${now.server} ${now.roomId} ${now.post ?? ""}` : "";
    if (key === looked) return;
    looked = key;
    setViewing(now);
  };
  // Who is holding the push-to-talk key down right now: windows, and the
  // shell's watcher with any app in front (core/talkHold.ts, #500). Only a
  // change in whether anybody holds it reaches voice, so a press heard by a
  // window and the watcher both opens the microphone once. A window that
  // closes with it held (Ctrl+W, with Ctrl being the key) never says it let
  // go, so its going lets go of its press.
  let talkHolders: TalkHolders = NOBODY;
  const talk = (from: TalkFrom, edge: TalkEdge) => {
    const server = voiceServer(sessions().keys());
    const listening = server !== null && serverState(server).myVoice?.pushToTalk === true;
    const before = held(talkHolders);
    talkHolders = listening ? heard(talkHolders, from, edge) : NOBODY;
    if (server !== null && held(talkHolders) !== before) void setVoiceTalking(server, held(talkHolders)).catch(() => undefined);
  };

  const gone = (label: string) => {
    talk(label, "away");
    forgetWindow(label);
    showing = close(showing, label);
    place();
    look();
  };

  // A conversation's own window, if one shows it: anything showing it but the tabs beside the list.
  const ownWindow = (server: string, roomId: RoomId): boolean =>
    [...showing].some(([label, shown]) => label !== SIDE && shown.server === server && shown.roomId === roomId);
  const kindOf = (server: string, roomId: RoomId): "room" | "dm" | null => {
    const state = serverState(server);
    if (state.dms.some((dm) => dm.id === roomId)) return "dm";
    // A board opens as a room does, in a tab or a window of its own (SPEC §4.21).
    return state.rooms.some((room) => room.id === roomId) || state.boards.some((board) => board.id === roomId) ? "room" : null;
  };
  const inOwnWindow = (server: string, roomId: RoomId, messageId?: MessageId, known?: "room" | "dm", watch?: string) => {
    const kind = known ?? kindOf(server, roomId);
    if (kind !== null) opener?.conversation(server, roomId, kind, messageId, watch);
  };
  const open = (server: string, roomId: RoomId, messageId?: MessageId, known?: "room" | "dm", preview = false, watch?: string) => {
    if (loadMode(store) === "windows" || ownWindow(server, roomId)) inOwnWindow(server, roomId, messageId, known, watch);
    else opener?.side(server, roomId, messageId, preview, watch);
  };

  // What a window asked for: the same for any window, the tabs beside the
  // list included (`local`), which ask without going through the shell.
  const carryOut = (intent: Intent & Envelope) => {
    switch (intent.kind) {
      case "read": {
        const api = sessions().get(intent.server);
        if (api && intent.postId !== undefined) markPostRead(api, intent.roomId, intent.postId, intent.messageId);
        else if (api) markRead(api, intent.roomId, intent.messageId);
        return;
      }
      case "window":
        reportWindow(intent.from, { focused: intent.focused, input: intent.input });
        showing = intent.focused ? focus(showing, intent.from, Date.now()) : blur(showing, intent.from);
        place();
        look();
        return;
      case "room":
        if (!sessions().has(intent.server)) return;
        showing = show(showing, intent.from, intent.server, intent.roomId, intent.post ?? null);
        place();
        look();
        return;
      case "closing":
        gone(intent.from);
        return;
      case "popout":
        if (sessions().has(intent.server)) inOwnWindow(intent.server, intent.roomId);
        return;
      case "tabs":
        if (sessions().has(intent.server)) opener?.side(intent.server, intent.roomId);
        return;
      case "open": {
        // A DM made a moment ago may not have reached this window yet, so
        // the asking window says which kind it is. A message named (a
        // search hit, a media tile) is where the conversation opens.
        if (!sessions().has(intent.server)) return;
        const messageId = typeof intent.messageId === "string" ? intent.messageId : undefined;
        open(intent.server, intent.roomId, messageId, intent.conversation === "dm" ? "dm" : "room");
        return;
      }
      case "settings":
        opener?.settings(
          typeof intent.section === "string" ? intent.section : undefined,
          typeof intent.server === "string" && sessions().has(intent.server) ? intent.server : undefined,
        );
        return;
      case "tool":
        if (intent.which === "search" || intent.which === "media") opener?.tool(intent.which);
        return;
      case "tray":
        if (typeof intent.on === "boolean") list?.closeToTray?.(intent.on);
        return;
      case "away":
        if (sessions().has(intent.server)) setAway(intent.server, typeof intent.message === "string" ? intent.message : null);
        return;
      case "signout":
        // A server not reached yet can be signed out of too (#1040): that's
        // the only way to stop Linger trying one that has shut down.
        if (sessions().has(intent.server) || waitingNow().servers.includes(intent.server)) void accounts?.signOut(intent.server).catch(() => undefined);
        return;
      case "addserver":
        list?.addServer();
        return;
      case "serverprefs":
        list?.setPrefs(prefsFrom(intent));
        return;
      case "serverinfo":
        if (sessions().has(intent.server)) list?.serverInfo?.(intent.server);
        return;
      case "update":
        list?.updateNow?.();
        return;
      case "updatestep":
        list?.updateWhere?.();
        return;
      case "conversations": {
        if (!isMode(intent.mode)) return;
        saveMode(store, intent.mode);
        const message: ModeMessage = { v: PROTOCOL, mode: intent.mode };
        void bus.broadcast(MODE, message);
        list?.conversations?.(intent.mode);
        return;
      }
      case "voice.pushtotalk": {
        // Kept on this computer by Settings already; this is for the call
        // you're in, which only read it when you joined (#231).
        if (typeof intent.on !== "boolean" || typeof intent.key !== "string") return;
        list?.talkKey?.(intent.key);
        // Whoever held the key before doesn't hold it for the new setting.
        talkHolders = NOBODY;
        const server = voiceServer(sessions().keys());
        if (server !== null) void setVoicePushToTalk(server, intent.on).catch(() => undefined);
        return;
      }
      case "voice.devices": {
        // Saved on this computer by Settings already; this is for the call
        // you're in, which opened its devices when you joined (#249).
        const named = (value: unknown): value is string | null => value === null || typeof value === "string";
        if (!named(intent.input) || !named(intent.output)) return;
        if (voiceServer(sessions().keys()) === null) return;
        void voiceChooseDevices({ input: intent.input, output: intent.output }).catch(() => undefined);
        return;
      }
      case "voice.cleanup": {
        // Saved on this computer by Settings already; the shell is told
        // now, in a call or out of one: a voice message's microphone
        // follows it too (#904).
        if (typeof intent.level !== "boolean" || typeof intent.noise !== "boolean" || typeof intent.echo !== "boolean") return;
        void voiceCleanUp({ level: intent.level, noise: intent.noise, echo: intent.echo }).catch(() => undefined);
        return;
      }
      case "voice.volume":
        if (!sessions().has(intent.server) || typeof intent.user !== "string" || typeof intent.volume !== "number" || !Number.isFinite(intent.volume)) return;
        setVoiceVolumeOf(intent.server, intent.user, intent.volume);
        return;
      case "voice.join": {
        const api = sessions().get(intent.server);
        if (!api) return;
        // The devices and push-to-talk choice from Settings. A device
        // that can't be opened leaves you out of voice, and the list
        // window's voice bar says so.
        const prefs = loadVoicePrefs();
        void joinVoice(api, intent.roomId, prefs.devices, prefs.pushToTalk).catch(() => undefined);
        return;
      }
      case "voice.talk":
        // Push-to-talk only means something when it is on: the key opens
        // the microphone while held and closes it on release, without
        // muting you (#232). The store ignores it otherwise.
        talk(intent.from, intent.down === true ? "down" : intent.away === true ? "away" : "up");
        return;
    }
  };

  const notify = async ({ server, rule, on }: NotifyQuestion): Promise<Outcome> => {
    const api = sessions().get(server);
    if (!api) return { problem: "You're not signed in to that server any more." };
    try {
      await setNotifyRule(api, rule, on);
      return { problem: null };
    } catch (error) {
      return { problem: inWords(error, "Couldn't reach the server.") };
    }
  };
  // A password change ends every sign-in the account has (the server can't
  // tell who else had the old one), this one too. A server from #496 on hands
  // this one a fresh pair, and it carries on with it. An older one sends
  // nothing, so the owner signs straight back in with the new password rather
  // than leave every window to be signed out when its token runs out. The
  // passwords are never kept or logged.
  const password = async ({ server, current, next }: PasswordQuestion): Promise<Outcome> => {
    const api = sessions().get(server);
    const username = serverState(server).me?.username;
    if (!api || username === undefined) return { problem: "You're not signed in to that server any more." };
    try {
      if (await api.changePassword(passwordRequest(current, next))) return { problem: null };
    } catch (error) {
      return { problem: inWords(error, "Couldn't change your password.") };
    }
    try {
      const auth = await new PublicApi(server).login({ username, password: next });
      await accounts?.reauthenticate(server, auth);
      return { problem: null };
    } catch {
      return { problem: "Password changed. Sign out and back in with the new one." };
    }
  };

  const letIn = async ({ server, code, allow }: LetInQuestion): Promise<Outcome> => {
    const api = sessions().get(server);
    if (!api) return { problem: "You're not signed in to that server any more." };
    try {
      await api.answerDeviceLink(code, allow);
      return { problem: null };
    } catch (error) {
      return { problem: inWords(error, "Couldn't reach the server.") };
    }
  };

  const stops = await Promise.all([
    answer<SnapshotQuestion, SnapshotAnswer>(bus, SNAPSHOT, async ({ only }) => {
      const wanted = [...sessions()].filter(([server]) => only === undefined || server === only);
      return {
        servers: await Promise.all(
          wanted.map(async ([server, api]): Promise<ServerShare> => {
            // Read the state and its position together, before any await, so
            // they describe the same moment.
            const { state, position } = snapshotOf(server);
            return { server, state, position, lent: await lendOnOpen(api) };
          }),
        ),
        waiting: waitingNow(),
      };
    }),
    answer<NotifyQuestion, Outcome>(bus, NOTIFY, notify),
    answer<PasswordQuestion, Outcome>(bus, PASSWORD, password),
    answer<LetInQuestion, Outcome>(bus, LET_IN, letIn),
    answer<TokenQuestion, Lent>(bus, TOKEN, async ({ server, stale }) => {
      const api = sessions().get(server);
      if (!api) throw new Error(`not signed in to ${server}`);
      return lend(api, stale);
    }),
    bus.listen<Intent & Envelope>(INTENT, (intent) => {
      if (intent.v === PROTOCOL) carryOut(intent);
    }),
    // Mute, Deafen and Leave pressed in another window. The owner makes the
    // change, as it does for its own voice bar, but doesn't play the sound
    // that confirms it: it answers with the sound once the change has
    // really happened, and the window that was pressed plays it (#241).
    // That window has just been clicked, so its audio is awake; this one may
    // be hidden or behind, and on Linux its sound was heard seconds late. A
    // change that fails is answered with the problem, and makes no sound.
    answer<VoiceControlQuestion, VoiceControlAnswer>(bus, VOICE_CONTROL, async (question) => {
      const server = voiceServer(sessions().keys());
      if (server === null) return { cue: null };
      if (question.control === "leave") return { cue: await leaveVoice(server, false) };
      if (typeof question.on !== "boolean") throw new Error("say whether it's on or off");
      if (question.control === "mute") return { cue: await setVoiceMuted(server, question.on, false) };
      if (question.control === "deafen") return { cue: await setVoiceDeafened(server, question.on, false) };
      throw new Error("no such voice control");
    }),
    // A window that crashed or was closed by the desktop never said "closing".
    bus.listen<string>(CLOSED, (label) => {
      if (label !== OWNER) gone(label);
    }),
  ]);

  // The fields that change without a frame are the owner's to keep; every
  // other window is told each one that changes, and only those (#533).
  // Somebody starting or stopping talking sends your voice seat, not every
  // read position with it, and every window keeps the rest as it was. A
  // field is written out to compare only when it's a new object, so a change
  // anywhere else on any server costs nothing here.
  const sent = new Map<string, { fields: SharedLocal; words: Map<keyof SharedLocal, string | undefined> }>();
  const stopWatching = onStateChange(() => {
    // Out of voice, or push-to-talk off, nobody holds the key: a press that
    // was never let go (the key held as you left) can't open the next call.
    const server = voiceServer(sessions().keys());
    if (server === null || serverState(server).myVoice?.pushToTalk !== true) talkHolders = NOBODY;
    const signedIn = sessions();
    for (const server of sent.keys()) if (!signedIn.has(server)) sent.delete(server);
    for (const server of signedIn.keys()) {
      const fields = sharedLocalOf(server);
      const last = sent.get(server);
      const words = last?.words ?? new Map<keyof SharedLocal, string | undefined>();
      const shared: Partial<SharedLocal> = {};
      let changed = false;
      for (const key of SHARED_FIELDS) {
        if (last !== undefined && last.fields[key] === fields[key]) continue;
        const said = JSON.stringify(fields[key]);
        if (last !== undefined && words.get(key) === said) continue;
        words.set(key, said);
        copyField(shared, fields, key);
        changed = true;
      }
      sent.set(server, { fields, words });
      if (!changed) continue;
      const message: SharedMessage = { v: PROTOCOL, server, shared };
      void bus.broadcast(SHARED, message);
    }
  });

  return {
    stop() {
      stopWatching();
      for (const stop of stops) stop();
    },
    open: (server, roomId, messageId, how) => open(server, roomId, messageId, undefined, how?.preview === true, how?.watch),
    local: (intent) => carryOut({ ...intent, v: PROTOCOL, id: "", from: SIDE }),
    localNotify: notify,
    localPassword: password,
    localLetIn: letIn,
    signInsChanged: place,
    waitingChanged: () => {
      waitingChanges += 1;
      const message: WaitingMessage = { v: PROTOCOL, ...waitingNow() };
      void bus.broadcast(WAITING, message);
    },
    talk,
  };
}
