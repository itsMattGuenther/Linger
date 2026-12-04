/**
 * What a board shows (SPEC §4.21), read from a server's store: its list of
 * posts, a row each, and what a post's own header says. Pure, so the words
 * and the weight are tested without a window.
 *
 * No number anywhere: no replies counted, nothing like "3 new". A post with
 * something in it you haven't read is bold, and that's all new ever is.
 */
import type { MessageId } from "../../../generated/MessageId";
import type { Post } from "../../../generated/Post";
import type { Room } from "../../../generated/Room";
import type { RoomId } from "../../../generated/RoomId";
import type { User } from "../../../generated/User";
import { postIsNew } from "../../../lib/boards";
import type { GatewayState } from "../../../lib/gateway";
import { nameless } from "../../../lib/gone";
import { dayWhen } from "../../../lib/time";

/** One post, as its row in the board's list draws it. */
export interface PostRow {
  id: MessageId;
  /** Its title, or null where it isn't shown: its opening deleted, or somebody you blocked started it. */
  title: string | null;
  /** Its opening is deleted: "Deleted post". */
  deleted: boolean;
  /**
   * Somebody you blocked started it: the one grey line in its title's place,
   * "A post from Sam, who you blocked" (PROTOCOL §4, "Block"). Null for
   * anybody else's, and for a deleted one, which says so as anybody's does.
   */
  blocked: string | null;
  pinned: boolean;
  /** Something in it you haven't read: the title goes bold. Never a count, and never for a post somebody you blocked started. */
  fresh: boolean;
  /** Who started it, when the server still lists them. */
  starter: User | undefined;
  /**
   * Who replied last, when somebody has and they're somebody to name:
   * never somebody you blocked (PROTOCOL §4, "Block").
   */
  last: User | undefined;
  /** When it last had something new: "Tuesday" (SPEC §4.21, "Sam, Tuesday"). */
  when: string;
}

/** A board on this server, or null for an id that isn't one. Archived ones too: a link or a hit can lead into one. */
export function boardIn(state: GatewayState, roomId: RoomId): Room | null {
  return state.boards.find((board) => board.id === roomId) ?? null;
}

/** The rows of a board's list, in the board's one order, as this window holds them. */
export function postRows(posts: readonly Post[], state: GatewayState, now: number): PostRow[] {
  const users = new Map(state.users.map((user) => [user.id, user]));
  const gone = new Set(state.deletedUsers);
  return posts.map((post) => postRow(post, state, users, gone, now));
}

function postRow(post: Post, state: GatewayState, users: ReadonlyMap<string, User>, gone: ReadonlySet<string>, now: number): PostRow {
  const replied = post.newest_id !== post.id;
  const lastId = replied && !state.blocked.includes(post.newest_author_id) ? post.newest_author_id : null;
  const starter = users.get(post.author_id);
  const said = saidAs(post, state, starter, gone);
  return {
    id: post.id,
    ...said,
    pinned: post.pinned_at !== null,
    fresh: said.blocked === null && postIsNew(post, state.postRead[post.id], state.blocked),
    starter,
    last: lastId === null ? undefined : users.get(lastId),
    when: dayWhen(post.newest_at, now),
  };
}

/**
 * What a post's row and header say in its title's place. Deleted wins, as
 * a blocked person's deleted message says it's deleted; a post somebody you
 * blocked started is their grey line (PROTOCOL §4, "Block"), in
 * `BlockedLine`'s words, and its title isn't held here at all, so nothing
 * that draws a post can show it.
 */
function saidAs(post: Post, state: GatewayState, starter: User | undefined, gone: ReadonlySet<string>): Pick<PostRow, "title" | "deleted" | "blocked"> {
  if (post.deleted_at !== null) return { title: null, deleted: true, blocked: null };
  if (state.blocked.includes(post.author_id)) {
    return { title: null, deleted: false, blocked: `A post from ${starter?.display_name ?? nameless(post.author_id, gone)}, who you blocked` };
  }
  return { title: post.title, deleted: false, blocked: null };
}

/** Whether two rows draw the same, so a frame that changed nothing on a row draws it again for nothing. */
export function samePostRow(a: PostRow, b: PostRow): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.deleted === b.deleted &&
    a.blocked === b.blocked &&
    a.pinned === b.pinned &&
    a.fresh === b.fresh &&
    a.starter === b.starter &&
    a.last === b.last &&
    a.when === b.when
  );
}

/** A post as its header says it: its title and who started it, when. */
export interface PostHead {
  id: MessageId;
  /** As a row's: null once its opening is deleted, or when somebody you blocked started it. */
  title: string | null;
  /** Its opening is deleted: "Deleted post", and it takes no new replies. */
  deleted: boolean;
  /** Somebody you blocked started it: the grey line said in its title's place, as on its row. */
  blocked: string | null;
  starter: User | undefined;
  /** "Monday", as the board's rows say when. */
  started: string;
  pinned: boolean;
  /** You started it: you change its title. */
  mine: boolean;
}

/**
 * The post open in a board: as the window holds it now, from its own
 * answer or its row, or null while neither has come.
 */
export function postHead(state: GatewayState, board: RoomId, id: MessageId, now: number): PostHead | null {
  const post = state.postHeld[id] ?? state.posts[board]?.rows.find((row) => row.id === id);
  if (post === undefined) return null;
  const starter = state.users.find((user) => user.id === post.author_id);
  return {
    id,
    ...saidAs(post, state, starter, new Set(state.deletedUsers)),
    starter,
    started: dayWhen(post.created_at, now),
    pinned: post.pinned_at !== null,
    mine: post.author_id === state.me?.id,
  };
}

/** A post's title in words, quoted, as a box or a notification says it: "“WoW dungeon guides”". */
export function quotedTitle(title: string | null): string {
  return title === null || title === "" ? "a deleted post" : `“${title}”`;
}
