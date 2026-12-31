/**
 * What the chat window shows about each open conversation, read from a
 * server's store: the tab, the header, who's typing, who's in voice, and
 * where the conversation opens. Pure, so the window's wiring
 * (app/chat/ChatWindow.tsx) only joins these to the views.
 */
import type { MessageId } from "../../../generated/MessageId";
import type { PresenceState } from "../../../generated/PresenceState";
import type { Room } from "../../../generated/Room";
import type { RoomId } from "../../../generated/RoomId";
import type { User } from "../../../generated/User";
import { markedName, placeWords } from "../../../lib/boards";
import { dmLabel, peopleIn } from "../../../lib/dm";
import { type GatewayState, hasNewActivity, typistsIn, voicePeersIn } from "../../../lib/gateway";
import { occupantsOf } from "../../../lib/occupancy";
import { keyOf, type TabKey } from "../tabs";
import { boardIn } from "./board";

/**
 * A room, a board or a DM you can see on this server, or null if there's
 * none by that id. An archived board too: it can still be read, and a hit
 * or a link leads into it (SPEC §4.21). An archived room can't.
 */
export function conversationIn(state: GatewayState, roomId: RoomId): Room | null {
  return state.rooms.find((room) => room.id === roomId && room.archived_at === null) ?? boardIn(state, roomId) ?? state.dms.find((dm) => dm.id === roomId) ?? null;
}

/** Where somebody is, as the list shows it: no entry means not connected. */
export function presenceOf(state: GatewayState, userId: string): PresenceState {
  return state.presence.find((entry) => entry.user_id === userId)?.state ?? "offline";
}

/** Who else is in a DM, with where they are. */
export function dmPeople(state: GatewayState, dm: Room): { user: User; state: PresenceState }[] {
  return peopleIn(dm, state.users, state.me?.id ?? null).map((user) => ({ user, state: presenceOf(state, user.id) }));
}

export interface TabModel {
  id: string;
  /** A room's name (the # is drawn), a board's, or who's in a DM. */
  title: string;
  /** "#general", "guides, a board", or "DM with Jules". */
  label: string;
  /** A room leads with its #, a board with its book; a DM with one other person leads with their marker. */
  lead: { kind: "room" } | { kind: "board" } | { kind: "person"; user: User; state: PresenceState } | null;
  /** Something new arrived and this tab isn't showing: bold, never a count. */
  fresh: boolean;
  /** That, in a DM, which is addressed to you: the tab is lit as well (#291). */
  lit: boolean;
  voice: "mine" | "others" | null;
  speaking: boolean;
}

/**
 * One tab. `talking` is who is talking right now; only your own voice room
 * is heard, so only its tab can light up.
 */
export function tabModel(tab: TabKey, state: GatewayState, showing: boolean, talking: ReadonlySet<string>): TabModel | null {
  const room = conversationIn(state, tab.roomId);
  if (room === null) return null;
  const inVoice = voicePeersIn(state, room.id).map((peer) => peer.user_id);
  const mine = state.myVoice?.roomId === room.id;
  const dm = room.kind === "dm";
  const others = dm ? dmPeople(state, room) : [];
  const [only] = others;
  const title = dm ? dmLabel(room, state.users, state.me?.id ?? null, new Set(state.deletedUsers)) : markedName(room);
  // A group somebody left is a group however few are left in it (#565): no lead.
  const single = others.length === 1 && only && room.someone_left !== true ? only : null;
  const board = room.kind === "board";
  return {
    id: keyOf(tab),
    title,
    label: dm ? `DM with ${title}` : board ? `${room.name}, a board` : placeWords(room),
    lead: board ? { kind: "board" } : !dm ? { kind: "room" } : single ? { kind: "person", user: single.user, state: single.state } : null,
    fresh: !showing && hasNewActivity(state, room.id),
    lit: dm && !showing && hasNewActivity(state, room.id),
    voice: mine ? "mine" : inVoice.length > 0 ? "others" : null,
    speaking: inVoice.some((id) => talking.has(id)),
  };
}

/** Who a room's header shows as in it, its voice included (#420): people, never a count of them. */
export function peopleInRoom(state: GatewayState, roomId: RoomId): User[] {
  return occupantsOf(roomId, state.occupancy, state.presence, state.users, voicePeersIn(state, roomId));
}

/** Who is writing here right now, not you (`typistsIn` leaves you out). */
export function typingIn(state: GatewayState, roomId: RoomId, now: number): User[] {
  const byId = new Map(state.users.map((user) => [user.id, user]));
  return typistsIn(state, roomId, now).flatMap((id) => byId.get(id) ?? []);
}

/**
 * Who is in voice here, by user id, in the server's order. Each person once:
 * the server's list has a seat per connection, so somebody on two computers
 * is in it twice (#451), and the strip draws people.
 */
export function voiceHere(state: GatewayState, roomId: RoomId): string[] {
  return [...new Set(voicePeersIn(state, roomId).map((peer) => peer.user_id))];
}

/**
 * How loud each person in your voice plays for you, by user id (VOICE-10),
 * for their chips on the conversation's voice line (#747). Empty anywhere
 * but the room you're in voice in: there's nobody to set a volume for until
 * you join. Somebody on two computers plays as loud on both; the first seat
 * speaks for them, as in the voice bar (core/voice.ts).
 */
export function volumesHere(state: GatewayState, roomId: RoomId): ReadonlyMap<string, number> {
  const levels = new Map<string, number>();
  const mine = state.myVoice;
  if (!mine || mine.roomId !== roomId) return levels;
  for (const peer of voicePeersIn(state, roomId)) {
    if (peer.user_id === state.me?.id || levels.has(peer.user_id)) continue;
    levels.set(peer.user_id, mine.volumes[peer.session_id] ?? 1);
  }
  return levels;
}

/**
 * Where a conversation opens (SPEC §4.2): on the "you left off here" line
 * when something arrived since you last read it, otherwise at the newest
 * message. Decided once per visit, after the read positions have arrived.
 * Your DM with yourself always opens at the newest (§4.13, #1129): you wrote
 * all of it, and a place on this device can be far behind another's.
 */
export function openingAt(state: GatewayState, roomId: RoomId): MessageId | null {
  if (state.dms.some((dm) => dm.id === roomId && dm.yourself === true)) return null;
  const marker = state.read[roomId];
  const newest = state.newest[roomId];
  return marker !== undefined && newest !== undefined && newest > marker ? marker : null;
}

/**
 * Who in voice in a conversation has their microphone off, as their clients
 * share it (VOICE-6), by user id; you, from your own controls when you're in
 * voice there. Anyone not listed is on, or doesn't share it.
 */
export function micsHere(state: GatewayState, roomId: RoomId): ReadonlyMap<string, "muted" | "deafened"> {
  const off = new Map<string, "muted" | "deafened">();
  for (const peer of voicePeersIn(state, roomId)) {
    const controls = peer.controls;
    if (!controls || off.has(peer.user_id)) continue;
    if (controls.deafened) off.set(peer.user_id, "deafened");
    else if (controls.muted) off.set(peer.user_id, "muted");
  }
  const mine = state.myVoice;
  const meId = state.me?.id;
  if (mine && meId && mine.roomId === roomId) {
    if (mine.deafened) off.set(meId, "deafened");
    else if (mine.muted) off.set(meId, "muted");
    else off.delete(meId);
  }
  return off;
}
