/**
 * What the buddy list shows for one server, worked out from the store and
 * nothing else (docs/design/buddy-list.md, "The buddy list"). Pure, so the
 * list window draws it and the tests check it without either knowing about
 * the other.
 *
 * The order of the list is fixed by the design: you, then the rooms (the
 * activity view) with your group DMs after them, then everyone on the server.
 * People are not grouped by room; where somebody is goes on their row as a
 * small note. A one-to-one DM has no row of its own: it lives on its person
 * (#351), because the list holds places and people, and a DM with Jules is
 * Jules.
 */
import type { PresenceState } from "../../generated/PresenceState";
import type { MessageId } from "../../generated/MessageId";
import type { Room } from "../../generated/Room";
import type { RoomId } from "../../generated/RoomId";
import type { User } from "../../generated/User";
import { canLeave, dmLabel, lastOneIn, orderDms, others, peopleIn } from "../../lib/dm";
import { type GatewayState, hasNewActivity, voicePeersIn } from "../../lib/gateway";
import { sharingPeople } from "./screens";
import { occupantsOf } from "../../lib/occupancy";
import { placeWords } from "../../lib/boards";
import { buildRoster, type RosterEntry, shortAgo, shownState, voiceRoomsOf } from "../../lib/roster";

export interface ListModel {
  /** You, as the list's top card. Null until the server has said who you are. */
  me: MeCard | null;
  rooms: RoomRow[];
  /**
   * Group DMs, drawn with the rooms: a group DM is a small private room
   * (#351). A DM with one person the server no longer lists stays here too,
   * named as it was, since it has no person's row to live on.
   */
  groups: DmRow[];
  /**
   * Every DM you're in, by who is in it, so the picker opens the one you have
   * (SPEC §4.13), and whether somebody has left it, when it never will (#565).
   */
  dmMembers: { id: RoomId; member_ids: string[]; someone_left?: boolean }[];
  people: PeopleGroups;
}

/**
 * You, as a friend's list shows you: the same note ("in #general",
 * "around") and second line as anybody's row. The list draws it as its top
 * card, which opens your own card (#271), and among People too where the
 * server takes a DM with yourself (#1129).
 */
export type MeCard = PersonRow;

export interface RoomRow {
  id: RoomId;
  name: string;
  /** A board (SPEC §4.21): its book where a room has its #, and no voice. */
  board?: boolean;
  /** Something arrived you have not read. Drawn as weight, never as a number. */
  fresh: boolean;
  /** Who is in the room, by name. */
  people: User[];
  /** Somebody has a microphone on in this room. */
  voice: boolean;
  /** Somebody in this room's voice is sharing their screen (#360). */
  screen: boolean;
}

export interface DmRow {
  id: RoomId;
  /** Named by who else is in it (SPEC §4.13). */
  label: string;
  /** Everyone in it but you, with where they are, for the markers. */
  people: Present[];
  /** Everyone in it, you included, as the server lists them: the DM's identity (SPEC §4.13). */
  memberIds: string[];
  fresh: boolean;
  /** You can leave it (#565): a group, never a one-to-one DM. */
  leavable: boolean;
  /** Nobody else is in it any more, so leaving deletes it. */
  last: boolean;
}

/** A person and their presence, which is all a marker needs. */
export interface Present {
  user: User;
  state: PresenceState;
}

export interface PersonRow {
  user: User;
  state: PresenceState;
  /** The small note on the right: "in #general", "around", "last here 2d". */
  note: string;
  /** The second line: the away message when there is one, else the status line. */
  line: string | null;
  inVoice: boolean;
  /** They're sharing their screen, in voice somewhere you can see (#360). */
  sharing: boolean;
  /** Your one-to-one DM with them, when you have one: it lives on their row (#351). */
  dm: RoomId | null;
  /** They've written there and you haven't read it: the row is lit (#291, #351). */
  fresh: boolean;
  /**
   * You talk to them: they've written to you, or your DM has anything in it
   * at all. On a big server these come first and everyone else folds (#197).
   */
  talked: boolean;
}

/**
 * Everyone, you included where the server takes a DM with yourself (#1129),
 * here first, then away, then offline (folded by default).
 * In each, the people you're talking to come first (#351): whoever wrote to
 * you, then whoever you've talked with most recently, then everyone else in
 * the roster's order.
 */
export interface PeopleGroups {
  here: PersonRow[];
  away: PersonRow[];
  offline: PersonRow[];
}

