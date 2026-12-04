/**
 * Which conversation you are "in", when more than one window can show one
 * (docs/design/architecture.md, "Windows and their roles"). Presence puts you
 * in one room at a time (SPEC §4.3), so the owner keeps what every window
 * shows and picks the one in the window you were last in. Pure, so every case
 * is tested without windows.
 */
import type { MessageId } from "../../generated/MessageId";
import type { RoomId } from "../../generated/RoomId";

export interface Shown {
  server: string | null;
  roomId: RoomId | null;
  /** On a board, the post open in it (SPEC §4.21); left out for its list, New post, or a room. */
  post?: MessageId;
  /** When this window last gained focus; 0 if it never has. */
  focusedAt: number;
  /** It has focus right now. */
  focused: boolean;
}

/** What each window shows, by window label. */
export type Showing = ReadonlyMap<string, Shown>;

export const NOTHING_SHOWN: Showing = new Map();

/** A window now shows this conversation, or none: on a board, maybe one post in it. */
export function show(showing: Showing, label: string, server: string, roomId: RoomId | null, post: MessageId | null = null): Showing {
  const held = showing.get(label);
  return new Map(showing).set(label, { server, roomId, ...(post === null ? {} : { post }), focusedAt: held?.focusedAt ?? 0, focused: held?.focused ?? false });
}

/** A window gained focus. */
export function focus(showing: Showing, label: string, at: number): Showing {
  const held = showing.get(label);
  return new Map(showing).set(label, { server: held?.server ?? null, roomId: held?.roomId ?? null, ...(held?.post === undefined ? {} : { post: held.post }), focusedAt: at, focused: true });
}

/** A window lost focus. It still counts as the one you were last in. */
export function blur(showing: Showing, label: string): Showing {
  const held = showing.get(label);
  if (!held || !held.focused) return showing;
  return new Map(showing).set(label, { ...held, focused: false });
}

/**
 * The conversation you're looking at right now: the one in the window that
 * has focus, or none (the list has it, or nothing of Linger's does). The
 * notifier stays quiet for it (lib/notify.ts, `setViewing`).
 */
export function viewing(showing: Showing, servers: ReadonlySet<string>): { server: string; roomId: RoomId; post?: MessageId } | null {
  for (const { server, roomId, post, focused } of showing.values()) {
    if (focused && server !== null && roomId !== null && servers.has(server)) return { server, roomId, ...(post === undefined ? {} : { post }) };
  }
  return null;
}

/** A window closed: it shows nothing any more. */
export function close(showing: Showing, label: string): Showing {
  if (!showing.has(label)) return showing;
  const next = new Map(showing);
  next.delete(label);
  return next;
}

/**
 * The room you are in: the one shown in the window you were most recently
 * in, among those showing a room on a server you're signed in to, or null.
 * One room anywhere, across servers (lib/watchPresence, `setPresenceRoom`).
 */
export function presenceRoom(showing: Showing, servers: ReadonlySet<string>): { server: string; roomId: RoomId } | null {
  let best: { server: string; roomId: RoomId; focusedAt: number } | null = null;
  for (const { server, roomId, focusedAt } of showing.values()) {
    if (server === null || roomId === null || !servers.has(server)) continue;
    if (best === null || focusedAt > best.focusedAt) best = { server, roomId, focusedAt };
  }
  return best && { server: best.server, roomId: best.roomId };
}
