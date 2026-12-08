/**
 * A board's posts, as this window holds them (SPEC §4.21, PROTOCOL §4,
 * "Posts and replies"). Pure, so every rule the store keeps for them is
 * tested without a server.
 *
 * A post is a message with a title, and a reply is a message with a
 * `post_id`, so a post's history is a room's history kept under the post's
 * id (`streamKeyOf`), and goes through everything a room's history does.
 * What's new here is the list of posts, which pages like Media and is kept
 * up by `post.update` and `post.delete`, and each person's place in each
 * post, which is a message id and never a count.
 */
import type { Message } from "../generated/Message";
import type { MessageId } from "../generated/MessageId";
import type { Post } from "../generated/Post";
import type { Room } from "../generated/Room";

/**
 * A room or a board in words: "#general", or a board as its name with no #
 * ("in WoW guides", SPEC §4.21). A room named with its own # ("#music") is
 * "#music", never "##music".
 */
export function placeWords(room: Pick<Room, "kind" | "name">): string {
  return room.kind === "board" ? room.name : `#${markedName(room)}`;
}

/**
 * A room's name as it's drawn after its # mark (a tab, a row in the list,
 * the conversation's header): one # of its own is taken off, so a room named
 * "#music" reads "#music" there too, never "##music" (#1008). A board's mark
 * is its book, so its name is whole.
 */