export function listModel(state: GatewayState, now: number): ListModel {
  const meId = state.me?.id ?? null;
  const users = state.users;
  const gone = new Set(state.deletedUsers);

  // A board sits among the rooms, in the order the host gives them (SPEC §4.21).
  const rooms = [...state.rooms, ...state.boards]
    .filter((room) => room.archived_at === null)
    .sort((a, b) => a.position - b.position)
    .map(
      (room): RoomRow => ({
        id: room.id,
        name: room.name,
        board: room.kind === "board",
        fresh: hasNewActivity(state, room.id),
        people: occupantsOf(room.id, state.occupancy, state.presence, users, voicePeersIn(state, room.id)),
        voice: voicePeersIn(state, room.id).length > 0,
        screen: voicePeersIn(state, room.id).some((peer) => peer.screen),
      }),
    );

  const presenceOf = new Map(state.presence.map((entry) => [entry.user_id, entry.state]));
  // In a room's voice is in that room (#420), wherever they're drawn.
  const voiceRooms = voiceRoomsOf(state.voice, state.rooms);
  // No entry means the server isn't tracking them, and it tracks only
  // connected clients: absent is offline (the same rule as the roster).
  const stateOf = (id: string): PresenceState => shownState(presenceOf.get(id) ?? "offline", voiceRooms.has(id));

  const { byPerson: oneToOne, groups: groupDms } = dmsByPerson(state);
  const groups = orderDms(groupDms, (room: Room) => hasNewActivity(state, room.id), state.newest).map(
    (room): DmRow => ({
      id: room.id,
      label: dmLabel(room, users, meId, gone),
      people: peopleIn(room, users, meId).map((user) => ({ user, state: stateOf(user.id) })),
      memberIds: room.member_ids ?? [],
      fresh: hasNewActivity(state, room.id),
      leavable: canLeave(room),
      last: lastOneIn(room, meId),
    }),
  );
  const talkedAt = (room: Room | undefined): MessageId | null => talkedIn(state, room);

  const inVoice = new Set(Object.values(state.voice).flatMap((peers) => peers.map((peer) => peer.user_id)));
  const roster = buildRoster({
    users,
    presence: state.presence,
    // Being in a board is being in it, as in a room (SPEC §4.21).
    rooms: [...state.rooms, ...state.boards],
    meId,
    offlineAt: state.offlineAt,
    now,
    inVoice,
    voiceRooms,
  });

  const sharing = sharingPeople(state);
  const people: PeopleGroups = { here: [], away: [], offline: [] };
  let me: MeCard | null = null;
  for (const entry of roster) {
    const dm = oneToOne.get(entry.user.id);
    const row: PersonRow = {
      user: entry.user,
      state: entry.state,
      note: noteFor(entry, now),
      line: entry.awayMessage ?? entry.user.status?.line ?? null,
      inVoice: entry.inVoice,
      sharing: sharing.has(entry.user.id),
      dm: dm?.id ?? null,
      fresh: dm !== undefined && hasNewActivity(state, dm.id),
      talked: dm !== undefined && (hasNewActivity(state, dm.id) || talkedAt(dm) !== null),
    };
    if (entry.isMe) {
      me = row;
      if (!state.selfDm) continue;
    }
    if (entry.state === "away") people.away.push(row);
    else if (entry.state === "offline") people.offline.push(row);
    else people.here.push(row);
  }

  const talking = (rows: PersonRow[]) => talkingFirst(rows, (row) => talkedAt(oneToOne.get(row.user.id)));
  return {
    me,
    rooms,
    groups,
    dmMembers: state.dms.map((room) => ({ id: room.id, member_ids: room.member_ids ?? [], someone_left: room.someone_left })),
    people: { here: talking(people.here), away: talking(people.away), offline: talking(people.offline) },
  };
}

/**
 * The model, with every row that reads the same as last time kept as the very
 * same object, and every list whose rows all are (#533). The model is made
 * afresh from the whole server's state at every change there, and the list
 * draws a row again only when its row is a different object: so one person
 * coming online draws their row, not everybody's.
 */
export function keepSame(before: ListModel | null, next: ListModel): ListModel {
  if (before === null) return next;
  const me = before.me !== null && next.me !== null && samePerson(before.me, next.me) ? before.me : next.me;
  const was = [before.people.here, before.people.away, before.people.offline];
  const people: PeopleGroups = {
    here: keepRows(was, next.people.here, samePerson),
    away: keepRows(was, next.people.away, samePerson),
    offline: keepRows(was, next.people.offline, samePerson),
  };
  return {
    me,
    rooms: keepRows([before.rooms], next.rooms, sameRoom),
    groups: keepRows([before.groups], next.groups, sameGroup),
    dmMembers: next.dmMembers,
    people:
      people.here === before.people.here && people.away === before.people.away && people.offline === before.people.offline ? before.people : people,
  };
}

