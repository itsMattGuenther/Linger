/**
 * The one thing in Linger allowed to interrupt you.
 *
 * SPEC §4.2 deletes the badge and replaces it with weight and a line in the
 * stream. The exception is a message that names you, one from somebody you
 * have explicitly asked to hear from, and, in the Buddy list client, a DM,
 * which is addressed to you just as a mention is (#291) — and that exception
 * is this file. Besides those, Linger says two things about itself
 * (`showNotice`): where it went, once ever, the first time its list is closed
 * (#400), and that your share has gone black, once a share
 * (`lib/screen/black.ts`, SPEC §4.20).
 *
 * Three rules shape it.
 *
 * **Nothing fires for something you are already looking at.** A notification
 * about a message on your screen, in the room you are reading, is noise.
 *
 * **Messages are batched per room.** A resume replays everything that happened
 * while the socket was down, which can be a burst; a burst must be one
 * notification, not thirty. The batch also means a conversation that mentions
 * you twice while you are making tea rings once.
 *
 * **No numbers, ever.** The notification names people and quotes the last
 * thing said. It never says how many messages are waiting, because that is the
 * badge wearing a different coat.
 *
 * Everything here is per server (T-412). Two servers can have a `#garage` each,
 * so a batch is keyed by both, and "the room you are looking at" is a server
 * and a room rather than a room on its own.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";

import type { MessageId } from "../generated/MessageId";
import type { RoomId } from "../generated/RoomId";
import type { ServerFrame } from "../generated/ServerFrame";
import type { GatewayState } from "./gateway";
import { postOf } from "./boards";
import { isLooking } from "./looking";
import { playSound } from "./sound";
import { plainText } from "./markdown";
import { notificationText, notifyReason } from "./notify-rules";
import { isQuietLine } from "./quietLines";

/**
 * How long a room's messages are collected before one notification goes out.
 * Long enough to swallow a resume's replay, short enough that a message
 * arriving while you are away from the desk still feels prompt.
 */
const BATCH_MS = 1_200;

/** Which server's room is on screen, and on a board the post open in it. Set by the frame that is drawing it. */
let viewing: { server: string; roomId: RoomId; post?: MessageId } | null = null;

/** Tell the notifier which room you are looking at, if any. */
export function setViewing(at: { server: string; roomId: RoomId; post?: MessageId } | null): void {
  viewing = at;
}

/** Servers set to Quiet (the Buddy list client): no chimes from them. */
let quietServers: ReadonlySet<string> = new Set();

/**
 * Quiet a set of servers (docs/design/buddy-list.md, "Several servers"): their
 * messages make no sound. A mention still gets its banner, and knocks still get
 * through, because they are somebody asking for you rather than a room being
 * busy.
 */
export function setQuietServers(servers: ReadonlySet<string>): void {
  quietServers = servers;
}

/**
 * DM alerts (#291): whether a DM gets a banner and asks the desktop to point
 * at Linger (the taskbar button flashes until you look). Asked on every DM,
 * so a change in Settings counts at once. Until the app sets it, a DM
 * alerts nothing.
 */
let dmAlerts: (() => boolean) | null = null;

export function setDmAlerts(on: (() => boolean) | null): void {
  dmAlerts = on;
}

/**
 * The phone app's page raises no notifications of its own (SPEC §4.15): no
 * banner and nothing asking for attention. Its in-app sounds still play, as
 * they would on a computer. A phone's notifications come from its servers,
 * through Apple or Google, only once somebody turns them on (#830,
 * `lib/push.ts`), and none while Linger is on screen. Set once, at startup
 * (`next/main.tsx`).
 */
let noNotifications = false;

export function setNoNotifications(on: boolean): void {
  noNotifications = on;
}

/**
 * Ask the desktop shell to point at the window a DM would show in. The shell
 * asks for nothing while any Linger window has the focus, and the OS stops
 * the flash once the window is used (`src-tauri/src/window.rs`).
 */
function askForAttention(server: string, room: RoomId): void {
  if (!isTauri() || noNotifications) return;
  void invoke("next_request_attention", { server, room }).catch(() => undefined);
}

interface Batch {
  server: string;
  roomId: RoomId;
  /** The latest message in it: where clicking the banner lands (decision 20). */
  messageId: MessageId;
  slug: string;
  /** On a board, the post in words, "“WoW dungeon guides”", or the board's name when its title isn't held. */
  place?: string;
  /** Distinct, in the order they first spoke. */
  names: string[];
  /** The most recent thing said, as plain words. */
  excerpt: string;
  /** A DM: its banner is titled by who wrote, with no room. */
  dm: boolean;
}

/** Keyed by server and room, because a room id only means anything next to
 *  the server it came from. */
const batches = new Map<string, Batch>();
let flushIn: number | null = null;

function batchKey(server: string, roomId: RoomId): string {
  return `${server}\u0000${roomId}`;
}

/**
 * Look at one frame and decide whether it is worth saying something about.
 *
 * Takes the snapshot rather than reading the store, so the decision is made
 * against the state that includes this very frame and nothing later.
 */