export function markedName(room: Pick<Room, "kind" | "name">): string {
  return room.kind === "board" ? room.name : room.name.replace(/^#/, "");
}

/**
 * Where a message's history is kept in the store: a post's opening and its
 * replies under the post's id, anything else under its room. A post's id is
 * a message id and a room's a room id, so the two never meet.
 */
export function streamKeyOf(message: Pick<Message, "id" | "room_id" | "title" | "post_id">): string {
  if (message.post_id !== undefined) return message.post_id;
  if (message.title !== undefined) return message.id;
  return message.room_id;
}

/** The post a message on a board belongs to, or null for a message anywhere else. */
export function postOf(message: Pick<Message, "id" | "title" | "post_id">): MessageId | null {
  if (message.post_id !== undefined) return message.post_id;
  return message.title !== undefined ? message.id : null;
}

/**
 * A board's posts as this window loaded them. Per window, like loaded
 * history: never in a snapshot, and gone with a fresh `ready`.
 */
export interface PostList {
  /**
   * One row per post, in the board's one order (`boardOrder`): pinned posts
   * first, then the rest, each part newest activity first.
   */
  rows: Post[];
  /**
   * The cursor the server handed back last, for the next page. Kept here as
   * it came, never read off whichever row is last now: rows move.
   */
  next: string | null;
  /**
   * The last row of the last page, as the server sent it. A post a frame
   * puts below it isn't held until a page reaches that far, so nothing is
   * shown out of place with a gap above it. Null once every post is held.
   */
  frontier: Post | null;
  /** Every post the board has is held. */
  end: boolean;
  /** A page is on its way. */
  loading: boolean;
  /** The first page has arrived. */
  loaded: boolean;
  /** The last page asked for didn't come: the list offers to try again. */
  failed: boolean;
  /** Which opening of the list this is; a page asked for under another is dropped. */
  opened: number;
  /** How many frames have changed the list, counted, so a page can tell which of its rows are older than one. */
  frames: number;
  /**
   * The newest each frame said of a post, and when (by `frames`): a page
   * asked for before then keeps the frame's word. `post` is null for a post
   * a frame took out of every list.
   */
  heard: Record<MessageId, { at: number; post: Post | null }>;
  /**
   * The message a jump on this board asked for and couldn't find, so it
   * landed here (#1006): the list says "Couldn't load that message." until
   * it's let go of, as a conversation's history does (`RoomStream.missed`).
   * A fresh `ready` lets go of the whole list.
   */
  missed: MessageId | null;
}

/** A list with nothing in it yet, waiting for its first page. */
export function freshList(opened: number, missed: MessageId | null = null): PostList {
  return { rows: [], next: null, frontier: null, end: false, loading: true, loaded: false, failed: false, opened, frames: 0, heard: {}, missed };
}

/**
 * The board's one order (SPEC §4.21): pinned posts above the rest, and each
 * part newest activity first, by `newest_id`. Ids are UUIDv7, so comparing
 * them compares times. Negative when `a` comes first.
 */
export function boardOrder(a: Post, b: Post): number {
  const pinned = Number(b.pinned_at !== null) - Number(a.pinned_at !== null);
  if (pinned !== 0) return pinned;
  if (a.newest_id === b.newest_id) return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  return a.newest_id < b.newest_id ? 1 : -1;
}

/** A post that is in no list: its opening deleted and no reply left (PROTOCOL §4). */
export function inNoList(post: Post): boolean {
  return post.deleted_at !== null && post.newest_id === post.id;
}

/** Whether a post goes in what the list holds: above its frontier, or anywhere once every post is held. */
function within(list: PostList, post: Post): boolean {
  if (list.end || list.frontier === null) return list.end;
  return boardOrder(post, list.frontier) <= 0;
}

function sorted(rows: Post[]): Post[] {
  return [...rows].sort(boardOrder);
}

/**
 * Fold in a page of posts that was asked for when `askedAt` frames had been
 * folded. A post a frame has spoken of since is as the frame said, here or
 * gone; anything else is as the page says. `limit` is how many were asked
 * for: a shorter page is the end of the list.
 */
export function withPage(list: PostList, page: readonly Post[], askedAt: number, limit: number): PostList {
  const end = page.length < limit;
  const last = page[page.length - 1];
  const frontier = end || last === undefined ? null : last;
  const next: PostList = { ...list, end, frontier, next: end || last === undefined ? null : last.cursor, loading: false, loaded: true, failed: false };
  const rows = new Map(list.rows.map((row) => [row.id, row]));
  const newer = (id: MessageId) => {
    const heard = list.heard[id];
    return heard !== undefined && heard.at > askedAt ? heard : null;
  };
  for (const post of page) {
    const heard = newer(post.id);
    if (heard === null) rows.set(post.id, withoutPlace(post));
    else if (heard.post === null) rows.delete(post.id);
    else rows.set(post.id, heard.post);
  }
  // A post a frame moved into what this page reaches, after the page was
  // asked for, may not be on it: it goes in as the frame said.
  for (const [id, heard] of Object.entries(list.heard)) {
    if (heard.at > askedAt && heard.post !== null && !rows.has(id)) rows.set(id, heard.post);
  }
  next.rows = sorted([...rows.values()].filter((row) => !inNoList(row) && within(next, row)));
  return next;
}

/**
 * Fold in `post.update`: the post as it now is. It moves to where it goes,
 * leaves when it's in no list, and waits for a later page when it now sorts
 * below what's held. Before the first page, it's only noted, for the page.
 */
export function withPostFrame(list: PostList, post: Post): PostList {
  const frames = list.frames + 1;
  const kept = inNoList(post) ? null : withoutPlace(post);
  const heard = { ...list.heard, [post.id]: { at: frames, post: kept } };
  const others = list.rows.filter((row) => row.id !== post.id);
  const goes = kept !== null && list.loaded && within(list, kept);
  return { ...list, frames, heard, rows: goes ? sorted([...others, kept]) : others };
}

/** Fold in `post.delete`: the post and its replies are gone, from here and from any page still to come. */
export function withoutPost(list: PostList, id: MessageId): PostList {
  const frames = list.frames + 1;
  return { ...list, frames, heard: { ...list.heard, [id]: { at: frames, post: null } }, rows: list.rows.filter((row) => row.id !== id) };
}

/** A post without the asker's place in it: that's kept on its own (`laterPlace`), so a row is the same for everybody. */
function withoutPlace(post: Post): Post {
  if (post.read_id === undefined) return post;
  const { read_id: _place, ...rest } = post;
  return rest;
}

/**
 * The later of two places in a post. A place only moves forward (PROTOCOL
 * §4): `null` is nothing read yet, and comes before any message.
 * `undefined` is not known, and anything known beats it.
 */
export function laterPlace(held: MessageId | null | undefined, told: MessageId | null | undefined): MessageId | null | undefined {
  if (told === undefined) return held;
  if (held === undefined || held === null) return told;
  if (told === null) return held;
  return told > held ? told : held;
}

/**
 * Whether a post has something in it you haven't read: bold, never a count
 * (SPEC §4.21). Its newest message is past your place in it. A place not
 * known yet isn't new: nothing lights up on a guess. Somebody you blocked
 * never makes a post bold (PROTOCOL §4, "Block").
 */
export function postIsNew(post: Post, place: MessageId | null | undefined, blocked: readonly string[]): boolean {
  if (place === undefined || blocked.includes(post.newest_author_id)) return false;
  return place === null || post.newest_id > place;
}