/**
 * `next`, with each row equal to one of `before`'s (looked for by id, in any
 * of its lists: a person moves from Here to Away) swapped for that one, and
 * `before`'s own list back when it's the same rows in the same order.
 */
function keepRows<T extends { id: string } | PersonRow>(before: readonly T[][], next: T[], same: (a: T, b: T) => boolean): T[] {
  const held = new Map<string, T>();
  for (const rows of before) for (const row of rows) held.set(rowId(row), row);
  const kept = next.map((row) => {
    const old = held.get(rowId(row));
    return old !== undefined && same(old, row) ? old : row;
  });
  for (const rows of before) {
    if (rows.length === kept.length && rows.every((row, at) => row === kept[at])) return rows;
  }
  return kept;
}

function rowId(row: { id: string } | PersonRow): string {
  return "user" in row ? row.user.id : row.id;
}

function samePerson(a: PersonRow, b: PersonRow): boolean {
  return (
    a.user === b.user &&
    a.state === b.state &&
    a.note === b.note &&
    a.line === b.line &&
    a.inVoice === b.inVoice &&
    a.sharing === b.sharing &&
    a.dm === b.dm &&
    a.fresh === b.fresh &&
    a.talked === b.talked
  );
}

function sameRoom(a: RoomRow, b: RoomRow): boolean {
  return a.name === b.name && a.board === b.board && a.fresh === b.fresh && a.voice === b.voice && a.screen === b.screen && sameItems(a.people, b.people);
}

function sameGroup(a: DmRow, b: DmRow): boolean {
  return (
    a.label === b.label &&
    a.fresh === b.fresh &&
    a.leavable === b.leavable &&
    a.last === b.last &&
    sameItems(a.memberIds, b.memberIds) &&
    a.people.length === b.people.length &&
    a.people.every((one, at) => one.user === b.people[at]?.user && one.state === b.people[at]?.state)
  );
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((one, at) => one === b[at]);
}

/**
 * One group of people with the ones you're talking to first (#351): whoever
 * wrote something you haven't read, then whoever you've talked with, newest
 * first, then everyone else in the order they came. So on a big server the
 * people you DM stay at the top instead of sinking among everybody else.
 * No count and no ordering by how much is unread (SPEC §4.2): a person has
 * something new or not.
 */
export function talkingFirst(rows: readonly PersonRow[], talkedAt: (row: PersonRow) => string | null): PersonRow[] {
  return byTalking(rows, (row) => row.fresh, talkedAt);
}

/**
 * People by user id, the ones you're talking to first, by the same rule as
 * the list (#351): whoever wrote something you haven't read, then whoever
 * you've talked with, newest first, then everyone else in the order given.
 * For a voice room you aren't in (#197), where who's talking isn't known:
 * the people you talk to are the ones worth showing.
 */
export function talkingFirstIds(state: GatewayState, ids: readonly string[]): string[] {
  const { byPerson } = dmsByPerson(state);
  return byTalking(
    ids,
    (id) => {
      const room = byPerson.get(id);
      return room !== undefined && hasNewActivity(state, room.id);
    },
    (id) => talkedIn(state, byPerson.get(id)),
  );
}

/** The order behind both: something new first, then talked with (newest first), then the rest as they came. */
function byTalking<T>(items: readonly T[], fresh: (item: T) => boolean, talkedAt: (item: T) => string | null): T[] {
  const rank = (item: T) => (fresh(item) ? 0 : talkedAt(item) !== null ? 1 : 2);
  return [...items].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const at = talkedAt(a);
    const bt = talkedAt(b);
    if (at === null || bt === null || at === bt) return 0;
    return at < bt ? 1 : -1;
  });
}

/**
 * Your DMs: a DM with exactly one other person the server lists is that
 * person's; every other DM is a group, drawn with the rooms (#351). So is a
 * group somebody has left, even down to the two of you (#565): it isn't your
 * DM with them, and never takes their row.
 */