export function considerFrame(
  server: string,
  frame: ServerFrame,
  snapshot: GatewayState,
  replayed = false,
): void {
  if (frame.op !== "message.create") return;
  const me = snapshot.me;
  if (me === null) return;

  const message = frame.d;
  if (message.author_id === me.id || message.deleted_at !== null) return;
  // A line nobody typed calls nobody: no chime, no banner, no taskbar (#464,
  // #473). In a DM, somebody joining its voice would otherwise ring like a
  // message, which is exactly the ringing SPEC §4.14 rules out.
  if (isQuietLine(message)) return;
  // Nor does a new poll (#474): it makes the room bold, as anything said there
  // does, and that's all. A poll that chimed would be a way to ring everybody.
  if (message.poll != null) return;
  // Somebody you blocked never makes a sound or a banner (PROTOCOL §5).
  if (snapshot.blocked.includes(message.author_id)) return;
  // You are looking right at it. `isLooking` is the same clock the
  // read-marker uses: the window has your attention, not merely a room
  // selected on a second monitor.
  // On a board that's the post: its list, or another post, doesn't show it
  // (SPEC §4.21), so somebody naming you there still says so.
  const inPost = postOf(message);
  if (viewing?.server === server && viewing.roomId === message.room_id && (inPost === null || viewing.post === inPost) && isLooking()) return;

  const dm = snapshot.dms.some((room) => room.id === message.room_id);
  // Sound switches are independent of desktop-banner rules and permission.
  if (!replayed && !quietServers.has(server)) void playSound(dm ? "dm" : "room");
  // A DM is for you, so with DM alerts on it gets a banner of its own and the
  // taskbar points at Linger. Like a mention, a Quiet server lets it through.
  const dmAlert = dm && (dmAlerts?.() ?? false);
  if (dmAlert) askForAttention(server, message.room_id);
  if (!dmAlert && notifyReason(message, me, snapshot.notifyRules) === null) return;

  const slug = snapshot.rooms.find((room) => room.id === message.room_id)?.slug ?? "a room";
  const name =
    snapshot.users.find((person) => person.id === message.author_id)?.display_name ?? "someone";
  // On a board it names the post (SPEC §4.21): the opening's own title, or
  // the post's as this window holds it, or else the board's name. A post
  // somebody you blocked started is named by its board alone, as a link's
  // card names it: its title is their words (PROTOCOL §4, "Block").
  const post = inPost;
  const board = post === null ? undefined : snapshot.boards.find((one) => one.id === message.room_id);
  const known = post === null ? undefined : (snapshot.postHeld[post] ?? snapshot.posts[message.room_id]?.rows.find((row) => row.id === post));
  const theirs = known !== undefined && snapshot.blocked.includes(known.author_id);
  const title = post === null || theirs ? undefined : (message.title ?? known?.title);
  const place = board === undefined ? undefined : title ? `“${title}”` : board.name;

  // A board's batches are each post's, so one banner names one post.
  const key = batchKey(server, post === null ? message.room_id : `${message.room_id}>${post}`);
  const held = batches.get(key);
  if (held === undefined) {
    batches.set(key, { server, roomId: message.room_id, messageId: message.id, slug, place, names: [name], excerpt: plainText(message.body), dm });
  } else {
    if (!held.names.includes(name)) held.names.push(name);
    held.excerpt = plainText(message.body);
    held.messageId = message.id;
  }
  if (flushIn === null) flushIn = window.setTimeout(flush, BATCH_MS);
}

function flush(): void {
  flushIn = null;
  const pending = [...batches.values()];
  batches.clear();
  for (const batch of pending) {
    const { title, body } = notificationText(batch.slug, batch.names, batch.excerpt, batch.dm, batch.place);
    void show(title, body, { server: batch.server, room: batch.roomId, message: batch.messageId });
  }
}

/**
 * Asked for once and remembered. `null` means we have not asked yet.
 *
 * A refusal is final and silent: somebody who turned notifications off at the
 * OS level has already said what they want, and asking again every time
 * somebody says their name would be exactly the pestering this app exists to
 * not do.
 */
let allowed: boolean | null = null;

/**
 * Where a banner leads. The desktop shell hands it back to the list window
 * when the banner is clicked (`src-tauri/src/notifications.rs`), which opens
 * the conversation at the message (decision 20).
 */
export interface BannerTarget {
  server: string;
  room: RoomId;
  message: MessageId;
}

/**
 * A banner about Linger itself rather than a message (#400): no conversation
 * behind it, so clicking it does what the desktop does by default. Same
 * permission and the same silence as the rest.
 */
export function showNotice(title: string, body: string): Promise<void> {
  return show(title, body, null);
}

async function show(title: string, body: string, open: BannerTarget | null): Promise<void> {
  if (!isTauri() || noNotifications) return;
  try {
    if (allowed === null) {
      allowed = (await isPermissionGranted()) || (await requestPermission()) === "granted";
    }
    if (!allowed) return;
    await invoke("show_notification", { title, body, open });
  } catch {
    // No notification daemon, a sandbox with no portal, a headless session.
    // The stream still shows the message; there is nothing to tell anyone.
  }
}

/** Drop everything pending. Used when the app goes away. */
export function resetNotifications(): void {
  if (flushIn !== null) window.clearTimeout(flushIn);
  flushIn = null;
  batches.clear();
  viewing = null;
}

/**
 * Drop what one server was about to say. Signing out of a server should not
 * fire a notification about it a second later, and the other servers' pending
 * batches have nothing to do with it.
 */
export function forgetNotifications(server: string): void {
  for (const key of [...batches.keys()]) {
    if (key.startsWith(`${server}\u0000`)) batches.delete(key);
  }
  if (viewing?.server === server) viewing = null;
}