function dmsByPerson(state: GatewayState): { byPerson: Map<string, Room>; groups: Room[] } {
  const meId = state.me?.id ?? null;
  const listed = new Set(state.users.map((user) => user.id));
  const byPerson = new Map<string, Room>();
  const groups: Room[] = [];
  for (const room of state.dms) {
    const [other, ...rest] = others(room, meId);
    if (other !== undefined && rest.length === 0 && listed.has(other) && !byPerson.has(other) && room.someone_left !== true) byPerson.set(other, room);
    else groups.push(room);
  }
  return { byPerson, groups };
}

/**
 * When you last talked in a DM, by its newest message either way; nothing
 * said yet is not talking. Ids are UUIDv7, so comparing them compares times
 * (lib/dm).
 */
function talkedIn(state: GatewayState, room: Room | undefined): MessageId | null {
  return room === undefined ? null : (state.newest[room.id] ?? room.last_message_id ?? null);
}

/** A DM you're in has something you haven't read, on a person's row or a group's. */
export function anyDmFresh(model: ListModel): boolean {
  const { here, away, offline } = model.people;
  return model.groups.some((group) => group.fresh) || [...here, ...away, ...offline].some((row) => row.fresh);
}

/**
 * Where somebody is, in the fewest plain words. Being in a DM is being
 * around (SPEC §4.13, decided 2026-09-26): a server from 0.4.1 on says so
 * itself, and an older one's in-room entry with no room we hold (or a DM we
 * are in) reads the same way here, never "in a room".
 */
function noteFor(entry: RosterEntry, now: number): string {
  switch (entry.state) {
    case "in_room":
      return entry.room === null ? "around" : `in ${placeWords(entry.room)}`;
    case "around":
      return "around";
    case "idle":
      return "idle";
    case "away":
      return "away";
    case "offline":
      return entry.seenAt === null ? "offline" : `last here ${shortAgo(entry.seenAt, now)}`;
  }
}

/**
 * One person as their row in the list shows them, for their card opened from
 * anywhere else (a name in a conversation, PPL-6): the same note, the same
 * words. You too, as the top card has you, so your own name opens your card
 * as friends see it (#271). Null for somebody this server doesn't list.
 */
export function personRow(state: GatewayState, userId: string, now: number): PersonRow | null {
  const { me, people } = listModel(state, now);
  if (me?.user.id === userId) return me;
  return [...people.here, ...people.away, ...people.offline].find((row) => row.user.id === userId) ?? null;
}

/**
 * How many people here or away a server's list shows in full before the
 * ones you don't talk to fold away (#197).
 */
export const PEOPLE_SHOWN = 12;

/**
 * A big server's People, split (#197, decided 2026-10-06): past twelve
 * people here or away, the people you talk to come first, here then away,
 * and everyone else folds under "Everyone else", here then away. A crowd
 * shows in its room's row, where it pulls people in, rather than as a sea of
 * names under People. Null for a smaller server, whose list is as it always
 * was. Offline is its own fold either way. You don't count toward the twelve.
 */
export function splitPeople(people: PeopleGroups, meId: string | null = null, limit = PEOPLE_SHOWN): { yours: PersonRow[]; others: PersonRow[] } | null {
  const on = [...people.here, ...people.away];
  const isMe = (row: PersonRow) => row.user.id === meId;
  if (on.filter((row) => !isMe(row)).length <= limit) return null;
  // Your own row never folds: it isn't one of a crowd (#1129).
  const near = (row: PersonRow) => row.talked || isMe(row);
  return { yours: on.filter(near), others: on.filter((row) => !near(row)) };
}

/** How many rooms a server's list shows before the quiet ones fold away (decision 22). */
export const ROOMS_SHOWN = 8;

/**
 * A long room list, split (decision 22): past eight rooms, the ones with
 * nobody in them, no voice and nothing new fold under "More rooms". Rooms
 * with something going on always show, and quiet ones fill the list up to
 * eight in the host's order. Both halves keep the host's order.
 */
export function splitRooms(rooms: readonly RoomRow[], limit = ROOMS_SHOWN): { shown: RoomRow[]; more: RoomRow[] } {
  if (rooms.length <= limit) return { shown: [...rooms], more: [] };
  const busy = (room: RoomRow) => room.fresh || room.voice || room.people.length > 0;
  let roomForQuiet = Math.max(0, limit - rooms.filter(busy).length);
  const shown: RoomRow[] = [];
  const more: RoomRow[] = [];
  for (const room of rooms) {
    if (busy(room)) shown.push(room);
    else if (roomForQuiet > 0) {
      shown.push(room);
      roomForQuiet -= 1;
    } else more.push(room);
  }
  return { shown, more };
}

